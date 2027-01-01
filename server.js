import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { snapshot, start, signedXmr } from './monitor.js'

const assets = new Map()
for (const file of ['index.html', 'style.css', 'app.js', 'landscape.js', 'monero.svg']) {
  const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' }[
    file.split('.')[1]
  ]
  assets.set('/' + file, [mime, readFileSync('public/' + file)])
}
assets.set('/inter.woff2', [
  'font/woff2',
  readFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),
])
const names = [
  'eye',
  'eye-off',
  'shield-check',
  'refresh-cw',
  'settings',
  'lock-keyhole',
  'lock-keyhole-open',
  'history',
  'clock-3',
  'activity',
  'search',
  'chevron-down',
  'chevron-right',
  'chevron-left',
  'download',
  'copy',
  'circle-check',
  'arrow-down-left',
  'arrow-up-right',
  'x',
  'arrow-down',
  'arrow-up',
  'check',
  'sliders-horizontal',
]
const sprite = names
  .map((name) => {
    const svg = readFileSync('node_modules/lucide-static/icons/' + name + '.svg', 'utf8')
    return (
      '<symbol id="' +
      name +
      '" viewBox="0 0 24 24">' +
      svg.split(/<svg[^>]*>/)[1].split('</svg>')[0] +
      '</symbol>'
    )
  })
  .join('')
assets.set('/icons.svg', ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg">' + sprite + '</svg>'])
const port = Number(process.env.PORT || 3210),
  host = process.env.HOST || '127.0.0.1'
// Send small invalidations, coalescing updates from the same indexing pass.
const listeners = new Set()
let scheduled
function notify() {
  if (!listeners.size || scheduled) return
  scheduled = setTimeout(() => {
    scheduled = null
    for (const res of listeners) res.write('data: update\n\n')
  }, 150)
}
createServer(async (req, res) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  )
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  if (req.url === '/api/updates' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('X-Accel-Buffering', 'no')
    res.write('retry: 3000\ndata: ready\n\n')
    listeners.add(res)
    res.on('close', () => listeners.delete(res))
    return
  }
  if (req.url === '/api/wallet') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify(snapshot()))
  }
  const signed = /^\/api\/signed-xmr\/([1-9A-HJ-NP-Za-km-z]{32,44})\/([a-f0-9]{64})$/.exec(req.url)
  if (signed && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json')
    try {
      const hex = await signedXmr(signed[1], signed[2])
      return res.end(JSON.stringify({ hex }))
    } catch {
      res.writeHead(502)
      return res.end('{}')
    }
  }
  const asset = assets.get(req.url === '/' ? '/index.html' : req.url)
  if (!asset) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader('Content-Type', asset[0])
  res.end(asset[1])
}).listen(port, host, () => {
  console.log('Wallet viewer at http://' + host + ':' + port)
  start(notify)
})
