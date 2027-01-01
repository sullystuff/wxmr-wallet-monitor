import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { decodeEvent, decodeLogs, heartbeat, PROGRAM_ID } from '../bridge.js'
import { activity, needsLookup } from '../monitor.js'
import { mainnetHeight, inclusions } from '../monero.js'

const digest = (x) => createHash('sha256').update(x).digest()
const tag = (x) => digest(x).subarray(0, 8)
function u64(n) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b
}
function str(s) {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(s.length)
  return Buffer.concat([size, Buffer.from(s)])
}
const addresses = Buffer.alloc(64, 2)
const id = 'ab'.repeat(32)
const request = Buffer.concat([
  tag('event:WithdrawRequestedEvent'),
  addresses,
  u64(34),
  u64(123),
  u64(4),
  str('4'.repeat(95)),
  Buffer.of(1),
  u64(5),
])
const completed = (txid, key) =>
  Buffer.concat([
    tag('event:WithdrawCompletedEvent'),
    addresses,
    u64(123),
    str('4'.repeat(95)),
    str(txid),
    str(key),
  ])
const completion = completed(id, 'skip-this-field')
const event = decodeEvent(request)
const result = decodeEvent(completion)
test('decode only successful bridge invocations, discard the transaction key', () => {
  const logs = [
    'Program Other invoke [1]',
    'Program data: ' + request.toString('base64'),
    'Program ' + PROGRAM_ID + ' invoke [2]',
    'Program data: ' + completion.toString('base64'),
    'Program ' + PROGRAM_ID + ' success',
    'Program Other success',
  ]
  const rows = decodeLogs(logs)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].txid, id)
  assert.ok(!JSON.stringify(rows).includes('skip-this-field'))
  assert.deepEqual(decodeLogs([...logs.slice(0, -1), 'Program Other failed: error']), [])
  assert.throws(() => decodeLogs(logs.slice(0, -1)))
  assert.throws(() => decodeEvent(completion.subarray(0, -1)))
})
test('only two empty proof fields identify a private completion', () => {
  const done = decodeEvent(completed('', ''))
  assert.equal(done.skipProof, true)
  assert.ok(!('txid' in done))
  assert.equal(decodeEvent(completed(id, '')).txid, id)
  assert.throws(() => decodeEvent(completed('', 'unexpected-key')))
  assert.throws(() => decodeEvent(completed('private', '')))
  assert.throws(() => decodeEvent(completed('', '').subarray(0, -1)))
  assert.throws(() => decodeEvent(Buffer.concat([completed('', ''), Buffer.of(0)])))
})
test('private request detection is local to successful bridge frames, including wrapper calls', () => {
  const marker = 'Program log: Instruction: RequestPrivateWithdraw'
  const log = 'Program data: ' + request.toString('base64')
  const events = decodeLogs([
    'Program Wrapper invoke [1]',
    marker,
    'Program ' + PROGRAM_ID + ' invoke [2]',
    log,
    'Program ' + PROGRAM_ID + ' success',
    'Program ' + PROGRAM_ID + ' invoke [2]',
    marker,
    log,
    'Program ' + PROGRAM_ID + ' success',
    'Program Wrapper success',
    'Program ' + PROGRAM_ID + ' invoke [1]',
    'Program log: Instruction: RequestWithdrawal',
    log,
    'Program ' + PROGRAM_ID + ' success',
    'Program ' + PROGRAM_ID + ' invoke [1]',
    marker,
    log,
    'Program ' + PROGRAM_ID + ' failed: error',
  ])
  assert.deepEqual(
    events.map((e) => e.skipProof),
    [undefined, true, false],
  )
})
test('private payouts finish on Solana without lookup, even with a cached legacy request', () => {
  const state = { transactions: { a: { signature: 'a', slot: 1, events: [{ ...event, skipProof: true }] } } }
  const row = () => activity(state)[0]
  assert.equal(row().status, 'Pending')
  state.transactions.b = { signature: 'b', slot: 2, events: [result] }
  assert.equal(row().status, 'Pending')
  assert.equal(row().txid, undefined)
  state.transactions.b.events = [{ ...event, type: 'refund' }]
  assert.equal(row().status, 'Reverted')
  state.transactions.b.events = [decodeEvent(completed('', ''))]
  for (const request of [{ ...event, skipProof: true }, event]) {
    state.transactions.a.events = [request]
    const [done] = activity(JSON.parse(JSON.stringify(state)))
    assert.equal(done.status, 'Completed')
    assert.equal(done.skipProof, true)
    assert.equal(done.outcome, 'b')
    for (const key of ['txid', 'checked', 'block', 'confirmations']) assert.ok(!(key in done))
  }
})
test('a single request progresses through missing TXID, unknown inclusion, mempool, mined and confirmed', () => {
  const state = { transactions: { a: { signature: 'a', slot: 1, events: [event] } }, proofs: {}, height: 30 }
  const row = () => {
    const rows = activity(state)
    assert.equal(rows.length, 1)
    return rows[0]
  }
  assert.equal(row().status, 'Unconfirmed')
  assert.equal(row().txid, undefined)
  assert.equal(row().confirmations, undefined)
  state.transactions.b = { signature: 'b', slot: 2, events: [result] }
  assert.equal(row().status, 'Verifying')
  assert.equal(row().confirmations, undefined)
  assert.equal(row().checked, undefined)
  assert.equal(row().signature, 'a')
  assert.equal(row().txid, id)
  const observe = (tx) => {
    const checked = Math.floor(Date.now() / 1000)
    state.proofs[id] = inclusions([id], [{ tx_hash: id, ...tx }], state.height, checked).get(id)
  }
  observe({ in_pool: true })
  assert.equal(row().status, 'Confirming')
  assert.equal(row().confirmations, 0)
  assert.ok(row().checked)
  state.height = 31
  assert.equal(row().confirmations, 0)
  assert.equal(needsLookup(state.proofs[id], state.height), true)
  state.proofs[id].checked = 1
  assert.equal(row().status, 'Verifying')
  assert.equal(row().confirmations, undefined)
  observe({ in_pool: false, block_height: 30 })
  assert.equal(row().confirmations, 1)
  assert.equal(row().status, 'Confirming')
  // A cached inclusion remains sufficient through the confirmation threshold.
  state.proofs[id].checked = 1
  for (const depth of [1, 2, 9, 10, 15]) {
    state.height = 30 + depth
    assert.equal(needsLookup(state.proofs[id], state.height), false)
    assert.equal(row().confirmations, depth)
    assert.equal(row().status, depth >= 10 ? 'Confirmed' : 'Confirming')
  }
  state.height = 29
  assert.equal(row().confirmations, 1)
  state.transactions.b.events = [{ ...result, owner: 'other' }]
  assert.equal(row().txid, undefined)
  state.transactions.b.events = [{ ...event, type: 'refund' }]
  assert.equal(row().status, 'Reverted')
})
test('only a synchronized mainnet node supplies the shared height', () => {
  const info = { mainnet: true, synchronized: true, height: 31 }
  assert.equal(mainnetHeight(info), 31)
  for (const invalid of [
    { mainnet: false },
    { synchronized: false },
    { offline: true },
    { busy_syncing: true },
    { height: 0 },
    { height: 1.5 },
  ])
    assert.throws(() => mainnetHeight({ ...info, ...invalid }))
})

test('batched payouts match only requested hashes, including out-of-order and partial results', () => {
  const pool = 'cd'.repeat(32)
  const missed = 'ef'.repeat(32)
  const txs = [
    { tx_hash: pool, in_pool: true, block_height: 18446744073709551615 },
    { tx_hash: 'other', in_pool: false, block_height: 1 },
    { tx_hash: id, in_pool: false, block_height: 21 },
  ]
  const proofs = inclusions([id, missed, pool], txs, 31, 100)
  assert.equal(proofs.size, 2)
  assert.deepEqual(proofs.get(id), { block: 21, height: 31, checked: 100 })
  assert.deepEqual(proofs.get(pool), { block: 0, height: 31, checked: 100 })
  assert.equal(proofs.has(missed), false)
  for (const bad of [
    { block_height: 0 },
    { block_height: 31 },
    { block_height: 1.5 },
    { in_pool: undefined },
    { double_spend_seen: true },
  ])
    assert.equal(inclusions([id], [{ ...txs[2], ...bad }], 31, 100).size, 0)
})

test('heartbeat verifies ownership, digest and generation, and exposes pending deposits without an XMR hash', async () => {
  const payload = gzipSync(
    JSON.stringify({
      format: 'wxmr-heartbeat-v1',
      observedAt: 1,
      moneroHeight: 2,
      unlockedAtomic: '10',
      balanceAtomic: '15',
      unlocks: [{ blocks: 2, amountAtomic: '5', availableAtomic: '15' }],
      deposits: [
        {
          id: 'a'.repeat(20),
          account: PROGRAM_ID,
          deposit: PROGRAM_ID,
          amountAtomic: '5',
          confirmations: 3,
          blocks: 7,
          status: 'confirming',
        },
      ],
    }),
  )
  const root = Buffer.concat([tag('account:Heartbeat'), u64(1), u64(2), Buffer.of(1, 0), digest(payload)])
  const page = Buffer.concat([
    tag('account:HeartbeatPage'),
    u64(1),
    Buffer.of(0, 0),
    Buffer.alloc(4),
    payload,
  ])
  page.writeUInt32LE(payload.length, 18)
  let owner = PROGRAM_ID
  const account = (b) => ({ owner, data: [b.toString('base64'), 'base64'] })
  const rpc = async (method) =>
    method === 'getAccountInfo' ? { context: { slot: 1 }, value: account(root) } : { value: [account(page)] }
  const beat = await heartbeat(rpc)
  const [row] = activity({ transactions: {}, beat })
  assert.equal(row.confirmations, 3)
  assert.equal(row.txid, undefined)
  owner = 'other'
  await assert.rejects(heartbeat(rpc))
  owner = PROGRAM_ID
  page[8] = 2
  await assert.rejects(heartbeat(rpc))
  page[8] = 1
  root[26] ^= 1
  await assert.rejects(heartbeat(rpc))
})
test('a later mint removes only one matching pending observation until the heartbeat catches up', () => {
  const d = { owner: 'user', pda: 'account', amountAtomic: '12', status: 'confirming', confirmations: 0 }
  const beat = {
    observedAt: 20,
    deposits: [
      { ...d, id: '1' },
      { ...d, id: '2' },
      { ...d, id: '3', pda: 'other' },
    ],
  }
  const mint = { ...d, type: 'mint' }
  const transactions = { a: { time: 21, events: [mint] }, b: { time: 19, events: [mint] } }
  const rows = activity({ transactions, beat })
  assert.equal(rows.filter((r) => r.type === 'deposit').length, 2)
  assert.ok(rows.some((r) => r.id === '3'))
  assert.equal(beat.deposits.length, 3)
})

test('only deposits with a reported confirmation advance between heartbeats', () => {
  const deposit = { id: 'pending', confirmations: 0, blocks: 10, status: 'confirming' }
  const beat = { observedAt: 100, moneroHeight: 300, deposits: [deposit] }
  const row = (height) => activity({ transactions: {}, beat, height })[0]
  assert.equal(row(305).confirmations, 0)
  Object.assign(deposit, { confirmations: 1, blocks: 9 })
  assert.equal(row(299).confirmations, 1)
  assert.equal(row(305).confirmations, 6)
  assert.equal(row(305).blocks, 4)
  assert.equal(row(310).confirmations, 11)
  assert.equal(row(310).blocks, 0)
  assert.equal(row(310).status, 'Confirming')
  assert.equal(row(310).reportedConfirmations, 1)
  assert.equal(deposit.confirmations, 1)
  beat.moneroHeight = 310
  Object.assign(deposit, { confirmations: 0, blocks: 10 })
  assert.equal(row(311).confirmations, 0)
})
