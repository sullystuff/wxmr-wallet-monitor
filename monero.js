import http from 'node:http'
import https from 'node:https'
import { json } from 'node:stream/consumers'
import { SocksProxyAgent } from 'socks-proxy-agent'

const endpoint = new URL(process.env.MONERO_RPC_URL || 'https://node.monerodevs.org:18089')
const transport = endpoint.protocol === 'https:' ? https : http
// Resolve onion names inside Tor. Never retry directly or send them to local DNS.
const onion = endpoint.hostname.replace(/\.$/, '').endsWith('.onion')
const proxy = process.env.MONERO_PROXY_URL || (onion && 'socks5h://127.0.0.1:9050')
if (proxy && !proxy.startsWith('socks5h://')) throw Error('MONERO_PROXY_URL must use socks5h://')
const timeout = proxy ? 30000 : 12000
const agent = proxy ? new SocksProxyAgent(proxy, { keepAlive: true, timeout }) : undefined

export async function daemon(method, params = {}) {
  const url = new URL(endpoint)
  url.pathname = url.pathname.replace(/\/$/, '') + '/' + method
  const options = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeout),
    agent,
  }
  const res = await new Promise((resolve, reject) => {
    transport.request(url, options, resolve).on('error', reject).end(JSON.stringify(params))
  })
  if (res.statusCode !== 200) {
    res.resume()
    throw Error('Monero RPC unavailable')
  }
  const data = await json(res)
  if (data.status !== 'OK' || data.untrusted) throw Error('Invalid Monero RPC response')
  return data
}

export function mainnetHeight(info) {
  if (
    info.mainnet !== true ||
    info.testnet ||
    info.stagenet ||
    info.synchronized !== true ||
    info.offline ||
    info.busy_syncing ||
    !Number.isSafeInteger(info.height) ||
    info.height <= 0
  )
    throw Error('Monero mainnet unavailable')
  return info.height
}

// A restricted daemon can omit requested hashes. Match by hash, never by position.
export function inclusions(ids, txs, height, checked) {
  const proofs = new Map()
  for (const tx of txs) {
    if (!ids.includes(tx.tx_hash) || tx.double_spend_seen) continue
    // Pool entries can have a sentinel block height. Only in_pool establishes zero.
    if (tx.in_pool === true) {
      proofs.set(tx.tx_hash, { block: 0, height, checked })
      continue
    }
    const block = tx.block_height
    if (tx.in_pool === false && Number.isSafeInteger(block) && block > 0 && block < height)
      proofs.set(tx.tx_hash, { block, height, checked })
  }
  return proofs
}
