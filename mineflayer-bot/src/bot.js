// Sky Builder (Mineflayer): builds a schematic on 6b6t, hovering with an elytra and
// refilling from shulker boxes kept in a supply chest.
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { exec } = require('child_process')
const mineflayer = require('mineflayer')
const { Vec3 } = require('vec3')
const { loadSchematic } = require('./schematic')
const { Hover, sleep } = require('./hover')
const { Builder } = require('./builder')

// Next to the .exe when packaged, otherwise the project folder
const ROOT = process.pkg ? path.dirname(process.execPath) : path.join(__dirname, '..')

// Build check used by the exe build: load everything, then exit
if (process.argv.includes('--selftest')) {
  const registry = require('prismarine-registry')('1.21.11')
  if (!registry.itemsByName.stone) throw new Error('minecraft-data missing')
  require('./schematic')
  console.log('selftest ok')
  process.exit(0)
}
const CONFIG_PATH = path.join(ROOT, 'config.json')
const VERIFY_URL = /https:\/\/verify\.(?:6b6t\.org|enderdash\.com)\/[A-Za-z0-9_-]+\/?/

const DEFAULTS = {
  host: '6b6t.org',
  port: 25565,
  version: '1.21.11',
  username: '',
  password: '',
  portalWalks: 2,
  portalWalkSeconds: 12,
  schematic: 'schematics/build.schem',
  origin: { x: 0, y: 0, z: 0 },
  rotation: 0,
  mirror: 'none',
  supplyChest: { x: 0, y: 0, z: 0 },
  xpChest: { x: 0, y: 0, z: 0 },
  xpRefillBelow: 16,
  maxDistance: 1000,
  startAtChest: true,
  reach: 4.5,
  placeDelayMs: 80,
  airPlace: false,
  strictStates: false,
  hoverSpeed: 0.8,
  hoverVerticalSpeed: 0.5,
  keepFreeSlots: 2,
  takeEverything: true,
  xpReserve: 64,
  foodReserve: 16,
  spareElytras: 1,
  eatBelow: 14,
  mendBelow: 120,
  mendTo: 400,
  stuckSeconds: 15,
  skipStuckMinutes: 5,
  reconnectSeconds: 20,
  openVerifyLinkInBrowser: true
}

function log (msg) {
  const t = new Date().toTimeString().slice(0, 8)
  console.log(`[${t}] ${msg}`)
}

function loadConfig () {
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULTS, null, 2))
    log('Made config.json - fill it in (username, password, schematic, origin, supplyChest) and start again.')
    process.exit(1)
  }
  const cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }
  if (!cfg.username) { log('Set "username" in config.json'); process.exit(1) }
  const o = cfg.origin
  if (!o || (o.x === 0 && o.y === 0 && o.z === 0)) {
    log('Set "origin" in config.json (the Litematica placement origin of your build).')
    process.exit(1)
  }
  return cfg
}

const cfg = loadConfig()
let builder = null
let bot = null
let stopping = false
let paused = false
let verifyPending = false

function openInBrowser (url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
  exec(cmd, () => {})
}

function handleVerifyText (text) {
  const m = String(text).match(VERIFY_URL)
  if (!m || verifyPending) return false
  verifyPending = true
  log('==============================================================')
  log(`6b6t wants this account verified: ${m[0]}`)
  log('Open the link, finish the form and captcha yourself, then the bot')
  log('reconnects on its own (or type "reconnect" here).')
  log('==============================================================')
  if (cfg.openVerifyLinkInBrowser) openInBrowser(m[0])
  return true
}

async function loginAndPortals () {
  await sleep(2500)
  if (cfg.password) {
    bot.chat(`/login ${cfg.password}`)
    log('Sent /login')
    await sleep(2500)
  }
  // Walk forward into the spawn portals
  for (let i = 0; i < cfg.portalWalks; i++) {
    const start = bot.entity.position.clone()
    log(`Walking into portal ${i + 1}/${cfg.portalWalks}...`)
    bot.setControlState('forward', true)
    const t0 = Date.now()
    let moved = false
    while (Date.now() - t0 < cfg.portalWalkSeconds * 1000) {
      await sleep(250)
      if (!bot.entity || bot.entity.position.distanceTo(start) > 50) { moved = true; break }
    }
    bot.setControlState('forward', false)
    await sleep(4000)
    if (!moved) log('(no teleport noticed, carrying on)')
  }
}

async function startBuilding () {
  if (!builder) {
    const file = path.isAbsolute(cfg.schematic) ? cfg.schematic : path.join(ROOT, cfg.schematic)
    if (!fs.existsSync(file)) throw new Error(`schematic not found: ${file}`)
    log(`Loading ${path.basename(file)}...`)
    const schem = await loadSchematic(file, bot.registry, { rotation: cfg.rotation, mirror: cfg.mirror })
    log(`Loaded "${schem.name}": ${schem.blocks.length} blocks, ${schem.maxY + 1} tall.`)
    if (schem.unknown.length) log(`Skipping blocks with no item: ${schem.unknown.slice(0, 8).join(', ')}`)
    builder = new Builder(schem, cfg, log)
  }
  const hover = bot._skyHover || (bot._skyHover = new Hover(bot, cfg, log))
  builder.attach(bot, hover)
  try {
    await builder.run()
    if (!builder.running) log('Done. You can close this window.')
  } catch (e) {
    log(`Stopped: ${e.message}`)
    try { await hover.land() } catch (e2) {}
  }
}

function connect () {
  if (stopping) return
  verifyPending = false
  log(`Connecting to ${cfg.host} as ${cfg.username}...`)
  bot = mineflayer.createBot({
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    auth: 'offline', // cracked account: logs in with /login
    version: cfg.version,
    checkTimeoutInterval: 60000
  })

  bot.once('spawn', async () => {
    log('Spawned.')
    try {
      await loginAndPortals()
      if (paused) { log('Paused - type "start" to build.'); return }
      await startBuilding()
    } catch (e) {
      log(`Error: ${e.message}`)
    }
  })

  bot.on('messagestr', (msg) => {
    if (handleVerifyText(msg)) return
    if (/whisper|tells you|-> me/i.test(msg)) log(`[chat] ${msg}`)
  })

  bot.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
    if (!handleVerifyText(text)) log(`Kicked: ${text.slice(0, 300)}`)
  })
  bot.on('error', (err) => log(`Connection error: ${err.message}`))
  bot.on('death', () => log('Died! (check the build area for danger)'))
  bot.on('end', () => {
    if (builder) builder.stop()
    if (stopping) return
    const wait = verifyPending ? 60 : cfg.reconnectSeconds
    log(`Disconnected. Reconnecting in ${wait}s...`)
    setTimeout(connect, wait * 1000)
  })
}

// Console commands
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', async (line) => {
  const [cmd, ...rest] = line.trim().split(' ')
  switch (cmd) {
    case 'status':
      log(builder ? builder.status() : 'not building yet')
      break
    case 'stop':
    case 'pause':
      paused = true
      if (builder) builder.stop()
      log('Paused. Type "start" to carry on.')
      break
    case 'start':
      paused = false
      if (bot && bot.entity && (!builder || !builder.running)) startBuilding()
      break
    case 'reconnect':
      if (bot) bot.quit()
      else connect()
      break
    case 'say':
      if (bot) bot.chat(rest.join(' '))
      break
    case 'quit':
    case 'exit':
      stopping = true
      if (builder) builder.stop()
      if (bot) bot.quit()
      setTimeout(() => process.exit(0), 1500)
      break
    default:
      if (cmd) log('Commands: status, pause, start, reconnect, say <text>, quit')
  }
})

process.on('unhandledRejection', (e) => log(`Unhandled: ${e && e.message ? e.message : e}`))
connect()
