import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { getProgramDerivedAddress, isAddress } from '@solana/addresses'
import bs58 from 'bs58'

export const PROGRAM_ID = 'EzBkC8P5wxab9kwrtV5hRdynHAfB5w3UPcPXNgMseVA8'
const hash = (data) => createHash('sha256').update(data).digest()
const discriminator = (name) => hash(name).subarray(0, 8)
const pda = async (...seeds) => (await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds }))[0]
export const heartbeatAddress = await pda('heartbeat')
const uint = (n) => Number.isSafeInteger(n) && n >= 0
const amount = (n) => typeof n === 'string' && /^(0|[1-9]\d{0,19})$/.test(n) && BigInt(n) < 2n ** 64n
function check(ok) {
  if (!ok) throw Error('Invalid bridge account or payload')
}
function account(info, name) {
  check(info?.owner === PROGRAM_ID && info.data[1] === 'base64')
  const bytes = Buffer.from(info.data[0], 'base64')
  check(bytes.subarray(0, 8).equals(discriminator('account:' + name)))
  return bytes
}

export async function heartbeat(rpc, previous) {
  const options = { encoding: 'base64', commitment: 'finalized' }
  const { value, context } = await rpc('getAccountInfo', [heartbeatAddress, options])
  const root = account(value, 'Heartbeat')
  check(root.length === 58)
  const generation = Number(root.readBigUInt64LE(8)),
    updatedAt = Number(root.readBigInt64LE(16)),
    count = root.readUInt16LE(24)
  check(uint(generation) && generation && uint(updatedAt) && count && count <= 128)
  if (previous?.generation === generation) return previous
  check(!previous || previous.generation < generation)
  const pages = []
  for (let i = 0; i < count; i++)
    pages.push(await pda('heartbeat-page', Buffer.of(generation % 2), Buffer.of(i, 0)))
  const chunks = []
  for (let i = 0; i < count; i += 100) {
    const result = await rpc('getMultipleAccounts', [
      pages.slice(i, i + 100),
      { ...options, minContextSlot: context.slot },
    ])
    for (const page of result.value) {
      const bytes = account(page, 'HeartbeatPage')
      const size = bytes.readUInt32LE(18)
      check(
        bytes.readBigUInt64LE(8) === BigInt(generation) &&
          bytes.readUInt16LE(16) === chunks.length &&
          size > 0 &&
          size <= 700 &&
          bytes.length >= 22 + size,
      )
      chunks.push(bytes.subarray(22, 22 + size))
    }
  }
  const payload = Buffer.concat(chunks)
  check(chunks.length === count && hash(payload).equals(root.subarray(26)))
  const h = JSON.parse(gunzipSync(payload, { maxOutputLength: 2_000_000 }))
  check(
    h.format === 'wxmr-heartbeat-v1' &&
      uint(h.observedAt) &&
      uint(h.moneroHeight) &&
      amount(h.balanceAtomic) &&
      amount(h.unlockedAtomic) &&
      BigInt(h.balanceAtomic) >= BigInt(h.unlockedAtomic) &&
      Array.isArray(h.deposits) &&
      Array.isArray(h.unlocks),
  )
  const seen = new Set()
  const deposits = h.deposits.map(({ id, account, deposit, amountAtomic, confirmations, blocks, status }) => {
    check(
      typeof id === 'string' &&
        /^[a-f0-9]{20}$/.test(id) &&
        !seen.has(id) &&
        isAddress(account) &&
        isAddress(deposit) &&
        amount(amountAtomic) &&
        uint(confirmations) &&
        blocks === Math.max(0, 10 - confirmations) &&
        ['ready', 'minting', 'below-minimum', 'confirming'].includes(status),
    )
    seen.add(id)
    return { id, owner: account, pda: deposit, amountAtomic, confirmations, blocks, status }
  })
  let available = BigInt(h.unlockedAtomic),
    last = 0
  const unlocks = h.unlocks.map(({ blocks, amountAtomic, availableAtomic }) => {
    check(uint(blocks) && blocks > last && amount(amountAtomic) && amount(availableAtomic))
    available += BigInt(amountAtomic)
    check(available === BigInt(availableAtomic) && available <= BigInt(h.balanceAtomic))
    last = blocks
    return { blocks, amountAtomic, availableAtomic }
  })
  return {
    generation,
    updatedAt,
    observedAt: h.observedAt,
    moneroHeight: h.moneroHeight,
    balanceAtomic: h.balanceAtomic,
    unlockedAtomic: h.unlockedAtomic,
    unlocks,
    deposits,
    address: heartbeatAddress,
  }
}

// Anchor event layouts shared with the wXMR explorer, including legacy requests.
const TYPES = {
  mint: { event: 'DepositMintedEvent', aliases: ['DepositCompletedEvent'] },
  withdraw: { event: 'WithdrawRequestedEvent' },
  complete: { event: 'WithdrawCompletedEvent' },
  refund: { event: 'WithdrawRevertedEvent' },
}
const definitions = Object.entries(TYPES).flatMap(([type, definition]) =>
  [definition.event, ...(definition.aliases || [])].map((name) => ({
    type,
    name,
    discriminator: createHash('sha256').update(`event:${name}`).digest().subarray(0, 8),
  })),
)

class Reader {
  constructor(bytes) {
    this.bytes = bytes
    this.offset = 8
  }
  take(n) {
    if (this.offset + n > this.bytes.length) throw new Error('Truncated bridge event')
    const value = this.bytes.subarray(this.offset, this.offset + n)
    this.offset += n
    return value
  }
  key() {
    return bs58.encode(this.take(32))
  }
  u64() {
    return this.take(8).readBigUInt64LE().toString()
  }
  i64() {
    return this.take(8).readBigInt64LE().toString()
  }
  string() {
    return new TextDecoder('utf-8', { fatal: true }).decode(this.take(this.take(4).readUInt32LE()))
  }
  bool() {
    const value = this.take(1)[0]
    if (value > 1) throw new Error('Invalid bridge event boolean')
    return value === 1
  }
}

export function decodeEvent(bytes) {
  if (bytes.length < 8) throw new Error('Truncated bridge event')
  const definition = definitions.find((d) => bytes.subarray(0, 8).equals(d.discriminator))
  // Keep bridge activity and refund accounting; ignore operational events.
  if (!definition) return null
  const reader = new Reader(bytes)
  const data = { pda: reader.key(), owner: reader.key() }
  if (definition.type === 'complete') {
    data.amountAtomic = reader.u64()
    reader.string() // destination
    const txid = reader.string().toLowerCase()
    const keyLength = reader.take(4).readUInt32LE()
    reader.take(keyLength) // skip transaction key, never persist it
    if (!txid && !keyLength) data.skipProof = true
    else {
      check(/^[0-9a-f]{64}$/.test(txid))
      data.txid = txid
    }
  }
  if (definition.type === 'mint') {
    data.amountAtomic = reader.u64()
    data.totalDepositedAtomic = definition.name === 'DepositCompletedEvent' ? null : reader.u64()
  }
  if (definition.type === 'refund') {
    data.amountAtomic = reader.u64()
    // The original event predates withdrawal fees.
    const modern =
      bytes.length >= reader.offset + 12 &&
      bytes.readUInt32LE(reader.offset + 8) === bytes.length - reader.offset - 12
    data.feeAtomic = modern ? reader.u64() : null
    reader.string()
  }
  if (definition.type === 'withdraw') {
    data.nonce = reader.u64()
    data.amountAtomic = reader.u64()
    // Historical layouts in bridge source: 1b90572 (no fee/exact_out),
    // 5ab4e32 (exact_out), 11e955b onward (fee + exact_out).
    const layout = [
      { fee: true, exactOut: true },
      { fee: false, exactOut: true },
      { fee: false, exactOut: false },
    ].find((candidate) => {
      const offset = reader.offset + (candidate.fee ? 8 : 0)
      if (bytes.length < offset + 4) return false
      const length = bytes.readUInt32LE(offset)
      if (bytes.length !== offset + 4 + length + (candidate.exactOut ? 1 : 0) + 8) return false
      if (!candidate.fee) {
        // Prevent truncated modern data from masquerading as a legacy string.
        const address = bytes.subarray(offset + 4, offset + 4 + length).toString('ascii')
        return [95, 106].includes(length) && /^[1-9A-HJ-NP-Za-km-z]+$/.test(address)
      }
      return true
    })
    if (!layout) throw new Error('Truncated or changed withdrawal event')
    data.feeAtomic = layout.fee ? reader.u64() : null
    reader.string()
    data.exactOut = layout.exactOut ? reader.bool() : null
    data.timestamp = reader.i64()
  }
  if (reader.offset !== bytes.length) throw new Error('Bridge event schema changed')
  return { type: definition.type, ...data }
}

export function decodeLogs(logs) {
  if (!Array.isArray(logs)) throw new Error('Transaction logs unavailable')
  const stack = []
  const events = []
  for (const [index, line] of logs.entries()) {
    if (/log truncated/i.test(line)) throw new Error('Transaction logs truncated')
    const invoke = /^Program (\w+) invoke \[(\d+)\]$/.exec(line)
    if (invoke) {
      if (Number(invoke[2]) !== stack.length + 1) throw new Error('Incomplete transaction logs')
      stack.push({ program: invoke[1], events: [] })
      continue
    }
    const end = /^Program (\w+) (success|failed:.*)$/.exec(line)
    if (end) {
      const frame = stack.pop()
      if (!frame || frame.program !== end[1]) throw new Error('Incomplete transaction logs')
      if (end[2] === 'success') (stack.at(-1)?.events ?? events).push(...frame.events)
      continue
    }
    const frame = stack.at(-1)
    if (frame?.program !== PROGRAM_ID) continue
    // Both requests emit the same event. Scope Anchor's instruction name to
    // this invocation so wrapper calls and sibling requests stay independent.
    if (line === 'Program log: Instruction: RequestPrivateWithdraw') frame.skipProof = true
    if (line === 'Program log: Instruction: RequestWithdrawal') frame.skipProof = false
    if (line.startsWith('Program data: ')) {
      const event = decodeEvent(Buffer.from(line.slice(14), 'base64'))
      if (event?.type === 'withdraw' && frame.skipProof !== undefined) event.skipProof = frame.skipProof
      if (event) frame.events.push({ index, ...event })
    }
  }
  if (stack.length) throw new Error('Incomplete transaction logs')
  return events
}

// The bridge previously used separate publish and completion instructions.
const complete = discriminator('global:complete_withdrawal')
const oldComplete = discriminator('global:complete_withdrawal_with_recovery')
const publish = discriminator('global:publish_withdrawal_recovery')

export function recoveryPiece(bytes, txid) {
  const tag = bytes.subarray(0, 8)
  const publication = tag.equals(publish)
  if (!publication && !tag.equals(complete) && !tag.equals(oldComplete)) return
  const reader = new Reader(bytes)
  if (reader.string().toLowerCase() !== txid) return
  const u32 = () => reader.take(4).readUInt32LE()
  if (!publication) reader.take(u32()) // Skip the proof key without decoding or saving it.
  if (tag.equals(complete) && reader.offset === bytes.length) return // Original two-string layout.
  const digest = reader.take(32)
  const total = u32()
  const offset = u32()
  const data = reader.take(u32())
  check(
    total <= 300_000 &&
      data.length > 0 &&
      data.length <= 3000 &&
      offset + data.length <= total &&
      reader.offset === bytes.length,
  )
  return { digest, total, offset, data, final: !publication && offset + data.length === total }
}
