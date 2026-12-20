// Sky Builder Panel: manage all your builder bots from one page in your browser.
const fs = require('fs')
const path = require('path')
const http = require('http')
const https = require('https')
const os = require('os')
const { exec } = require('child_process')

// Next to the .exe when packaged, otherwise the project folder
const ROOT = process.pkg ? path.dirname(process.execPath) : path.join(__dirname, '..')

// Build check used by the exe build: load everything, then exit
if (process.argv.includes('--selftest')) {
  const registry = require('prismarine-registry')('1.21.11')
  if (!registry.itemsByName.stone) throw new Error('minecraft-data missing')
  require('./schematic')
  require('./runner')
  require('./walker')
  require('./stash')
  require('./proxy')
  require('socks')
  require('./auth')
  require('selfsigned')
  require('./ui')
  console.log('selftest ok')
  process.exit(0)
}

const { BotRunner, DEFAULTS } = require('./runner')
const { PAGE } = require('./ui')
const { testProxy, parseProxy } = require('./proxy')

const PORT = Number(process.env.SKY_PANEL_PORT || 4040)
// Bots, logins and schematics always live in one fixed folder (%APPDATA%\\SkyBuilderPanel),
// so a new version of the panel, unzipped anywhere, picks them up without filling anything in again
const DATA_DIR = process.env.SKY_PANEL_DATA ||
  (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'SkyBuilderPanel') : path.join(os.homedir(), '.skybuilderpanel'))
fs.mkdirSync(DATA_DIR, { recursive: true })
const DATA = path.join(DATA_DIR, 'panel.json')
const SCHEM_DIR = path.join(DATA_DIR, 'schematics')
fs.mkdirSync(SCHEM_DIR, { recursive: true })

// VPS mode: reachable from other devices over HTTPS with a password (run with --vps)
const VPS = process.argv.includes('--vps') || process.env.SKY_PANEL_VPS === '1'
const { Auth, LOGIN_PAGE } = require('./auth')
const auth = new Auth(DATA_DIR)
if (process.argv.includes('--reset-password')) {
  const pw = auth.newPassword()
  console.log(`New panel password: ${pw}`)
  console.log('(everyone who was logged in has to log in again)')
  process.exit(0)
}

// First run with the fixed folder: bring over the newest panel.json from an older panel
// (next to this exe, or in a folder in Downloads / Desktop / Documents), with its schematics
function importOldPanel () {
  if (fs.existsSync(DATA) || fs.existsSync(DATA + '.bak')) return
  const dirs = new Set([ROOT, path.dirname(ROOT)])
  for (const top of ['Downloads', 'Desktop', 'Documents', path.join('OneDrive', 'Desktop'), path.join('OneDrive', 'Documents')]) {
    const base = path.join(os.homedir(), top)
    dirs.add(base)
    try {
      for (const d of fs.readdirSync(base, { withFileTypes: true })) {
        if (!d.isDirectory()) continue
        const sub = path.join(base, d.name)
        dirs.add(sub)
        try { for (const d2 of fs.readdirSync(sub, { withFileTypes: true })) if (d2.isDirectory()) dirs.add(path.join(sub, d2.name)) } catch (e) {}
      }
    } catch (e) {}
  }
  let best = null
  for (const d of dirs) {
    for (const name of ['panel.json', 'panel.json.bak']) {
      const f = path.join(d, name)
      try {
        const st = fs.statSync(f)
        const j = JSON.parse(fs.readFileSync(f, 'utf8'))
        if (!Array.isArray(j.bots) || !j.bots.length) continue
        if (!best || st.mtimeMs > best.time) best = { file: f, dir: d, time: st.mtimeMs }
      } catch (e) {}
    }
  }
  if (!best) return
  fs.copyFileSync(best.file, DATA)
  try {
    const from = path.join(best.dir, 'schematics')
    for (const f of fs.readdirSync(from)) {
      const to = path.join(SCHEM_DIR, f)
      if (!fs.existsSync(to)) fs.copyFileSync(path.join(from, f), to)
    }
  } catch (e) {}
  console.log(`Brought your bots over from ${best.file}`)
}
try { importOldPanel() } catch (e) {}

function log (msg) { console.log(`[${new Date().toTimeString().slice(0, 8)}] ${msg}`) }

// ---------------------------------------------------------------- saved bots
let saved = { bots: [] }
try { saved = JSON.parse(fs.readFileSync(DATA, 'utf8')) } catch (e) {
  // Fall back to the backup if panel.json got damaged
  try { saved = JSON.parse(fs.readFileSync(DATA + '.bak', 'utf8')) } catch (e2) {}
}
if (!Array.isArray(saved.bots)) saved.bots = []
// Pick up the old single-bot config.json once, if there is one
if (!saved.bots.length && fs.existsSync(path.join(ROOT, 'config.json'))) {
  try {
    const old = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))
    if (old.username) {
      old.schematic = path.basename(old.schematic || '')
      saved.bots.push({ id: 'b1', ...old })
    }
  } catch (e) {}
}

const runners = new Map()
BotRunner.all = () => [...runners.values()]
const START_GAP_MS = 10000 // between bots when starting many, so 6b6t doesn't throttle the joins
for (const b of saved.bots) {
  const { _last, _log, _running, ...cfg } = b
  const r = new BotRunner(b.id, cfg, DATA_DIR)
  r.restore(_last, _log)
  runners.set(b.id, r)
  // On a VPS, bots that were running before a restart / reboot start again by themselves
  if (VPS && _running) setTimeout(() => r.start(), 3000 + runners.size * START_GAP_MS)
}

// Saves every bot card: its settings, last progress and the end of its log.
// Written to a temp file first, then swapped in, with a backup of the previous save.
function save () {
  saved.bots = [...runners.values()].map(r => ({ id: r.id, ...r.cfg, _last: r.snapshot(), _log: r.lines.slice(-200), _running: !!r.wanted }))
  const tmp = DATA + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 2))
  if (fs.existsSync(DATA)) { try { fs.copyFileSync(DATA, DATA + '.bak') } catch (e) {} }
  fs.renameSync(tmp, DATA)
}
setInterval(() => { try { save() } catch (e) { log(`Couldn't save panel.json: ${e.message}`) } }, 30000)
// Closing the window (or Ctrl+C) saves first
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => { try { save() } catch (e) {} process.exit(0) }) } catch (e) {}
}

function newId () {
  let n = 1
  while (runners.has(`b${n}`)) n++
  return `b${n}`
}

// ---------------------------------------------------------------- http
function send (res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(type === 'application/json' ? JSON.stringify(body) : body)
}

function readBody (req, limit = 200 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy() } else chunks.push(c) })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const NUM = new Set(['port', 'portalWalks', 'portalWalkSeconds', 'rotation', 'xpRefillBelow', 'maxDistance', 'reach', 'placeDelayMs',
  'hoverSpeed', 'hoverVerticalSpeed', 'keepFreeSlots', 'xpReserve', 'foodReserve', 'spareElytras', 'eatBelow', 'mendBelow', 'mendTo',
  'stuckSeconds', 'skipStuckMinutes', 'reconnectSeconds', 'viewDistance', 'stripWidth', 'flySpeed', 'flyHeight', 'cruiseFrom', 'stashRadius', 'stashRescanMinutes', 'stashMaxStops', 'stashClickDelayMs'])
const BOOL = new Set(['startAtChest', 'airPlace', 'strictStates', 'takeEverything', 'openVerifyLinkInBrowser'])
const POS = new Set(['origin', 'supplyChest', 'xpChest', 'stashCenter'])

function cleanConfig (body) {
  const out = {}
  for (const k of Object.keys(DEFAULTS)) {
    if (!(k in body)) continue
    const v = body[k]
    if (NUM.has(k)) { const n = Number(v); if (Number.isFinite(n)) out[k] = n } else if (BOOL.has(k)) out[k] = !!v
    else if (POS.has(k)) {
      const p = { x: Math.round(Number(v.x) || 0), y: Math.round(Number(v.y) || 0), z: Math.round(Number(v.z) || 0) }
      out[k] = p
    } else out[k] = String(v)
  }
  if (out.schematic) out.schematic = path.basename(out.schematic)
  if (out.replaceBlocks) { out.replaceBlocks = out.replaceBlocks.trim(); require('./schematic').parseReplace(out.replaceBlocks, require('prismarine-registry')('1.21.11')) }
  if (out.proxy) { out.proxy = out.proxy.trim(); parseProxy(out.proxy) } // throws if it can't be read
  if (out.username && !/^[A-Za-z0-9_]{3,16}$/.test(out.username)) throw new Error('username must be 3-16 letters, digits or _')
  return out
}

async function handler (req, res) {
  try {
    const url = new URL(req.url, 'http://localhost')
    const parts = url.pathname.split('/').filter(Boolean)

    if (!VPS) {
      // Only this PC, by name (stops other websites from reaching the panel through DNS tricks)
      const host = String(req.headers.host || '')
      if (host !== `localhost:${PORT}` && host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: 'forbidden' })
    }
    // Changes need the panel's own header, which other websites can't send (blocks drive-by requests)
    if (req.method !== 'GET' && req.headers['x-sky-panel'] !== '1') return send(res, 403, { error: 'forbidden' })

    if (VPS) {
      const ip = req.socket.remoteAddress
      if (req.method === 'POST' && url.pathname === '/login') {
        if (auth.limited(ip)) return send(res, 429, { error: 'Too many wrong passwords. Wait 10 minutes.' })
        const { password } = JSON.parse((await readBody(req, 4096)).toString() || '{}')
        if (!auth.check(password || '')) { auth.failed(ip); log(`Wrong panel password from ${ip}`); return send(res, 401, { error: 'Wrong password' }) }
        log(`Logged in from ${ip}`)
        res.setHeader('Set-Cookie', auth.cookie(auth.newSession()))
        return send(res, 200, { ok: true })
      }
      if (req.method === 'POST' && url.pathname === '/logout') {
        const t = auth.tokenFrom(req); if (t) auth.endSession(t)
        res.setHeader('Set-Cookie', 'skyp=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0')
        return send(res, 200, { ok: true })
      }
      if (!auth.loggedIn(req)) {
        if (req.method === 'GET' && url.pathname === '/') return send(res, 200, LOGIN_PAGE, 'text/html; charset=utf-8')
        return send(res, 401, { error: 'log in first' })
      }
    }
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8')

    if (parts[0] !== 'api') return send(res, 404, { error: 'not found' })

    if (req.method === 'GET' && parts[1] === 'state') {
      const schematics = fs.readdirSync(SCHEM_DIR).filter(f => /\.(schem|schm|litematic|nbt)$/i.test(f))
      return send(res, 200, {
        bots: [...runners.values()].map(r => ({ ...r.info(), cfg: { ...r.cfg, password: r.cfg.password ? '••••••' : '' } })),
        schematics,
        defaults: DEFAULTS,
        vps: VPS
      })
    }

    // Copy bots (with logins) and schematics to another panel, e.g. from your PC to the VPS
    if (req.method === 'GET' && parts[1] === 'export') {
      const schems = {}
      for (const f of fs.readdirSync(SCHEM_DIR)) {
        if (/\.(schem|schm|litematic|nbt)$/i.test(f)) schems[f] = fs.readFileSync(path.join(SCHEM_DIR, f)).toString('base64')
      }
      const bots = [...runners.values()].map(r => ({ ...r.cfg }))
      res.setHeader('Content-Disposition', 'attachment; filename="sky-builder-bots.json"')
      return send(res, 200, { skyBuilderExport: 1, bots, schematics: schems })
    }
    if (req.method === 'POST' && parts[1] === 'import') {
      const j = JSON.parse((await readBody(req)).toString() || '{}')
      if (!j.skyBuilderExport || !Array.isArray(j.bots)) return send(res, 400, { error: 'that is not a Sky Builder export file' })
      let nS = 0
      for (const [name, b64] of Object.entries(j.schematics || {})) {
        const f = path.basename(name)
        if (!/\.(schem|schm|litematic|nbt)$/i.test(f)) continue
        fs.writeFileSync(path.join(SCHEM_DIR, f), Buffer.from(String(b64), 'base64')); nS++
      }
      let nB = 0
      for (const b of j.bots) {
        const cfg = cleanConfig(b)
        if (cfg.username && [...runners.values()].some(r => r.cfg.username === cfg.username)) continue // already here
        const nid = newId()
        runners.set(nid, new BotRunner(nid, cfg, DATA_DIR)); nB++
      }
      save()
      log(`Imported ${nB} bots and ${nS} schematics`)
      return send(res, 200, { ok: true, bots: nB, schematics: nS })
    }

    if (req.method === 'POST' && parts[1] === 'schematics') {
      const name = path.basename(url.searchParams.get('name') || '')
      if (!/\.(schem|schm|litematic|nbt)$/i.test(name)) return send(res, 400, { error: 'pick a .schem, .schm, .litematic or .nbt file' })
      fs.writeFileSync(path.join(SCHEM_DIR, name), await readBody(req))
      log(`Saved schematic ${name}`)
      return send(res, 200, { ok: true })
    }

    // Start / stop every bot, a few seconds apart
    if (req.method === 'POST' && parts[1] === 'startall') {
      let k = 0
      for (const r of runners.values()) {
        if (r.wanted) continue
        const delay = k++ * START_GAP_MS
        setTimeout(() => { r.start(); try { save() } catch (e) {} }, delay)
      }
      log(`Starting ${k} bots, ${START_GAP_MS / 1000}s apart`)
      return send(res, 200, { ok: true, starting: k, seconds: Math.max(0, k - 1) * START_GAP_MS / 1000 })
    }
    if (req.method === 'POST' && parts[1] === 'stopall') {
      for (const r of runners.values()) if (r.wanted) r.stop()
      save()
      return send(res, 200, { ok: true })
    }

    if (parts[1] === 'bots') {
      const id = parts[2]
      const r = id ? runners.get(id) : null
      if (req.method === 'POST' && !id) {
        const cfg = cleanConfig(JSON.parse((await readBody(req)).toString() || '{}'))
        const nid = newId()
        runners.set(nid, new BotRunner(nid, cfg, DATA_DIR))
        save()
        return send(res, 200, { id: nid })
      }
      if (!r) return send(res, 404, { error: 'no such bot' })
      const action = parts[3]
      if (req.method === 'PUT' && !action) {
        const body = JSON.parse((await readBody(req)).toString() || '{}')
        if (body.password === '••••••') delete body.password // unchanged
        r.update(cleanConfig(body))
        save()
        return send(res, 200, { ok: true })
      }
      if (req.method === 'DELETE' && !action) {
        r.stop()
        runners.delete(id)
        save()
        return send(res, 200, { ok: true })
      }
      if (req.method === 'POST' && action === 'start') { r.start(); save(); return send(res, 200, { ok: true }) }
      if (req.method === 'POST' && action === 'stop') { r.stop(); save(); return send(res, 200, { ok: true }) }
      if (req.method === 'POST' && action === 'testproxy') {
        try { return send(res, 200, { ok: true, msg: await testProxy(r.cfg.proxy, r.cfg.host, r.cfg.port) }) } catch (e) {
          return send(res, 200, { ok: false, msg: `doesn't work: ${e.message}` })
        }
      }
      if (req.method === 'POST' && action === 'say') {
        const { text } = JSON.parse((await readBody(req)).toString() || '{}')
        r.say(String(text || '').slice(0, 250))
        return send(res, 200, { ok: true })
      }
      if (req.method === 'GET' && action === 'logs') {
        const since = Number(url.searchParams.get('since') || 0)
        return send(res, 200, { lines: r.lines.filter(l => l.n > since) })
      }
    }
    send(res, 404, { error: 'not found' })
  } catch (e) {
    send(res, 400, { error: e.message })
  }
}

process.on('unhandledRejection', (e) => log(`Unhandled: ${e && e.message ? e.message : e}`))
process.on('uncaughtException', (e) => log(`Error: ${e && e.message ? e.message : e}`))

function startLocal () {
  const server = http.createServer(handler)
  // Only reachable from this PC
  server.listen(PORT, '127.0.0.1', () => {
    const url = `http://localhost:${PORT}`
    log(`Sky Builder Panel is running: ${url}  (keep this window open)`)
    log(`Your bots and schematics are saved in ${DATA_DIR}`)
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
    exec(cmd, () => {})
  })
}

function startVps () {
  if (!auth.hasPassword()) {
    const pw = auth.newPassword()
    log('================================================')
    log(`Panel password: ${pw}`)
    log('Change it any time with: sky-builder-panel --reset-password')
    log('================================================')
  }
  const c = auth.cert()
  const server = https.createServer({ key: c.private, cert: c.cert }, handler)
  server.listen(PORT, () => {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address)
    log(`Sky Builder Panel (VPS mode) is running on port ${PORT}`)
    log(`Open https://${ips[0] || 'YOUR-VPS-IP'}:${PORT} on your PC or phone and log in.`)
    log('Your browser will warn about the certificate the first time (it is self-made): choose Advanced -> Continue.')
    log(`Certificate fingerprint: ${c.fingerprint}`)
    log(`Bots and schematics are saved in ${DATA_DIR}`)
  })
}

if (VPS) startVps(); else startLocal()
