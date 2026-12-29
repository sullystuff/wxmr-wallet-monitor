# wXMR wallet monitor

A watch-only web viewer for the [wXMR bridge](https://wxmr.io). It reads public Solana mainnet accounts and events and checks published Monero payout hashes on [xmrchain.net](https://xmrchain.net). It requires no wallet connection, view key, spend key or signing service.

## Run locally

Use Node.js 22.13 or newer. From the repository directory, run

```sh
npm ci
npm start
```

Open [http://127.0.0.1:3210](http://127.0.0.1:3210). The balance and recent activity appear as the first requests complete. Initial history indexing can take several minutes. Leave the server running to keep monitoring with the browser closed. Subsequent starts reuse the local `.cache.json`.

The default public Solana RPC is `https://solana-rpc.publicnode.com`. To use a different mainnet provider or port, set these optional variables in a local `.env` file.

```dotenv
SOLANA_RPC_URL=https://solana-rpc.publicnode.com
HOST=127.0.0.1
PORT=3210
```

Run one process per cache directory. The HTTP server has no authentication and binds to loopback by default. RPC configuration stays server-side. The RPC provider can observe bridge queries and xmrchain.net can see which public withdrawal hashes are requested.

## Reading the wallet

- **Balance** comes directly from the bridge heartbeat. Locked equals total minus unlocked. The unlock schedule can include change. A pending transfer can already affect these balances. The display truncates to eight decimals by default. Choose full precision in settings or open a row to see all significant digits.
- **Outgoing** starts with a finalized withdrawal request and its net XMR amount. The wallet column shows the requesting Solana account. Open the row for the Solana signature and, once the bridge publishes it, the Monero TXID. The row switches from **Unconfirmed** to **0 / 10 conf.** immediately when the TXID arrives. Until the explorer recognizes the hash, the initial zero is provisional and details show **Awaiting verification**. Once the explorer reports the first confirmation, the monitor caches the inclusion block and uses the shared Monero height to count subsequent confirmations. It marks the payout confirmed at ten. A chain reorganization that changes inclusion after the first confirmation can leave this count inaccurate. A reversal is marked **Reverted**.
- **Incoming** shows pending deposits from the current heartbeat with their public deposit IDs, observation time and confirmation counts. Zero stays at zero until a heartbeat reports inclusion. From the first reported confirmation, the viewer adds the increase in Monero height since that snapshot. Each new heartbeat replaces the estimate. Reaching ten confirmations does not establish that a mint occurred. Each finalized deposit mint appears with its own Solana signature. Heartbeat entries expire when omitted from the next snapshot. To avoid briefly counting a mint twice, each mint after the snapshot suppresses one pending entry with the same deposit account, owner and exact amount. This is a heuristic because the two sources have no common transaction ID. The Heartbeat tab retains the original count.
- **History** covers the most recent 400 bridge program signatures, including operational transactions that generate no rows. Older records roll off. Select a row to inspect source links and exact amounts. Search accepts public IDs, signatures, accounts, amounts and statuses. CSV export includes all filtered pages.

The bridge program is [EzBkC8P5wxab9kwrtV5hRdynHAfB5w3UPcPXNgMseVA8](https://solscan.io/account/EzBkC8P5wxab9kwrtV5hRdynHAfB5w3UPcPXNgMseVA8). The monitor checks the mainnet genesis hash, program ownership of heartbeat accounts, page generation and digest, and successful bridge log frames. The heartbeat is the operator's reported wallet state. Explorer inclusion verifies the published hash only. It cannot establish the private Monero amount, recipient or full wallet history.

The browser listens for server events at `/api/updates` and fetches `/api/wallet` when the monitor updates. It falls back to five-second polling if the stream disconnects or goes quiet. Returning to the tab also refreshes the wallet. After indexing, the server normally polls Solana signatures every three seconds, the heartbeat every twenty seconds and Monero height every thirty seconds. Only unmined or unverified TXIDs are rechecked when the explorer reports a new block or after about a minute. The status column shows confirmation counts even after ten confirmations. Finalized mints only show “Minted” because incoming hashes are private. The display flags heartbeats over six minutes old and reports upstream errors in the header.

## Tests

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The unit tests run offline. The browser smoke test expects a running server with a heartbeat and at least one outgoing row. Set `VIEWER_URL` for a different port.
