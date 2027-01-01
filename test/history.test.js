import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { compileTransaction, getTransactionEncoder } from '@solana/transactions'
import {
  appendTransactionMessageInstruction,
  createTransactionMessage,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/transaction-messages'
import bs58 from 'bs58'
import { PROGRAM_ID } from '../bridge.js'
import { createIndexer, discover } from '../history.js'
import { recover, recoveryCache } from '../recovery.js'
import fixture from './fixtures/xmr-transaction.json' with { type: 'json' }

const payer = '1'.repeat(32)
const signature = (n) => bs58.encode(Buffer.alloc(64, n))
const row = {
  signature: signature(1),
  slot: 1,
  pda: bs58.encode(Buffer.alloc(32, 9)),
  outcome: signature(5),
  txid: fixture.txid,
}
const sha = (bytes) => createHash('sha256').update(bytes).digest()
const raw = Buffer.from(fixture.hex, 'hex')
const zip = gzipSync(raw)
function u32(n) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(n)
  return bytes
}
const str = (s) => Buffer.concat([u32(s.length), Buffer.from(s)])
function piece(offset = 0, data = zip.subarray(offset), name = 'complete_withdrawal', payload = zip) {
  return Buffer.concat([
    sha('global:' + name).subarray(0, 8),
    str(row.txid),
    ...(name === 'publish_withdrawal_recovery' ? [] : [str('discard')]),
    sha(payload),
    u32(payload.length),
    u32(offset),
    u32(data.length),
    data,
  ])
}
function encoded(slot, data = piece(), version = 1) {
  const base = setTransactionMessageLifetimeUsingBlockhash(
    { blockhash: payer, lastValidBlockHeight: 42n },
    setTransactionMessageFeePayer(payer, createTransactionMessage({ version })),
  )
  const tx = compileTransaction(
    appendTransactionMessageInstruction(
      {
        programAddress: PROGRAM_ID,
        accounts: [payer, row.pda].map((address) => ({ address, role: 0 })),
        data,
      },
      base,
    ),
  )
  const bytes = getTransactionEncoder().encode({ ...tx, signatures: { [payer]: Buffer.alloc(64, slot) } })
  return {
    slot,
    blockTime: slot,
    meta: { err: null, logMessages: [] },
    transaction: [Buffer.from(bytes).toString('base64'), 'base64'],
  }
}
function entry(slot) {
  return { signature: signature(slot), confirmationStatus: 'finalized', err: null, slot }
}
test('a private completion clears the pending indexing queue without storing a TXID', async () => {
  const state = { transactions: {} }
  await discover(state, async () => [entry(5)])
  const tx = encoded(5, Buffer.concat([sha('global:complete_withdrawal').subarray(0, 8), Buffer.alloc(52)]))
  const event = Buffer.concat([
    sha('event:WithdrawCompletedEvent').subarray(0, 8),
    bs58.decode(row.pda),
    bs58.decode(payer),
    u32(123),
    u32(0),
    str('4'.repeat(95)),
    str(''),
    str(''),
  ])
  tx.meta.logMessages = [
    'Program ' + PROGRAM_ID + ' invoke [1]',
    'Program log: Instruction: CompleteWithdrawal',
    'Program data: ' + event.toString('base64'),
    'Program ' + PROGRAM_ID + ' success',
  ]
  const index = createIndexer()
  assert.deepEqual(await index(state, async () => tx), { failed: false, more: false })
  assert.deepEqual(state.pending, {})
  assert.equal(state.queue, 0)
  const [done] = state.transactions[row.outcome].events
  assert.equal(done.skipProof, true)
  assert.equal(done.txid, undefined)
})
test('recovers verified hex from a v1 completion and reuses it after restarting offline', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wxmr-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let reads = 0
  const fetchRaw = () =>
    recover(
      async (method, [id, opts]) => {
        reads++
        assert.equal(method, 'getTransaction')
        assert.equal(id, row.outcome)
        assert.deepEqual(opts, {
          encoding: 'base64',
          commitment: 'finalized',
          maxSupportedTransactionVersion: 1,
        })
        return encoded(5)
      },
      row,
      5,
    )
  const load = recoveryCache(dir)
  assert.deepEqual(await Promise.all([load(row, fetchRaw), load(row, fetchRaw)]), [fixture.hex, fixture.hex])
  assert.equal(await recoveryCache(dir)(row, fetchRaw), fixture.hex)
  assert.equal(reads, 1)
})
test('assembles only matching finalized chunks, including duplicate and earlier publication instructions', async () => {
  const responses = {
    [row.outcome]: encoded(5, piece(1100)),
    [signature(4)]: encoded(4, piece(0, zip.subarray(0, 600), 'publish_withdrawal_recovery'), 0),
    [signature(3)]: encoded(3, piece(600, zip.subarray(600, 1100)), 'legacy'),
  }
  const rpc = async (method, [id, options]) => {
    if (method === 'getTransaction') return responses[id]
    assert.equal(id, row.pda)
    assert.equal(options.before, row.outcome)
    assert.equal(options.until, row.signature)
    return [entry(4), entry(4), entry(3)]
  }
  assert.deepEqual(await recover(rpc, row, 5), raw)
  responses[signature(3)] = encoded(3, piece(600, zip.subarray(600, 1099)))
  await assert.rejects(recover(rpc, row, 5), /Incomplete/)
  responses[signature(3)] = encoded(3, piece(599, Buffer.alloc(501, zip[599] ^ 1)))
  await assert.rejects(recover(rpc, row, 5), /Conflicting/)
})
test('rejects wrong signatures, failed transactions, altered data, oversized output and mismatched XMR hashes', async () => {
  const other = gzipSync(Buffer.concat([raw, Buffer.of(0)]))
  const huge = gzipSync(Buffer.alloc(256001))
  const changed = piece()
  changed[changed.length - 1] ^= 1
  for (const tx of [
    { ...encoded(4), slot: 5 },
    { ...encoded(5), meta: { err: 'failed' } },
    encoded(5, changed),
    encoded(5, piece(0, other, 'complete_withdrawal', other)),
    encoded(5, piece(0, huge, 'complete_withdrawal', huge)),
  ])
    await assert.rejects(recover(async () => tx, row, 5))
  assert.equal(await recover(async () => encoded(5), { ...row, pda: payer }, 5), null)
  const legacy = Buffer.concat([piece().subarray(0, 8), str(row.txid), str('discard')])
  assert.equal(await recover(async () => encoded(5, legacy), row, 5), null)
})
test('migrates cached history without reindexing it, preserves pending work and resumes from the cursor', async () => {
  const state = {
    transactions: { [signature(1)]: { events: [{ type: 'mint' }] }, [signature(2)]: { events: [] } },
  }
  await discover(state, async () => [entry(3), entry(2), entry(1)])
  assert.deepEqual(state.pending, { [signature(3)]: 3 })
  const resumed = JSON.parse(JSON.stringify(state))
  await discover(resumed, async (_, [, opts]) => {
    assert.equal(opts.until, signature(3))
    return [entry(4)]
  })
  assert.equal(resumed.queue, 2)
  assert.ok(resumed.transactions[signature(1)])
  assert.equal(resumed.head, signature(4))
})
test('a gap larger than one page is resumable without losing the old head', async () => {
  const state = { head: signature(1), transactions: {} }
  const page = Array.from({ length: 400 }, (_, i) => {
    const bytes = Buffer.alloc(64, 2)
    bytes.writeUInt32LE(403 - i)
    return { ...entry(2), signature: bs58.encode(bytes), slot: 403 - i }
  })
  await discover(state, async () => page)
  const resumed = JSON.parse(JSON.stringify(state))
  await discover(resumed, async (_, [, opts]) => {
    assert.equal(opts.until, signature(1))
    assert.equal(opts.before, page.at(-1).signature)
    return [entry(3), entry(2)]
  })
  assert.equal(resumed.head, page[0].signature)
  assert.equal(resumed.queue, 402)
  assert.equal(resumed.scan, undefined)
})
test('parallel indexing backs off on rate limiting and retains unfinished work', async () => {
  const state = { transactions: {} }
  const entries = Array.from({ length: 12 }, (_, i) => entry(i + 1))
  await discover(state, async () => entries)
  const index = createIndexer()
  let active = 0,
    max = 0
  const rpc = async (_, [id]) => {
    max = Math.max(max, ++active)
    await sleep(2)
    active--
    return encoded(entries.find((e) => e.signature === id).slot, Buffer.of(0))
  }
  const limited = await index(state, async () => {
    throw Object.assign(Error(), { rateLimited: true })
  })
  assert.equal(limited.failed, true)
  assert.equal(state.queue, 12)
  await index(state, rpc)
  assert.equal(max, 2)
  assert.equal(state.queue, 0)
  assert.deepEqual(state.pending, {})
})
test('invalid signature responses cannot advance the saved cursor', async () => {
  const state = { head: signature(1), transactions: {} }
  for (const bad of [
    entry(1),
    { ...entry(2), err: undefined },
    { ...entry(2), confirmationStatus: 'processed' },
  ]) {
    await assert.rejects(discover(state, async () => [entry(3), bad]))
    assert.equal(state.head, signature(1))
    assert.equal(state.pending, undefined)
  }
})
