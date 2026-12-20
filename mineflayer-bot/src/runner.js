// One builder bot: connects, logs in, walks the portals, builds, reconnects.
// The panel runs one BotRunner per account.
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const { exec } = require('child_process')
const mineflayer = require('mineflayer')
const { loadSchematic } = require('./schematic')
const { Hover, sleep } = require('./hover')
const { Builder } = require('./builder')
const { Walker } = require('./walker')
const { proxyOptions, parseProxy } = require('./proxy')

// One copy of each schematic shared by every bot building it (big builds use a lot of memory)
const schemCache = new Map()
function loadShared (file, registry, opts) {
  const st = fs.statSync(file)
  const k = `${file}|${st.mtimeMs}|${opts.rotation}|${opts.mirror}|${opts.replace || ''}`
  if (!schemCache.has(k)) {
    for (const old of [...schemCache.keys()]) if (old.startsWith(file + '|')) schemCache.delete(old) // file changed
    const p = loadSchematic(file, registry, opts)
    p.catch(() => schemCache.delete(k))
    schemCache.set(k, p)
  }
  return schemCache.get(k)
}

const VERIFY_URL = /https:\/\/verify\.(?:6b6t\.org|enderdash\.com)\/[A-Za-z0-9_-]+\/?/

const DEFAULTS = {
  name: '',
  host: '6b6t.org',
  port: 25565,
  version: '1.21.11',
  username: '',
  password: '',
  proxy: '', // socks5://user:pass@host:port, http://host:port or host:port:user:pass; empty = no proxy
  portalWalks: 2,
  portalWalkSeconds: 12,
  schematic: '',
  origin: { x: 0, y: 0, z: 0 },
  rotation: 0,
  replaceBlocks: '', // e.g. light_gray_concrete=obsidian (comma separated)
  mirror: 'none',
  refillMode: 'chest', // chest = shulkers in one supply chest, stash = search every container around stashCenter
  supplyChest: { x: 0, y: 0, z: 0 },
  stashCenter: { x: 0, y: 0, z: 0 },
  stashRadius: 16,
  stashRescanMinutes: 10,
  stashMaxStops: 25,
  stashClickDelayMs: 150,
  xpChest: { x: 0, y: 0, z: 0 },
  xpRefillBelow: 16,
  maxDistance: 1000,
  stripWidth: 8, // bots on the same build each take strips this wide
  startAtChest: true,
  reach: 4.5,
  placeDelayMs: 80,
  airPlace: false,
  strictStates: false,
  travelMode: 'auto', // auto = elytra fly; with no elytra it walks to the supply chest / stash to get one
  hoverSpeed: 0.8,
  flySpeed: 2.0, // elytra fly speed for long trips (blocks/tick, 2.0 = 40 blocks/s)
  flyHeight: 10, // how high above the destination it cruises
  cruiseFrom: 16, // use flySpeed when further than this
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
  viewDistance: 6, // chunks the bot loads around itself (lower = less RAM, handy with many bots)
  openVerifyLinkInBrowser: true
}

function openInBrowser (url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`
  exec(cmd, () => {})
}

class BotRunner extends EventEmitter {
  constructor (id, cfg, root) {
    super()
    this.id = id
    this.root = root
    this.cfg = { ...DEFAULTS, ...cfg }
    this.lines = []
    this.lineNo = 0
    this.bot = null
    this.builder = null
    this.wanted = false // user pressed Start
    this.status = 'stopped'
    this.verifyUrl = null
  }

  log (msg) {
    const t = new Date().toTimeString().slice(0, 8)
    const line = `[${t}] ${msg}`
    this.lineNo++
    this.lines.push({ n: this.lineNo, line })
    if (this.lines.length > 600) this.lines.shift()
    this.emit('log', line)
  }

  /** What the card shows after a restart, until the bot runs again. */
  snapshot () {
    const b = this.builder
    if (b) this.last = { placed: b.placed, total: b.blocks.length, status: this.info().status }
    return this.last || null
  }

  restore (last, lines) {
    this.last = last || null
    if (Array.isArray(lines)) {
      this.lines = lines.slice(-200)
      this.lineNo = this.lines.length ? this.lines[this.lines.length - 1].n : 0
    }
  }

  update (cfg) {
    this.cfg = { ...DEFAULTS, ...this.cfg, ...cfg }
    // A new schematic or origin means a new build plan
    this.builder = null
  }

  info () {
    const b = this.builder
    const pos = this.bot && this.bot.entity ? this.bot.entity.position.floored() : null
    return {
      id: this.id,
      name: this.cfg.name || this.cfg.username,
      username: this.cfg.username,
      running: this.wanted,
      status: this.verifyUrl ? 'verify needed' : (b && this.status === 'online' ? b.phase : this.status),
      progress: b ? b.placed / Math.max(1, b.blocks.length) : this.last ? this.last.placed / Math.max(1, this.last.total) : 0,
      placed: b ? b.placed : this.last ? this.last.placed : 0,
      total: b ? b.blocks.length : this.last ? this.last.total : 0,
      pos: pos ? `${pos.x}, ${pos.y}, ${pos.z}` : '',
      health: this.bot && this.bot.health != null ? Math.round(this.bot.health) : null,
      food: this.bot && this.bot.food != null ? this.bot.food : null,
      verifyUrl: this.verifyUrl,
      lastLine: this.lineNo
    }
  }

  /**
   * Bots running the same schematic at the same origin share the work: each one gets its own
   * strips of the build (and helps the others once its strips are done). Returns {i, n}.
   */
  team () {
    const peers = BotRunner.all ? BotRunner.all() : [this]
    const o = this.cfg.origin
    const same = peers.filter(r => r.wanted && r.cfg.schematic === this.cfg.schematic &&
      r.cfg.origin.x === o.x && r.cfg.origin.y === o.y && r.cfg.origin.z === o.z)
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
    const i = same.indexOf(this)
    return i < 0 ? { i: 0, n: 1 } : { i, n: same.length }
  }

  start () {
    if (this.wanted) return
    const c = this.cfg
    if (!c.username) { this.log('Set a username first.'); return }
    if (!c.schematic) { this.log('Pick a schematic first.'); return }
    if (!c.origin || (c.origin.x === 0 && c.origin.y === 0 && c.origin.z === 0)) { this.log('Set the build origin first.'); return }
    this.wanted = true
    this.connect()
  }

  stop () {
    this.wanted = false
    if (this.builder) this.builder.stop()
    if (this.bot) { try { this.bot.quit() } catch (e) {} }
    this.status = 'stopped'
    this.log('Stopped.')
  }

  say (text) {
    if (this.bot && text) this.bot.chat(text)
  }

  handleVerifyText (text) {
    const m = String(text).match(VERIFY_URL)
    if (!m || this.verifyUrl) return false
    this.verifyUrl = m[0]
    this.log(`6b6t wants this account verified: ${m[0]} - open it, fill it in yourself, and the bot reconnects on its own.`)
    if (this.cfg.openVerifyLinkInBrowser) openInBrowser(m[0])
    return true
  }

  async loginAndPortals () {
    const bot = this.bot
    await sleep(2500)
    if (this.cfg.password) {
      bot.chat(`/login ${this.cfg.password}`)
      this.log('Sent /login')
      await sleep(2500)
    }
    const where = () => {
      const p = bot.entity.position.floored()
      return `${p.x}, ${p.y}, ${p.z} (${bot.game && bot.game.dimension ? bot.game.dimension : '?'})`
    }
    const origin = this.cfg.origin
    const nearBuild = () => bot.entity && Math.hypot(bot.entity.position.x - origin.x, bot.entity.position.z - origin.z) < Math.max(this.cfg.maxDistance, 5000)
    let teleported = false
    let lastDim = bot.game && bot.game.dimension
    const onWorldChange = () => { teleported = true }
    const onMove = () => { if (bot.game && bot.game.dimension !== lastDim) { teleported = true; lastDim = bot.game.dimension } }
    // Show what the server says while logging in (wrong password, queue, instructions...)
    let cooldownUntil = 0
    const onChat = (msg) => {
      if (!msg || !msg.trim()) return
      this.log(`[server] ${msg.trim().slice(0, 200)}`)
      // "There is 1 second join cooldown protection left." -> back out and try again after it
      const m = /(\d+)\s*seconds?\s*(?:of\s*)?(?:join\s*)?cooldown/i.exec(msg) || (/cooldown/i.test(msg) ? [null, '3'] : null)
      if (m) cooldownUntil = Date.now() + (Number(m[1]) + 1.5) * 1000
    }
    const onTitle = (t) => { const x = typeof t === 'string' ? t : JSON.stringify(t); if (x && x !== '""') this.log(`[title] ${x.slice(0, 200)}`) }
    bot.on('respawn', onWorldChange)
    bot.on('game', onMove)
    bot.on('messagestr', onChat)
    bot.on('title', onTitle)
    bot.on('login', onWorldChange) // a server hop logs the bot in again on the next server
    try {
      for (let i = 0; i < this.cfg.portalWalks && !nearBuild(); i++) {
        if (!this.wanted || bot !== this.bot) return
        teleported = false
        const start = bot.entity.position.clone()
        const hopped = () => teleported || (bot.entity && bot.entity.position.distanceTo(start) > 50)
        // Walk straight ahead and keep walking (into the portal) until the server hop happens.
        // If the server says the join cooldown isn't over, step back out, wait it out and walk in again.
        const limit = Math.max(this.cfg.portalWalkSeconds, 45) * 1000
        this.log(`Portal ${i + 1}/${this.cfg.portalWalks}: walking straight from ${where()}...`)
        const t0 = Date.now()
        let tries = 0
        while (!hopped() && Date.now() - t0 < limit && this.wanted && bot === this.bot) {
          if (cooldownUntil > Date.now()) {
            tries++
            bot.clearControlStates()
            const wait = cooldownUntil - Date.now()
            this.log(`Join cooldown, backing out and waiting ${Math.ceil(wait / 1000)}s before walking in again (try ${tries})...`)
            bot.setControlState('back', true)
            await sleep(1200)
            bot.setControlState('back', false)
            while (Date.now() < cooldownUntil && !hopped()) await sleep(250)
            cooldownUntil = 0
            continue
          }
          bot.setControlState('forward', true)
          await sleep(250)
        }
        bot.clearControlStates()
        if (!hopped()) { this.log(`No server hop after ${Math.round(limit / 1000)}s (at ${where()}).`); break }
        await sleep(5000) // let the next server load
        this.log(`Server hop ${i + 1} done, now at ${where()}.`)
      }
    } finally {
      bot.removeListener('respawn', onWorldChange)
      bot.removeListener('game', onMove)
      bot.removeListener('messagestr', onChat)
      bot.removeListener('title', onTitle)
      bot.removeListener('login', onWorldChange)
    }
    if (!nearBuild()) {
      throw new Error(`still not near the build after the portals (bot is at ${where()}). Send me the [server] lines above, they show what the lobby wants.`)
    }
    this.log(`In the world at ${where()}.`)
  }

  async startBuilding () {
    const bot = this.bot
    if (!this.builder) {
      const file = path.isAbsolute(this.cfg.schematic) ? this.cfg.schematic : path.join(this.root, 'schematics', this.cfg.schematic)
      if (!fs.existsSync(file)) throw new Error(`schematic not found: ${file}`)
      this.log(`Loading ${path.basename(file)}...`)
      const schem = await loadShared(file, bot.registry, { rotation: this.cfg.rotation, mirror: this.cfg.mirror, replace: this.cfg.replaceBlocks })
      this.log(`Loaded "${schem.name}": ${schem.blocks.length} blocks, ${schem.maxY + 1} tall.`)
      if (schem.unknown.length) this.log(`Skipping blocks with no item: ${schem.unknown.slice(0, 8).join(', ')}`)
      this.builder = new Builder(schem, this.cfg, (m) => this.log(m))
    } else {
      this.builder.cfg = this.cfg
    }
    const hasElytra = bot.inventory.items().concat(bot.inventory.slots[bot.getEquipmentDestSlot('torso')] || [])
      .some(i => i && i.name === 'elytra')
    let mode = this.cfg.travelMode === 'walk' || this.cfg.travelMode === 'hover' ? this.cfg.travelMode : (hasElytra ? 'hover' : 'walk')
    // Auto with no elytra: walk to the chest / stash, grab one, then fly
    if (this.cfg.travelMode !== 'walk' && !hasElytra) {
      const walker = bot._skyWalker || (bot._skyWalker = new Walker(bot, this.cfg, (m) => this.log(m)))
      walker.cfg = this.cfg
      this.builder.attach(bot, walker, true)
      this.log('No elytra: walking to get one...')
      try {
        if (await this.builder.grabElytra()) mode = 'hover'
        else this.log(this.cfg.travelMode === 'hover' ? 'Found no elytra; it will wait for one.' : 'Found no elytra, so it will walk.')
      } catch (e) { this.log(`Getting an elytra: ${e.message}`) }
      walker.hold()
    }
    let hover
    if (mode === 'walk') {
      hover = bot._skyWalker || (bot._skyWalker = new Walker(bot, this.cfg, (m) => this.log(m)))
      this.log('Travel: walking.')
    } else {
      hover = bot._skyHover || (bot._skyHover = new Hover(bot, this.cfg, (m) => this.log(m)))
      this.log(`Travel: elytra fly (${Math.round(this.cfg.flySpeed * 20)} blocks/s on long trips, hovers to build).`)
    }
    hover.cfg = this.cfg
    this.builder.attach(bot, hover, mode === 'walk')
    this.builder.team = () => this.team()
    try {
      await this.builder.run()
      if (this.builder.phase.startsWith('finished')) {
        this.log('Done.')
        this.wanted = false
        this.status = 'finished'
        try { bot.quit() } catch (e) {}
      }
    } catch (e) {
      this.log(`Stopped building: ${e.message}`)
      try { await hover.land() } catch (e2) {}
    }
  }

  connect () {
    if (!this.wanted) return
    this.verifyUrl = null
    this.status = 'connecting'
    let viaProxy = {}
    try {
      viaProxy = proxyOptions(this.cfg.proxy, this.cfg.host, this.cfg.port)
    } catch (e) {
      this.log(`Proxy: ${e.message}`)
      this.wanted = false
      this.status = 'bad proxy'
      return
    }
    const p = this.cfg.proxy ? parseProxy(this.cfg.proxy) : null
    this.log(`Connecting to ${this.cfg.host} as ${this.cfg.username}${p ? ` through proxy ${p.host}:${p.port}` : ''}...`)
    const bot = mineflayer.createBot({
      ...viaProxy,
      host: this.cfg.host,
      port: this.cfg.port,
      username: this.cfg.username,
      auth: 'offline', // cracked account: logs in with /login
      version: this.cfg.version,
      checkTimeoutInterval: 60000,
      viewDistance: Math.max(2, Math.min(12, this.cfg.viewDistance)) // fewer chunks = less memory per bot
    })
    this.bot = bot

    bot.once('spawn', async () => {
      this.status = 'logging in'
      this.log('Spawned.')
      try {
        await this.loginAndPortals()
        if (!this.wanted || bot !== this.bot) return
        this.status = 'online'
        await this.startBuilding()
      } catch (e) {
        this.log(`Error: ${e.message}`)
      }
    })
    bot.on('messagestr', (msg) => {
      if (this.handleVerifyText(msg)) return
      if (/whisper|tells you|-> me/i.test(msg)) this.log(`[chat] ${msg}`)
    })
    bot.on('kicked', (reason) => {
      const text = typeof reason === 'string' ? reason : JSON.stringify(reason)
      if (!this.handleVerifyText(text)) this.log(`Kicked: ${text.slice(0, 300)}`)
    })
    bot.on('error', (err) => this.log(`Connection error: ${err.message}`))
    bot.on('death', () => this.log('Died!'))
    bot.on('end', () => {
      if (bot !== this.bot) return
      if (this.builder) this.builder.stop()
      if (!this.wanted) { if (this.status !== 'finished') this.status = 'stopped'; return }
      // A random extra wait so lots of bots don't all rejoin in the same second
      const wait = this.verifyUrl ? 60 : this.cfg.reconnectSeconds + Math.floor(Math.random() * 20)
      this.status = this.verifyUrl ? 'verify needed' : 'reconnecting'
      this.log(`Disconnected. Reconnecting in ${wait}s...`)
      setTimeout(() => { if (this.wanted && bot === this.bot) this.connect() }, wait * 1000)
    })
  }
}

module.exports = { BotRunner, DEFAULTS }
