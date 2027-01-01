import { getTransactionDecoder, getSignatureFromTransaction } from '@solana/transactions'
import { PROGRAM_ID, decodeLogs } from './bridge.js'

const commitment = 'finalized'
const pageSize = 400
const decoder = getTransactionDecoder()

export async function readTransaction(rpc, signature, slot) {
  const result = await rpc('getTransaction', [
    signature,
    { encoding: 'base64', commitment, maxSupportedTransactionVersion: 1 },
  ])
  const { meta, transaction, blockTime } = result
  if (
    result.slot !== slot ||
    meta?.err !== null ||
    transaction[1] !== 'base64' ||
    typeof transaction[0] !== 'string' ||
    transaction[0].length > 5464
  )
    throw Error('Bad transaction')
  const tx = decoder.decode(Buffer.from(transaction[0], 'base64'))
  if (getSignatureFromTransaction(tx) !== signature) throw Error('Wrong transaction signature')
  return { messageBytes: tx.messageBytes, meta, blockTime }
}

export async function signatures(rpc, address, options) {
  const entries = await rpc('getSignaturesForAddress', [address, { commitment, ...options }])
  if (
    !Array.isArray(entries) ||
    entries.length > options.limit ||
    !entries.every(
      (s) =>
        s.confirmationStatus === 'finalized' &&
        s.err !== undefined &&
        typeof s.signature === 'string' &&
        /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s.signature) &&
        Number.isSafeInteger(s.slot) &&
        s.slot >= 0,
    )
  )
    throw Error('History unavailable')
  return entries
}

// Persist the new head together with the work it introduced. If the viewer
// was offline for more than a page, continue back to the previous head.
export async function discover(state, rpc) {
  const scanning = !!state.scan
  const page = await signatures(rpc, PROGRAM_ID, {
    limit: pageSize,
    until: state.head,
    before: state.scan?.before,
  })
  if (!page.length && !state.head) throw Error('History unavailable')
  if (page.some((s) => s.signature === state.head || s.signature === state.scan?.before))
    throw Error('History cursor ignored')
  state.pending ??= {}
  for (const { signature, slot, err } of page) {
    if (err === null && !state.transactions[signature]) state.pending[signature] = slot
  }
  if (!state.scan && page.length) state.slot = page[0].slot
  const newest = state.scan?.newest ?? page[0]?.signature
  if (state.head && page.length === pageSize) {
    state.scan = { newest, before: page.at(-1).signature }
  } else if (newest) {
    // Older caches contain empty operational entries used for deduplication.
    // Once we have a cursor, only activity needs to stay in the archive.
    if (!state.head)
      for (const [id, tx] of Object.entries(state.transactions))
        if (!tx.events.length) delete state.transactions[id]
    state.head = newest
    delete state.scan
  }
  state.queue = Object.keys(state.pending).length
  return !!page.length || scanning
}

async function indexTransaction(state, rpc, signature) {
  const slot = state.pending[signature]
  const { meta, blockTime } = await readTransaction(rpc, signature, slot)
  if (!Number.isSafeInteger(blockTime)) throw Error('Bad transaction time')
  const events = decodeLogs(meta.logMessages)
  if (events.length) state.transactions[signature] = { signature, slot, time: blockTime, events }
  delete state.pending[signature]
  state.queue--
}

// A slow or missing transaction should not block unrelated withdrawals.
export function createIndexer() {
  const retries = new Map()
  let concurrency = 4
  return async (state, rpc) => {
    const queue = Object.keys(state.pending)
      .filter((id) => (retries.get(id) ?? 0) <= Date.now())
      .sort((a, b) => state.pending[b] - state.pending[a])
      .slice(0, 16)
    let failures = 0
    let limited = false
    async function worker() {
      while (queue.length && failures < 3 && !limited) {
        const id = queue.shift()
        try {
          await indexTransaction(state, rpc, id)
          retries.delete(id)
        } catch (error) {
          failures++
          if (error.rateLimited) limited = true
          else retries.set(id, Date.now() + 60_000)
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
    if (limited) concurrency = Math.max(1, Math.floor(concurrency / 2))
    else if (!failures && state.queue) concurrency = Math.min(4, concurrency + 1)
    return {
      failed: retries.size > 0 || limited,
      more: state.queue > retries.size && !limited && failures < 3,
    }
  }
}
