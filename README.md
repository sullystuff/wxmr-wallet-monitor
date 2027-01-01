# wXMR wallet monitor

A watch-only web viewer for the [wXMR bridge](https://wxmr.io). It reads public Solana mainnet accounts and events and checks published payout hashes with a Monero mainnet node. It requires no wallet connection, view key, spend key or signing service.

## Run locally

Use Node.js 22.13 or newer. From the repository directory, run

```sh
npm ci
npm start
```

Open [http://127.0.0.1:3210](http://127.0.0.1:3210). The balance and recent activity appear as the first requests complete. The first sync reads up to four finalized transactions at a time and slows down when the RPC rate limits requests. Leave the server running to keep monitoring with the browser closed.

To override the default public nodes or local server address, set these optional variables in a local `.env` file and restart the viewer. The defaults are shown below.

```dotenv
SOLANA_RPC_URL=https://solana-rpc.publicnode.com
MONERO_RPC_URL=https://node.monerodevs.org:18089
HOST=127.0.0.1
PORT=3210
```

Set `MONERO_RPC_URL` to the base URL of a synchronized mainnet daemon that supports `/get_info` and `/get_transactions`. Onion addresses automatically use Tor at `socks5h://127.0.0.1:9050`. Set `MONERO_PROXY_URL` to a different `socks5h://` endpoint if needed. The monitor retries the configured node without switching to a public service when Tor or the node is unavailable.

Keep private RPC URLs and credentials in the local `.env` file or environment variables. Git ignores `.env`, `.env.*` and `.cache*`. Keep these files out of shared archives and screenshots too.

Run one process per cache directory. The HTTP server has no authentication and binds to loopback by default. RPC configuration stays server-side. The Solana provider sees bridge queries. The Monero node sees batches of public payout hashes. Clicking a TXID opens [MoneroExplorer](https://moneroexplorer.org) in your browser.

## Reading the wallet

- **Balance** comes directly from the bridge heartbeat. Locked equals total minus unlocked. The unlock schedule can include change. A pending transfer can already affect these balances. The display truncates to eight decimals by default. Choose full precision in settings or open a row to see all significant digits.
- **Outgoing** starts with a finalized withdrawal request and its net XMR amount. The wallet column shows the requesting Solana account. Open the row for the Solana signature and, once the bridge publishes it, the Monero TXID. The row shows **Verifying** until the node recognizes the hash. **0 / 10 conf.** means the node saw it in the mempool. Once mined, the monitor caches the inclusion block and uses the shared Monero height to count confirmations. It marks the payout confirmed at ten. A chain reorganization that changes inclusion after the first confirmation can leave this count inaccurate. A reversal is marked **Reverted**.
- **Private withdrawals** show a lock and stay in Pending until the request completes or is reversed. **Private · Completed** means the bridge recorded completion on Solana. The amount, Solana account and receipt links remain visible. The bridge omits the Monero TXID, payment key and signed transaction, so the viewer skips Monero lookup and cannot show confirmations or hex. Search for `private` to find these rows. CSV exports identify them in the **Withdrawal proof** column and leave the TXID and confirmation count blank. Older cached requests can gain the private label when the viewer reads their completion.
- **Signed XMR transaction** appears in outgoing details once the completion has a TXID. Select **View hex** to retrieve the signed bytes from finalized Solana instructions. For split transactions, the viewer reads earlier publications for the same withdrawal. It checks the SHA-256 digest of the compressed data and recomputes the Monero TXID before showing **Copy hex**. The viewer never rebroadcasts. Older completions may lack a signed transaction. The first view requires a Solana RPC that retains the transaction and supports v1. Verified bytes are cached separately in `.cache-xmr/`. Neither payment proof keys nor raw hex are included in wallet snapshots or CSV exports.
- **Incoming** shows pending deposits from the current heartbeat with their public deposit IDs, observation time and confirmation counts. Zero stays at zero until a heartbeat reports inclusion. From the first reported confirmation, the viewer adds the increase in Monero height since that snapshot. Each new heartbeat replaces the estimate. Reaching ten confirmations does not establish that a mint occurred. Each finalized deposit mint appears with its own Solana signature. Heartbeat entries expire when omitted from the next snapshot. To avoid briefly counting a mint twice, each mint after the snapshot suppresses one pending entry with the same deposit account, owner and exact amount. This is a heuristic because the two sources have no common transaction ID. The Heartbeat tab retains the original count.
- **History** starts with the latest 400 bridge signatures, including operational transactions that generate no rows. The local `.cache.json` retains indexed activity, inclusion records, the latest signature and unfinished work across restarts. The monitor fetches new signatures in pages until it reaches the saved position. It cannot recover history older than the initial window or missing from the provider. The local archive grows over time. Select a row to inspect source links and exact amounts. Search accepts public IDs, signatures, accounts, amounts and statuses. CSV export includes all filtered pages.

The bridge program is [EzBkC8P5wxab9kwrtV5hRdynHAfB5w3UPcPXNgMseVA8](https://solscan.io/account/EzBkC8P5wxab9kwrtV5hRdynHAfB5w3UPcPXNgMseVA8). The monitor checks the mainnet genesis hash, program ownership of heartbeat accounts, page generation and digest, and successful bridge log frames. The heartbeat is the operator's reported wallet state. The node reports inclusion of the published hash only. It cannot establish the private Monero amount, recipient or full wallet history.

The browser listens for server events at `/api/updates` and fetches `/api/wallet` when the monitor updates. It falls back to five-second polling if the stream disconnects or goes quiet. Returning to the tab also refreshes the wallet. After indexing, the server normally polls Solana signatures every three seconds, the heartbeat every twenty seconds and Monero height every thirty seconds. Only unmined or unverified TXIDs are rechecked when the node reports a new block or after about a minute. The status column shows confirmation counts even after ten confirmations. Finalized mints only show “Minted” because incoming hashes are private. The display flags heartbeats over six minutes old and reports upstream errors in the header.

## Tests

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The unit tests run offline. The browser smoke test expects a running server with a heartbeat and at least one outgoing row. Set `VIEWER_URL` for a different port.

The Monero transaction fixture in `test/fixtures/` comes from the Monero Project’s BSD-3-Clause test data. See [the fixture license](test/fixtures/LICENSE).
