import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { getCompiledTransactionMessageDecoder } from '@solana/transaction-messages'
import bs58 from 'bs58'
import { PROGRAM_ID, recoveryPiece } from './bridge.js'
import { readTransaction, signatures } from './history.js'
import { xmrTransactionHash, MAX_XMR_TRANSACTION_BYTES } from './xmr-transaction.js'

const decoder = getCompiledTransactionMessageDecoder()
function pieces({ messageBytes, meta }, { pda, txid }) {
  const msg = decoder.decode(messageBytes)
  const keys = [
    ...msg.staticAccounts,
    ...(meta.loadedAddresses?.writable ?? []),
    ...(meta.loadedAddresses?.readonly ?? []),
  ]
  const found = []
  function add(program, accounts, data) {
    if (keys[program] !== PROGRAM_ID || keys[accounts?.[1]] !== pda || !data) return
    if (typeof data === 'string' && data.length > 5600) throw Error('Oversized instruction')
    const bytes = Buffer.from(typeof data === 'string' ? bs58.decode(data) : data)
    const piece = recoveryPiece(bytes, txid)
    if (piece) found.push(piece)
  }
  if (msg.version === 1) {
    msg.instructionHeaders.forEach((header, i) => {
      const payload = msg.instructionPayloads[i]
      add(header.programAccountIndex, payload.instructionAccountIndices, payload.instructionData)
    })
  } else {
    for (const ix of msg.instructions) add(ix.programAddressIndex, ix.accountIndices, ix.data)
  }
  for (const group of meta.innerInstructions ?? [])
    for (const ix of group.instructions) add(ix.programIdIndex, ix.accounts, ix.data)
  return found
}

// Anchor recovery to the indexed completion. Most withdrawals fit in that
// single instruction. Only fetch earlier PDA history for split transactions.
export async function recover(rpc, row, completionSlot) {
  const last = pieces(await readTransaction(rpc, row.outcome, completionSlot), row)
  const final = last.find((piece) => piece.final)
  if (!final) return null
  const compressed = Buffer.alloc(final.total)
  const seen = Buffer.alloc(final.total)
  let missing = final.total
  function merge(chunks) {
    for (const { digest, total, offset, data } of chunks) {
      if (total !== final.total || !digest.equals(final.digest)) continue
      for (let i = 0; i < data.length; i++) {
        const at = offset + i
        if (seen[at] && compressed[at] !== data[i]) throw Error('Conflicting recovery data')
        if (!seen[at]) missing--
        seen[at] = 1
        compressed[at] = data[i]
      }
    }
  }
  merge(last)
  let before = row.outcome
  for (let page = 0; missing && page < 20; page++) {
    const entries = await signatures(rpc, row.pda, { before, until: row.signature, limit: 100 })
    for (const { signature, slot, err } of entries) {
      if (err !== null || slot < row.slot || slot > completionSlot) continue
      merge(pieces(await readTransaction(rpc, signature, slot), row))
      if (!missing) break
    }
    if (entries.length < 100) break
    before = entries.at(-1).signature
  }
  if (missing || !createHash('sha256').update(compressed).digest().equals(final.digest))
    throw Error('Incomplete or corrupt recovery data')
  const raw = gunzipSync(compressed, { maxOutputLength: MAX_XMR_TRANSACTION_BYTES })
  if (xmrTransactionHash(raw) !== row.txid) throw Error('Mismatched XMR transaction')
  return raw
}

// Keep public bytes out of the frequently rewritten history and wallet responses.
// Use the completion signature and PDA, since batched withdrawals can share a TXID.
export function recoveryCache(dir) {
  const pending = new Map()
  async function load(file, row, fetchRaw) {
    try {
      const raw = await readFile(file)
      if (!raw.length) return null
      if (xmrTransactionHash(raw) === row.txid) return raw.toString('hex')
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error
    }
    const raw = await fetchRaw()
    await mkdir(dir, { recursive: true })
    await writeFile(file + '.tmp', raw ?? Buffer.alloc(0))
    await rename(file + '.tmp', file)
    return raw?.toString('hex') ?? null
  }
  return (row, fetchRaw) => {
    const file = join(dir, row.outcome + '-' + row.pda)
    if (!pending.has(file))
      pending.set(
        file,
        load(file, row, fetchRaw).finally(() => pending.delete(file)),
      )
    return pending.get(file)
  }
}
