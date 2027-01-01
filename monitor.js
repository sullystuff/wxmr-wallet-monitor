import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { daemon, mainnetHeight, inclusions } from './monero.js'
import { PROGRAM_ID, heartbeat } from './bridge.js'
import { discover, createIndexer } from './history.js'
import { recover, recoveryCache } from './recovery.js'
const endpoint = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com'
const now = () => Math.floor(Date.now() / 1000)
const cache = '.cache.json'
let state = { transactions: {}, proofs: {} }
try {
  state = JSON.parse(readFileSync(cache))
} catch (e) {
  if (e.code !== 'ENOENT') throw e
}
const errors = new Set()
let changed = () => {}
function save() {
  writeFileSync(cache + '.tmp', JSON.stringify(state))
  renameSync(cache + '.tmp', cache)
  changed()
}
let resumeAt = 0
function rateLimit() {
  return Object.assign(Error('Solana RPC rate limit'), { rateLimited: true })
}
async function rpc(method, params = []) {
  if (Date.now() < resumeAt) throw rateLimit()
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12000),
  })
  if (res.status === 429) {
    const delay = Number(res.headers.get('retry-after')) || 5
    resumeAt = Date.now() + Math.min(120, Math.max(1, delay)) * 1000
    await res.body?.cancel()
    throw rateLimit()
  }
  const json = await res.json()
  if (json.error?.code === 429) {
    resumeAt = Date.now() + 5000
    throw rateLimit()
  }
  if (!res.ok || json.error || json.result == null) throw Error(method)
  return json.result
}
// A mempool response (block zero) cannot become confirmed from height alone.
function mined(proof) {
  return proof.block > 0 && proof.height > proof.block
}
export function needsLookup(proof, height) {
  if (!proof) return true
  if (mined(proof)) return false
  return now() - proof.checked >= 50 || height > proof.height
}
export function activity({ transactions, proofs, height, beat }) {
  const rows = [],
    outcomes = new Map()
  for (const tx of Object.values(transactions))
    for (const e of tx.events) {
      const row = { ...e, signature: tx.signature, time: tx.time, slot: tx.slot }
      if (['complete', 'refund'].includes(e.type)) outcomes.set(e.pda, row)
      else rows.push(row)
    }
  // A mint can finalize before the next snapshot is published. Reconcile one
  // observation per later mint, without linking opaque IDs to individual mints.
  const laterMints = new Map()
  const depositKey = (d) => [d.pda, d.owner, d.amountAtomic].join('/')
  for (const row of rows) {
    if (row.type === 'mint') {
      row.status = 'Minted'
      if (beat && row.time > beat.observedAt) {
        const key = depositKey(row)
        laterMints.set(key, (laterMints.get(key) ?? 0) + 1)
      }
      continue
    }
    const done = outcomes.get(row.pda)
    row.status = row.skipProof ? 'Pending' : 'Unconfirmed'
    if (!done || done.owner !== row.owner || done.amountAtomic !== row.amountAtomic || done.slot < row.slot)
      continue
    // Never attach a public payout to an opted-out request.
    if (row.skipProof && done.type === 'complete' && !done.skipProof) continue
    row.outcome = done.signature
    if (done.type === 'refund') {
      row.status = 'Reverted'
      continue
    }
    // Older cached requests lack the preference. The empty completion is
    // sufficient to identify them without reindexing the request.
    if (done.skipProof) {
      row.skipProof = true
      row.status = 'Completed'
      continue
    }
    row.txid = done.txid
    const proof = proofs[row.txid]
    // Expire old mempool sightings if the node goes offline before mining.
    const inPool = proof?.block === 0 && now() - proof.checked < 90
    if (!inPool && (!proof || !mined(proof))) {
      row.status = 'Verifying'
      continue
    }
    row.checked = proof.checked
    row.block = proof.block
    row.confirmations = inPool ? 0 : Math.max(height ?? 0, proof.height) - proof.block
    row.status = row.confirmations >= 10 ? 'Confirmed' : 'Confirming'
  }
  for (const d of beat?.deposits ?? []) {
    const key = depositKey(d)
    if (laterMints.get(key) > 0) {
      laterMints.set(key, laterMints.get(key) - 1)
      continue
    }
    // The heartbeat reports height minus inclusion block. Only advance a
    // deposit after the bridge has actually observed it in a block.
    const added = d.confirmations > 0 ? Math.max(0, (height ?? beat.moneroHeight) - beat.moneroHeight) : 0
    const confirmations = d.confirmations + added
    rows.push({
      ...d,
      reportedConfirmations: d.confirmations,
      confirmations,
      blocks: Math.max(0, 10 - confirmations),
      type: 'deposit',
      time: beat.observedAt,
      status: d.status[0].toUpperCase() + d.status.slice(1),
    })
  }
  return rows.sort((a, b) => b.time - a.time || b.slot - a.slot)
}
export function snapshot() {
  const { beat, height, slot, solanaAt, moneroAt, heartbeatAt, queue } = state
  return {
    beat,
    height,
    slot,
    solanaAt,
    moneroAt,
    heartbeatAt,
    queue,
    errors: [...errors],
    program: PROGRAM_ID,
    rows: activity(state),
  }
}
let verified = false
async function verify() {
  if (!verified) {
    if ((await rpc('getGenesisHash')) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')
      throw Error('Wrong cluster')
    verified = true
  }
}
const cachedRecovery = recoveryCache('.cache-xmr')
export async function signedXmr(pda, txid) {
  const row = activity(state).find(
    (r) => r.type === 'withdraw' && !r.skipProof && r.pda === pda && r.txid === txid,
  )
  if (!row) return null
  return cachedRecovery(row, async () => {
    await verify()
    return recover(rpc, row, state.transactions[row.outcome].slot)
  })
}
async function readBeat() {
  await verify()
  state.beat = await heartbeat(rpc, state.beat)
  state.heartbeatAt = now()
  save()
}
const indexBatch = createIndexer()
let nextPoll = 0
let more = false
async function history() {
  more = false
  await verify()
  if (state.scan || Date.now() >= nextPoll) {
    const updated = await discover(state, rpc)
    state.solanaAt = now()
    nextPoll = Date.now() + 3000
    if (updated) save()
  }
  if (!state.queue) {
    more = !!state.scan
    return
  }
  const batch = await indexBatch(state, rpc)
  more = batch.more || !!state.scan
  save()
  if (batch.failed) throw Error('Missing transactions')
}
let synced = false
async function network() {
  synced = false
  state.height = mainnetHeight(await daemon('get_info'))
  state.moneroAt = now()
  synced = true
  save()
}
const failedLookups = new Map()
async function checkTransactions() {
  const ids = new Set(
    activity(state)
      .map((r) => r.txid)
      .filter(Boolean),
  )
  for (const id of Object.keys(state.proofs)) if (!ids.has(id)) delete state.proofs[id]
  for (const id of failedLookups.keys()) if (!ids.has(id)) failedLookups.delete(id)
  // Require a fresh mainnet check in this process before querying payouts.
  if (!synced || now() - state.moneroAt > 90) return
  const batch = [...ids]
    .filter((id) => (failedLookups.get(id) ?? 0) <= now() && needsLookup(state.proofs[id], state.height))
    .slice(0, 32)
  if (batch.length) {
    const data = await daemon('get_transactions', { txs_hashes: batch, prune: true })
    const found = inclusions(batch, data.txs ?? [], state.height, now())
    for (const id of batch) {
      const proof = found.get(id)
      if (proof) {
        state.proofs[id] = proof
        failedLookups.delete(id)
      } else {
        failedLookups.set(id, now() + 30)
        delete state.proofs[id]
      }
    }
    save()
  }
  if (failedLookups.size) throw Error('Unverified payout')
}
export function start(onUpdate) {
  changed = onUpdate
  async function loop(name, fn, interval) {
    try {
      await fn()
      if (errors.delete(name) || name === 'Solana') changed()
    } catch {
      if (!errors.has(name)) console.warn(name + ' unavailable. Retrying.')
      errors.add(name)
      changed()
    }
    setTimeout(() => loop(name, fn, interval), typeof interval === 'function' ? interval() : interval)
  }
  loop('Heartbeat', readBeat, 20000)
  loop('Solana', history, () => Math.max(resumeAt - Date.now(), more ? 0 : 3000))
  loop('Monero', network, 30000)
  loop('Transaction lookup', checkTransactions, 8000)
}
