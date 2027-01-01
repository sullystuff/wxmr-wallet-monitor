const $ = (s) => document.querySelector(s)
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`
document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon(el.dataset.icon)))
const dialog = $('dialog')
let detailHTML
const prefs = JSON.parse(localStorage.getItem('display') || '{}')
let lastTable = ''
const limit = 10
let data = { rows: [], errors: [] },
  tab = 'history',
  page = 0,
  reverse = false,
  failed = false,
  active = null
const save = () => localStorage.setItem('display', JSON.stringify(prefs))
const now = () => Math.floor(Date.now() / 1000)
const pending = (r) => !['Reverted', 'Confirmed', 'Completed', 'Minted'].includes(r.status)
const proofMode = (r) => (r.skipProof ? 'Private' : r.txid || r.skipProof === false ? 'Public' : '')
const direction = (r) => (r.type === 'withdraw' ? 'Outgoing' : 'Incoming')
const rowKey = (r) => r.id || r.signature + '-' + r.index
const solTx = (id) => 'https://solscan.io/tx/' + id
const solAddr = (id) => 'https://solscan.io/account/' + id
const xmrTx = (id) => 'https://moneroexplorer.org/tx/' + id
const num = (n) => n?.toLocaleString('en-US') ?? '—'
function amount(raw, places = 12) {
  if (raw == null) return '—'
  const s = String(raw).padStart(13, '0')
  const part = s.slice(-12).slice(0, places)
  if (places < 12 && BigInt(raw) > 0n && BigInt(raw) < 10n ** BigInt(12 - places))
    return '<0.' + '0'.repeat(places - 1) + '1'
  return num(Number(s.slice(0, -12))) + '.' + part.replace(/(?<=\d\d)0+$/, '')
}
function date(time, seconds = false) {
  if (!time) return ['—', '']
  const options = prefs.utc ? { timeZone: 'UTC' } : {}
  const d = new Date(time * 1000)
  return [
    d.toLocaleDateString('en-US', { ...options, month: 'short', day: 'numeric', year: 'numeric' }),
    d.toLocaleTimeString('en-GB', {
      ...options,
      hour: '2-digit',
      minute: '2-digit',
      second: seconds ? '2-digit' : undefined,
    }),
  ]
}
const fullDate = (t) => date(t, true).join(' ') + (prefs.utc ? ' UTC' : ' local')
const age = (t) => (now() - t < 60 ? 'just now' : Math.floor((now() - t) / 60) + 'm ago')
const field = (label, value) => `<div class="field"><span>${label}</span><span>${value}</span></div>`
function idLink(id, url, short = false, label = 'ID') {
  const text = short
    ? id.slice(0, 4) +
      '<span>' +
      id.slice(4, 8) +
      '</span>…<span>' +
      id.slice(-7, -4) +
      '</span>' +
      id.slice(-4)
    : id
  return `<span class="tx">${url ? `<a href="${url}" rel="noopener noreferrer" target="_blank" title="${id}">${text}</a>` : text}
    <button class="copy" title="Copy ${label}" aria-label="Copy ${label}" data-copy="${id}">${icon('copy')}</button></span>`
}
function balances() {
  $('#hide').innerHTML = icon(prefs.hidden ? 'eye-off' : 'eye')
  $('#hide').title = prefs.hidden ? 'Show balance' : 'Hide balance'
  $('#hide').setAttribute('aria-label', $('#hide').title)
  const h = data.beat
  for (const [id, value] of [
    ['balance', h?.balanceAtomic],
    ['unlocked', h?.unlockedAtomic],
    ['locked', h && BigInt(h.balanceAtomic) - BigInt(h.unlockedAtomic)],
  ]) {
    $('#' + id).textContent = prefs.hidden ? '••••••' : amount(value, prefs.precise ? 12 : 8)
    $('#' + id).title = prefs.hidden ? '' : amount(value) + ' XMR'
  }
}
function filtered() {
  const q = $('#search').value.toLowerCase().trim()
  const list = data.rows.filter(
    (r) =>
      (tab !== 'pending' || pending(r)) &&
      (!$('#filter').value || direction(r) === $('#filter').value) &&
      (!q ||
        [
          r.id,
          r.txid,
          r.signature,
          r.outcome,
          r.owner,
          r.pda,
          amount(r.amountAtomic),
          r.status,
          proofMode(r),
          direction(r),
        ].some((v) => v?.toLowerCase().includes(q))),
  )
  return reverse ? list.reverse() : list
}
function status(r) {
  if (r.skipProof) {
    const style = r.status === 'Reverted' ? 'reverted' : pending(r) ? 'pending' : 'completed'
    return `<span title="Private withdrawal · ${r.status} on Solana" class="status private ${style}">${icon('lock-keyhole')}Private · ${r.status}</span>`
  }
  if (r.status === 'Reverted') return '<span class="status reverted">Reverted</span>'
  let text = r.status
  if (r.confirmations != null) {
    const count = num(r.confirmations)
    if (r.status === 'Confirmed') text = count + ' conf.'
    else if (r.status === 'Confirming') text = count + (r.confirmations >= 10 ? ' conf.' : ' / 10 conf.')
    else text += ' · ' + count + ' conf.'
  }
  const hint =
    r.txid && !r.checked
      ? 'TXID published, awaiting Monero verification'
      : r.confirmations != null
        ? r.confirmations + ' Monero confirmations'
        : r.status
  return `<span title="${hint}" class="status ${pending(r) ? 'pending' : ''}">${icon(pending(r) ? 'clock-3' : 'circle-check')}${text}</span>`
}
function history() {
  const list = filtered()
  const pages = Math.ceil(list.length / limit)
  page = Math.max(0, Math.min(pages - 1, page))
  const start = page * limit
  const rows = list
    .slice(start, start + limit)
    .map((r) => {
      const out = r.type === 'withdraw',
        [day, hour] = date(r.time)
      const key = rowKey(r)
      return `<tr data-row="${key}" class="${out ? 'out' : 'in'}">
      <td><span class="type" title="${direction(r)}">${icon(out ? 'arrow-up-right' : 'arrow-down-left')}${direction(r)}</span></td>
      <td title="${r.id ? 'Heartbeat observation' : 'Solana event'} · ${fullDate(r.time)}"><span class="date">${day}<span>${hour}</span></span></td>
      <td class="wallet">${idLink(r.owner, solAddr(r.owner), true, 'wallet address')}</td>
      <td class="value" title="${amount(r.amountAtomic)} XMR">${r.status === 'Reverted' ? '' : out ? '−' : '+'}${amount(r.amountAtomic, prefs.precise ? 12 : 8)}</td>
      <td>${status(r)}</td>
      <td><button title="Transaction details" aria-label="View transaction details">${icon('chevron-right')}</button></td></tr>`
    })
    .join('')
  const message =
    failed && !data.solanaAt
      ? 'Wallet unavailable'
      : !data.solanaAt || (!data.rows.length && data.queue)
        ? 'Syncing bridge events…'
        : $('#filter').value || $('#search').value
          ? 'No matching transactions'
          : tab === 'pending'
            ? 'No pending transfers'
            : 'No recent transactions'
  const content = rows || `<tr><td colspan="6" class="empty">${message}</td></tr>`
  if (lastTable !== content) {
    $('tbody').innerHTML = content
    lastTable = content
  }
  $('#summary').innerHTML =
    `<span>${list.length ? start + 1 : 0}–${Math.min(start + limit, list.length)} of ${list.length} transactions${data.queue ? ' · Syncing history…' : ''}</span><div class="spacer"></div>
    <button aria-label="Previous page" data-page="-1" ${page ? '' : 'disabled'}>${icon('chevron-left')}</button>
    ${page + 1} / ${pages || 1}
    <button aria-label="Next page" data-page="1" ${page + 1 < pages ? '' : 'disabled'}>${icon('chevron-right')}</button>`
  $('#export').disabled = !list.length
}
function heartbeat() {
  const h = data.beat
  $('#heartbeat').innerHTML = h
    ? field('Observed', fullDate(h.observedAt)) +
      field('Generation', num(h.generation)) +
      field('Monero height', num(h.moneroHeight)) +
      field('Heartbeat account', idLink(h.address, solAddr(h.address), true)) +
      field('Pending deposits at observation', h.deposits.length) +
      '<h3>Unlock schedule</h3><p>Locked outputs can include change from withdrawals. Block counts are relative to the heartbeat height.</p>' +
      (h.unlocks
        .map((u) =>
          field(
            'In ' + u.blocks + ' block' + (u.blocks === 1 ? '' : 's'),
            prefs.hidden ? '••••••' : amount(u.amountAtomic) + ' XMR',
          ),
        )
        .join('') || 'No scheduled unlocks')
    : '<p>Waiting for a verified heartbeat.</p>'
}
function connection() {
  const h = data.beat
  const warnings = []
  if (failed) warnings.push('Viewer disconnected. Retrying…')
  if (data.errors.length) warnings.push(data.errors.join(', ') + ' unavailable. Retrying…')
  const stale = h && (now() - h.observedAt > 360 || h.observedAt > now() + 30)
  if (stale) warnings.push('Stale heartbeat. Balances and pending deposits may be outdated.')
  if (now() - data.solanaAt > 90 || now() - data.moneroAt > 90) warnings.push('Network data may be outdated.')
  const online = !warnings.length && Boolean(data.solanaAt && data.moneroAt && h)
  $('#connection').setAttribute('aria-label', 'Network status')
  $('#connection span').textContent = warnings.length ? 'Degraded' : online ? 'Connected' : 'Connecting'
  $('#connection').classList.toggle('online', online)
  $('#warning').textContent = warnings.join(' ')
  $('#warning').hidden = !warnings.length
  $('#pulse').classList.toggle('online', !!h && !stale && !failed)
  $('#last').textContent = h ? 'Heartbeat ' + age(h.observedAt) : 'Waiting for heartbeat'
  $('#sol').textContent = num(data.slot)
  $('#sol').title = 'Latest indexed program activity slot'
  $('#xmr').textContent = num(data.height)
}
function render() {
  balances()
  connection()
  $('#count').textContent = data.rows.filter(pending).length
  $('#heartbeat').hidden = tab !== 'heartbeat'
  $('#tools').hidden = $('#history').hidden = tab === 'heartbeat'
  if (tab === 'heartbeat') heartbeat()
  else history()
  if (active) details(active)
  else if (dialog.open && $('h2').textContent === 'Network status') networkStatus()
}
function show(title, html) {
  $('h2').textContent = title
  if (detailHTML !== html) {
    $('#detail').innerHTML = html
    detailHTML = html
  }
  if (!dialog.open) dialog.showModal()
}
function transferNote(r) {
  if (r.id)
    return 'The heartbeat publishes a deposit ID, not the Monero hash. After the first reported confirmation, the count includes new Monero blocks since that snapshot. Only a Solana mint marks the deposit minted.'
  if (r.type === 'mint') return 'Finalized deposit mint on Solana. The incoming Monero hash is private.'
  if (r.status === 'Reverted') return 'The bridge reversed this request.'
  if (r.skipProof)
    return r.outcome
      ? 'The bridge completed this withdrawal on Solana without publishing the Monero TXID or signed transaction. This viewer cannot verify Monero confirmations.'
      : 'Waiting for the bridge to complete this withdrawal. The requester opted out of publishing the Monero TXID and signed transaction.'
  if (!r.txid) return 'Waiting for the bridge to complete this withdrawal.'
  return 'The amount is the net withdrawal request. The Monero node checks inclusion of the published hash. Ten confirmations mark a payout confirmed.'
}
function details(key) {
  const r = data.rows.find((item) => rowKey(item) === key)
  if (!r) {
    active = null
    return show(
      'Activity updated',
      '<p>This entry is no longer in the latest snapshot. Check History for new mint events.</p>',
    )
  }
  active = key
  const out = r.type === 'withdraw'
  show(
    direction(r) + ' transfer',
    field('Amount', amount(r.amountAtomic) + ' XMR') +
      field('Status', status(r)) +
      (r.skipProof ? field('Withdrawal proof', 'Opted out') : '') +
      field(r.id ? 'Observed in heartbeat' : 'Solana event', fullDate(r.time)) +
      (r.confirmations != null ? field('Monero confirmations', num(r.confirmations)) : '') +
      (r.id ? field('Reported by heartbeat', num(r.reportedConfirmations)) : '') +
      (r.checked
        ? field('TXID checked', fullDate(r.checked))
        : r.txid
          ? field('Monero', 'Awaiting verification')
          : '') +
      (r.block ? field('Monero block', num(r.block)) : '') +
      (r.txid ? field('Monero TXID', idLink(r.txid, xmrTx(r.txid))) : '') +
      (out && r.txid
        ? field(
            'Signed XMR transaction',
            '<button id="view-signed">View hex' + icon('chevron-right') + '</button>',
          )
        : '') +
      (r.id ? field('Public deposit ID', idLink(r.id)) : '') +
      (r.signature
        ? field(out ? 'Withdrawal request' : 'Solana mint', idLink(r.signature, solTx(r.signature)))
        : '') +
      (r.outcome
        ? field(r.status === 'Reverted' ? 'Reversal' : 'Completion', idLink(r.outcome, solTx(r.outcome)))
        : '') +
      field('Bridge record', idLink(r.pda, solAddr(r.pda))) +
      field('Solana account', idLink(r.owner, solAddr(r.owner))) +
      '<p>' +
      transferNote(r) +
      '</p>',
  )
  if ($('#view-signed')) $('#view-signed').onclick = () => viewSigned(r)
}
async function viewSigned(row) {
  active = null
  show(
    'Signed XMR transaction',
    '<button id="back">' +
      icon('chevron-left') +
      'Outgoing transfer</button>' +
      field('Monero TXID', idLink(row.txid, xmrTx(row.txid))) +
      '<div id="signed"></div>',
  )
  dialog.scrollTop = 0
  $('#back').onclick = () => {
    details(rowKey(row))
    $('#view-signed')?.focus()
  }
  $('#back').focus()
  const panel = $('#signed')
  panel.innerHTML = '<p role="status">Loading signed transaction from Solana…</p>'
  try {
    const res = await fetch('/api/signed-xmr/' + row.pda + '/' + row.txid)
    if (!res.ok) throw Error()
    const { hex } = await res.json()
    if (hex === null) {
      panel.innerHTML = '<p>No signed transaction was published with this completion.</p>'
      return
    }
    if (typeof hex !== 'string' || !/^[0-9a-f]+$/.test(hex) || hex.length % 2) throw Error()
    panel.innerHTML =
      '<div class="bar"><span>Raw hex · ' +
      num(hex.length / 2) +
      ' bytes</span>' +
      '<button id="copy-hex">' +
      icon('copy') +
      'Copy hex</button></div>' +
      '<textarea readonly spellcheck="false" aria-label="Signed XMR transaction hex"></textarea>' +
      '<p>The signed transaction from Solana matches the Monero TXID. Copy the hex for Monero mainnet rebroadcast. This viewer is read-only.</p>'
    panel.querySelector('textarea').value = hex
    panel.querySelector('button').dataset.copy = hex
  } catch {
    panel.innerHTML = '<p>Could not load or verify the signed transaction.</p><button>Retry</button>'
    panel.querySelector('button').onclick = () => viewSigned(row)
  }
}
function switchTab(next) {
  tab = next
  document
    .querySelectorAll('[data-tab]')
    .forEach((el) => el.setAttribute('aria-pressed', el.dataset.tab === tab))
  $('#search').value = $('#filter').value = ''
  $('#direction').textContent = 'All types'
  page = 0
  render()
}
$('#settings').onclick = () => {
  show(
    'Display settings',
    field('Time zone', '<select id="utc"><option>Local</option><option>UTC</option></select>') +
      field(
        'Decimal places',
        '<select id="precise"><option>Up to 8</option><option>Full (12)</option></select>',
      ) +
      '<p>Short amounts are truncated. Transaction details and CSV exports always include the exact amount.</p>',
  )
  for (const key of ['utc', 'precise']) {
    const input = $('#' + key)
    input.selectedIndex = prefs[key] ? 1 : 0
    input.onchange = () => {
      prefs[key] = !!input.selectedIndex
      save()
      render()
    }
  }
}
const networkStatus = () =>
  show(
    'Network status',
    field('Solana mainnet', fullDate(data.solanaAt)) +
      field('Monero mainnet', fullDate(data.moneroAt)) +
      field('Heartbeat checked', fullDate(data.heartbeatAt)) +
      field('Signatures left to scan', data.queue ?? '—') +
      (data.program ? field('Bridge program', idLink(data.program, solAddr(data.program), true)) : '') +
      '<p>History starts with 400 recent bridge signatures and keeps new activity across restarts. The balance comes from the bridge heartbeat. Pending transfers may already be reflected in it.</p>',
  )
$('#connection').onclick = networkStatus
$('#close').onclick = () => dialog.close()
dialog.onclose = () => {
  active = null
  detailHTML = null
}
dialog.onclick = (e) => {
  if (e.target === dialog && !dialog.matches(':hover')) dialog.close()
}
$('#hide').onclick = () => {
  prefs.hidden = !prefs.hidden
  save()
  render()
}
$('#pulse').onclick = () => {
  switchTab('heartbeat')
  $('.panel').scrollIntoView()
}
$('#search').oninput = () => {
  page = 0
  history()
}
$('#filter').onchange = (e) => {
  $('#direction').textContent = e.target.value || 'All types'
  page = 0
  history()
}
$('#sort').onclick = () => {
  reverse = !reverse
  $('#sort').innerHTML = 'Date &amp; time ' + icon(reverse ? 'arrow-up' : 'arrow-down')
  page = 0
  history()
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('button')
  if (button?.dataset.copy) {
    try {
      await navigator.clipboard.writeText(button.dataset.copy)
      const hex = button.id === 'copy-hex'
      button.innerHTML = icon('check') + (hex ? 'Copied' : '')
      setTimeout(() => (button.innerHTML = icon('copy') + (hex ? 'Copy hex' : '')), 1400)
    } catch {
      prompt(button.id === 'copy-hex' ? 'Copy hex' : 'Copy ID', button.dataset.copy)
    }
    return
  }
  if (button?.dataset.tab) switchTab(button.dataset.tab)
  if (button?.dataset.page) {
    page += Number(button.dataset.page)
    history()
    $('.panel').scrollIntoView({ block: 'nearest' })
  }
  const row = e.target.closest('tr[data-row]')
  if (row && !e.target.closest('a')) details(row.dataset.row)
})
$('#export').onclick = () => {
  const csv = [
    'UTC,Type,XMR,Status,Confirmations,Solana wallet,Monero TXID,Solana signature,Deposit ID,Outcome signature,Withdrawal proof',
    ...filtered().map((r) =>
      [
        new Date(r.time * 1000).toISOString(),
        direction(r),
        amount(r.amountAtomic).replaceAll(',', ''),
        r.status,
        r.confirmations,
        r.owner,
        r.txid,
        r.signature,
        r.id,
        r.outcome,
        proofMode(r),
      ].join(','),
    ),
  ].join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  a.download = 'wxmr-' + tab + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
let busy = false,
  queued = false
async function refresh() {
  if (busy) {
    queued = true
    return
  }
  busy = true
  try {
    const res = await fetch('/api/wallet', { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw Error()
    data = await res.json()
    failed = false
  } catch {
    failed = true
  }
  busy = false
  render()
  if (queued) {
    queued = false
    refresh()
  }
}
$('#refresh').onclick = () => {
  $('#refresh').classList.add('busy')
  setTimeout(() => $('#refresh').classList.remove('busy'), 720)
  refresh()
}
render()
refresh()
// Notifications trigger a fresh snapshot. Fall back to polling on lost or buffered streams.
let lastNotice = 0
if ('EventSource' in window) {
  const updates = new EventSource('/api/updates')
  updates.onmessage = () => {
    lastNotice = Date.now()
    refresh()
  }
  updates.onerror = () => {
    lastNotice = 0
  }
}
setInterval(() => {
  if (Date.now() - lastNotice > 15000) refresh()
  else connection()
}, 5000)
window.addEventListener('online', refresh)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
