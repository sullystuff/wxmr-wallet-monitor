import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { PROGRAM_ID, heartbeat, decodeLogs } from './bridge.js'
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
async function rpc(method, params = []) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(12000),
  })
  const json = await res.json()
  if (!res.ok || json.error || json.result == null) throw Error(method)
  return json.result
}
async function explorer(path) {
  const res = await fetch('https://xmrchain.net/api/' + path, { signal: AbortSignal.timeout(12000) })
  const json = await res.json()
  if (!res.ok || json.status !== 'success') throw Error('Explorer unavailable')
  return json.data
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
    row.status = 'Unconfirmed'
    if (!done || done.owner !== row.owner || done.amountAtomic !== row.amountAtomic || done.slot < row.slot)
      continue
    row.outcome = done.signature
    if (done.type === 'refund') {
      row.status = 'Reverted'
      continue
    }
    row.txid = done.txid
    const proof = proofs[row.txid]
    if (!proof) {
      // Start the counter on publication. Only explorer observations have a checked timestamp.
      row.status = 'Confirming'
      row.confirmations = 0
      continue
    }
    row.checked = proof.checked
    row.block = proof.block
    row.confirmations = mined(proof) ? Math.max(0, (height ?? proof.height) - proof.block) : 0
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
async function readBeat() {
  await verify()
  state.beat = await heartbeat(rpc, state.beat)
  state.heartbeatAt = now()
  save()
}
let head
const retries = new Map()
async function history() {
  await verify()
  // Most polls only need the newest signature. Rescan the window on change.
  const fetchSigs = (limit) =>
    rpc('getSignaturesForAddress', [PROGRAM_ID, { commitment: 'finalized', limit }])
  if (head && !state.queue && (await fetchSigs(1))[0]?.signature === head) {
    state.solanaAt = now()
    return
  }
  const sigs = await fetchSigs(400)
  if (
    !sigs.length ||
    !sigs.every(
      (s) =>
        s.confirmationStatus === 'finalized' &&
        /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s.signature) &&
        Number.isSafeInteger(s.slot),
    )
  )
    throw Error('History unavailable')
  head = sigs[0].signature
  const keep = new Set(sigs.map((s) => s.signature))
  for (const key of Object.keys(state.transactions)) if (!keep.has(key)) delete state.transactions[key]
  for (const key of retries.keys()) if (!keep.has(key)) retries.delete(key)
  const queue = sigs.filter((s) => !s.err && !state.transactions[s.signature])
  state.queue = queue.length
  state.slot = sigs[0].slot
  state.solanaAt = now()
  let failures = 0
  for (const s of queue.filter((s) => (retries.get(s.signature) ?? 0) <= now()).slice(0, 16)) {
    try {
      const tx = await rpc('getTransaction', [
        s.signature,
        { encoding: 'json', commitment: 'finalized', maxSupportedTransactionVersion: 1 },
      ])
      if (
        tx.slot !== s.slot ||
        tx.transaction.signatures[0] !== s.signature ||
        tx.meta.err ||
        !Number.isSafeInteger(tx.blockTime)
      )
        throw Error('Bad transaction')
      const events = decodeLogs(tx.meta.logMessages)
      state.transactions[s.signature] = { signature: s.signature, slot: s.slot, time: tx.blockTime, events }
      retries.delete(s.signature)
      state.queue--
      if (events.length) save()
    } catch {
      retries.set(s.signature, now() + 60)
      if (++failures >= 3) break
    }
    await sleep(340)
  }
  save()
  if (retries.size) throw Error('Missing transactions')
}
async function network() {
  const info = await explorer('networkinfo')
  if (
    !Number.isSafeInteger(info.height) ||
    info.height <= 0 ||
    info.testnet ||
    info.stagenet ||
    !info.current
  )
    throw Error('Invalid explorer height')
  state.height = info.height
  state.moneroAt = now()
  save()
}
const failedLookups = new Map()
export function inclusion(id, data) {
  if (
    data.tx_hash !== id ||
    !Number.isSafeInteger(data.block_height) ||
    data.block_height < 0 ||
    !Number.isSafeInteger(data.current_height) ||
    data.current_height < data.block_height
  )
    throw Error('Invalid explorer response')
  return { block: data.block_height, height: data.current_height, checked: now() }
}
async function checkTransactions() {
  const ids = new Set(
    activity(state)
      .map((r) => r.txid)
      .filter(Boolean),
  )
  for (const id of Object.keys(state.proofs)) if (!ids.has(id)) delete state.proofs[id]
  for (const id of failedLookups.keys()) if (!ids.has(id)) failedLookups.delete(id)
  let count = 0
  for (const id of ids) {
    if (failedLookups.get(id) > now()) continue
    if (!needsLookup(state.proofs[id], state.height)) continue
    try {
      const data = await explorer('transaction/' + id)
      state.proofs[id] = inclusion(id, data)
      failedLookups.delete(id)
      if (!state.height || state.height < data.current_height) state.height = data.current_height
      save()
    } catch {
      failedLookups.set(id, now() + 30)
      delete state.proofs[id]
      save()
    }
    if (++count >= 8) break
    await sleep(750)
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
  loop('Solana', history, () => (errors.has('Solana') ? 10000 : state.queue ? 1500 : 3000))
  loop('Monero', network, 30000)
  loop('Transaction lookup', checkTransactions, 8000)
}
