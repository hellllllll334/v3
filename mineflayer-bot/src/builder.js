// The building logic: bottom-up, uses everything it carries, refills from shulkers in a chest.
const { Vec3 } = require('vec3')
const { sleep } = require('./hover')
const { Stash } = require('./stash')

const CLICKABLE = /chest|barrel|shulker_box|crafting_table|furnace|smoker|anvil|loom|cartography|grindstone|stonecutter|smithing|enchanting|brewing|hopper|dispenser|dropper|door|trapdoor|fence_gate|button|lever|bed$|note_block|repeater|comparator|daylight|bell|lectern|beacon|jukebox|sign|cake|crafter|decorated_pot|chiseled_bookshelf|composter|respawn_anchor/
const FACE_SAME_AS_PLAYER = /stairs|door|fence_gate|_bed$/
const DIRS = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)]

const DIRV = { north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), west: new Vec3(-1, 0, 0), east: new Vec3(1, 0, 0), up: new Vec3(0, 1, 0), down: new Vec3(0, -1, 0) }
const CW = { north: 'east', east: 'south', south: 'west', west: 'north' }
const CCW = { north: 'west', west: 'south', south: 'east', east: 'north' }
const IS_CHEST = /^(chest|trapped_chest)$/
// Hung on the block behind them (their 'facing' points away from that block)
const WALL_HUNG = /^(ladder|wall_torch|soul_wall_torch|redstone_wall_torch|tripwire_hook|[a-z_]+_wall_sign|[a-z_]+_wall_banner|[a-z_]+_wall_hanging_sign)$/
// 'facing' = the side the clicked block is on (hoppers point into what they're placed against)
const FACES_CLICKED = /^hopper$/
// Look up / down to get facing down / up
const LOOK_VERTICAL = /^(barrel|dispenser|dropper|piston|sticky_piston)$/

// Notchian yaw (degrees) you need to look toward a horizontal direction
const LOOK_YAW = { south: 0, west: 90, north: 180, east: -90 }
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' }

class StuckError extends Error {}
/** Resolve p, or throw StuckError if it takes longer than ms (the bot is standing still / frozen). */
function withTimeout (p, ms) {
  let timer
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new StuckError('stuck')), ms) })
  ])
}

class Builder {
  constructor (schem, cfg, log) {
    this.cfg = cfg
    this.log = log
    this.schem = schem
    this.base = new Vec3(cfg.origin.x, cfg.origin.y, cfg.origin.z)
    this.blocks = schem.blocks
    this.done = new Uint8Array(this.blocks.length)
    this.skipUntil = new Float64Array(this.blocks.length)
    // Block lookup by world position: a flat grid over the build's bounding box (small even for huge builds)
    let minX = Infinity; let minY = Infinity; let minZ = Infinity; let maxX = -Infinity; let maxY = -Infinity; let maxZ = -Infinity
    for (const b of this.blocks) {
      if (b.x < minX) minX = b.x; if (b.y < minY) minY = b.y; if (b.z < minZ) minZ = b.z
      if (b.x > maxX) maxX = b.x; if (b.y > maxY) maxY = b.y; if (b.z > maxZ) maxZ = b.z
    }
    if (!this.blocks.length) { minX = minY = minZ = 0; maxX = maxY = maxZ = 0 }
    this.gMin = new Vec3(this.base.x + minX, this.base.y + minY, this.base.z + minZ)
    this.gSize = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1]
    this.grid = new Int32Array(this.gSize[0] * this.gSize[1] * this.gSize[2]).fill(-1)
    this.buildItems = new Set()
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      this.grid[this.cell(this.base.x + b.x, this.base.y + b.y, this.base.z + b.z)] = i
      this.buildItems.add(b.item)
    }
    // Compatible with the old Map-style lookups
    this.index = {
      get: (k) => { const [x, y, z] = k.split(',').map(Number); return this.at(x, y, z) },
      has: (k) => { const [x, y, z] = k.split(',').map(Number); return this.at(x, y, z) !== undefined }
    }
    this.placed = 0
    this.phase = 'starting'
    this.firstUndone = 0
    this.running = false
    this.chestTried = new Set()
    this.idlePasses = 0
    this.stash = new Stash(this)
  }

  cell (x, y, z) {
    const dx = x - this.gMin.x; const dy = y - this.gMin.y; const dz = z - this.gMin.z
    return (dy * this.gSize[2] + dz) * this.gSize[0] + dx
  }

  /** Index of the schematic block at a world position, or undefined. */
  at (x, y, z) {
    const dx = x - this.gMin.x; const dy = y - this.gMin.y; const dz = z - this.gMin.z
    if (dx < 0 || dy < 0 || dz < 0 || dx >= this.gSize[0] || dy >= this.gSize[1] || dz >= this.gSize[2]) return undefined
    const i = this.grid[this.cell(x, y, z)]
    return i < 0 ? undefined : i
  }

  attach (bot, hover, walking = false) {
    this.bot = bot
    this.hover = hover // Hover or Walker
    this.walking = walking
  }

  worldPos (i) {
    const b = this.blocks[i]
    return new Vec3(this.base.x + b.x, this.base.y + b.y, this.base.z + b.z)
  }

  /** Where a chest's other half goes (null for a single chest). */
  chestPartner (pos, b) {
    if (!IS_CHEST.test(b.name) || !b.props.facing || !b.props.type || b.props.type === 'single') return null
    const dir = b.props.type === 'left' ? CW[b.props.facing] : CCW[b.props.facing]
    return dir ? pos.plus(DIRV[dir]) : null
  }

  matches (block, b, pos = null) {
    if (!block || block.name !== b.name) return false
    if (IS_CHEST.test(b.name) && b.props.facing) {
      const p = block.getProperties()
      if (p.facing !== b.props.facing) return false
      if (p.type === b.props.type) return true
      // Half of a double chest whose other half isn't there yet: fine for now, the partner joins it
      if (p.type === 'single' && pos) {
        const pp = this.chestPartner(pos, b)
        const other = pp && this.bot.blockAt(pp)
        return !!other && !IS_CHEST.test(other.name)
      }
      return false
    }
    if ((FACES_CLICKED.test(b.name) || WALL_HUNG.test(b.name)) && b.props.facing) {
      if (String(block.getProperties().facing) !== b.props.facing) return false
    }
    if (this.cfg.strictStates) {
      const p = block.getProperties()
      for (const k of Object.keys(b.props)) if (String(p[k]) !== b.props[k]) return false
      return true
    }
    if (b.name.endsWith('_slab') && b.props.type) return String(block.getProperties().type) === b.props.type
    return true
  }

  markDone (i) {
    if (!this.done[i]) { this.done[i] = 1; this.placed++ }
  }

  status () {
    const pct = (100 * this.placed / Math.max(1, this.blocks.length)).toFixed(1)
    return `${this.placed}/${this.blocks.length} blocks (${pct}%)`
  }

  // ------------------------------------------------------------ scan
  async scan () {
    const bot = this.bot
    let n = 0
    for (let i = 0; i < this.blocks.length; i++) {
      if (this.done[i]) continue
      const pos = this.worldPos(i)
      const block = bot.blockAt(pos)
      if (block && this.matches(block, this.blocks[i], pos)) this.markDone(i)
      if (++n % 20000 === 0) await sleep(1) // stay responsive on huge builds
    }
    this.log(`Scan: ${this.status()} already built.`)
  }

  // ------------------------------------------------------------ inventory helpers
  count (name) {
    let c = 0
    for (const it of this.bot.inventory.items()) if (it.name === name) c += it.count
    return c
  }

  freeSlots () { return this.bot.inventory.emptySlotCount() }

  /**
   * Which neighbours this block may be placed against (the bot sneaks, so chests, hoppers etc.
   * can be clicked without opening them). Some blocks only come out right against one side.
   */
  allowedDirs (pos, b) {
    const f = b.props.facing
    if (FACES_CLICKED.test(b.name) && DIRV[f]) return [DIRV[f]]
    if (WALL_HUNG.test(b.name) && DIRV[f]) return [DIRV[f].scaled(-1)]
    if (/lantern$/.test(b.name) && b.props.hanging) return [b.props.hanging === 'true' ? DIRV.up : DIRV.down]
    if (IS_CHEST.test(b.name)) {
      const pp = this.chestPartner(pos, b)
      const other = pp && this.bot.blockAt(pp)
      if (other && other.name === b.name && String(other.getProperties().type) === 'single' && String(other.getProperties().facing) === f) {
        return [pp.minus(pos)] // click the other half: they join as a double chest
      }
      // Don't click the side of some other single chest, it would join that one
      return DIRS.filter(d => {
        if (d.y !== 0) return true
        const n = this.bot.blockAt(pos.plus(d))
        return !(n && IS_CHEST.test(n.name) && String(n.getProperties().type) === 'single')
      })
    }
    return DIRS
  }

  canClick (block) {
    return !!block && block.boundingBox === 'block'
  }

  hasSupport (pos, b) {
    for (const d of (b ? this.allowedDirs(pos, b) : DIRS)) {
      if (this.canClick(this.bot.blockAt(pos.plus(d)))) return true
    }
    return false
  }

  /** Neighbour to click so the block comes out right (top slabs, upside-down stairs, log axis). */
  findReference (pos, b) {
    const eye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight, 0)
    const axis = b.props.axis
    let half = null
    if (b.name.endsWith('_slab')) half = b.props.type === 'top' ? 'top' : b.props.type === 'bottom' ? 'bottom' : null
    else if (b.props.half && !b.name.endsWith('trapdoor') && b.name.endsWith('stairs')) half = b.props.half

    const pick = (useAxis) => {
      let best = null; let bestScore = -Infinity
      for (const d of this.allowedDirs(pos, b)) {
        if (useAxis && axis && ((d.x !== 0 && axis !== 'x') || (d.y !== 0 && axis !== 'y') || (d.z !== 0 && axis !== 'z'))) continue
        if (half === 'top' && d.y === -1) continue // top of the block below = bottom half
        if (half === 'bottom' && d.y === 1) continue // bottom of the block above = top half
        const refPos = pos.plus(d)
        const ref = this.bot.blockAt(refPos)
        if (!this.canClick(ref)) continue
        const face = d.scaled(-1) // from the reference block toward pos
        const hit = refPos.offset(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5)
        const dist = eye.distanceTo(hit)
        if (dist > this.cfg.reach) continue
        const toEye = eye.minus(hit)
        const visible = toEye.x * face.x + toEye.y * face.y + toEye.z * face.z > 0
        const score = (visible ? 1000 : 0) - dist
        if (score > bestScore) { bestScore = score; best = { ref, face, half: d.y === 0 ? half : null } }
      }
      return best
    }
    return pick(true) || (axis ? pick(false) : null)
  }

  async equipItem (name) {
    const held = this.bot.heldItem
    if (held && held.name === name) return true
    const it = this.bot.inventory.items().find(i => i.name === name)
    if (!it) return false
    await this.bot.equip(it, 'hand')
    return true
  }

  async placeAt (i) {
    const bot = this.bot
    const b = this.blocks[i]
    const pos = this.worldPos(i)
    const cur = bot.blockAt(pos)
    if (!cur) return false
    if (this.matches(cur, b, pos)) { this.markDone(i); return true }
    let r
    if (b.props.type === 'double' && cur.name === b.name) {
      // Second half of a double slab: click the slab that's already there
      const top = String(cur.getProperties().type) === 'top'
      r = { ref: cur, face: new Vec3(0, top ? -1 : 1, 0), half: null }
    } else {
      if (cur.boundingBox === 'block') return false // something in the way
      r = this.findReference(pos, b)
    }
    if (!r) return false
    if (!await this.equipItem(b.item)) return false

    const opts = { half: r.half || undefined, swingArm: 'right' }
    const f = b.props.facing
    if (LOOK_VERTICAL.test(b.name) && (f === 'up' || f === 'down')) {
      // Barrels etc. face away from you: look down for 'up', up for 'down'
      await bot.look(bot.entity.yaw, f === 'up' ? -Math.PI / 2 : Math.PI / 2, true)
      await bot.waitForTicks(1)
      opts.forceLook = 'ignore'
    } else if (f && LOOK_YAW[f] !== undefined) {
      // Face the block the right way: look in the direction the block needs, then click
      let lookDir = FACE_SAME_AS_PLAYER.test(b.name) ? f : OPPOSITE[f]
      if (/anvil$/.test(b.name)) lookDir = CCW[f] // anvils turn a quarter clockwise from where you look
      const yaw = (180 - LOOK_YAW[lookDir]) * Math.PI / 180
      await bot.look(yaw, 0, true)
      await bot.waitForTicks(1)
      opts.forceLook = 'ignore'
    } else {
      opts.forceLook = true
    }
    try {
      await Promise.race([
        bot._placeBlockWithOptions(r.ref, r.face, opts),
        sleep(3000).then(() => { throw new Error('timeout') })
      ])
    } catch (e) {
      // fall through and check the world
    }
    const after = bot.blockAt(pos)
    if (after && this.matches(after, b, pos)) { this.markDone(i); return true }
    return false
  }

  // ------------------------------------------------------------ choosing work
  /**
   * Next block to go to: lowest unfinished block we have the item for and that has something
   * next to it. Also collects which items ran out.
   */
  /** Which bot's strip a block is in (strips are stripWidth blocks wide along X, or Z if the build is deeper than wide). */
  stripOf (b) {
    const w = Math.max(1, this.cfg.stripWidth || 8)
    if (this.alongZ === undefined) {
      let minX = Infinity; let maxX = -Infinity; let minZ = Infinity; let maxZ = -Infinity
      for (const k of this.blocks) { minX = Math.min(minX, k.x); maxX = Math.max(maxX, k.x); minZ = Math.min(minZ, k.z); maxZ = Math.max(maxZ, k.z) }
      this.alongZ = (maxZ - minZ) > (maxX - minX)
      this.stripBase = this.alongZ ? minZ : minX
    }
    return Math.floor(((this.alongZ ? b.z : b.x) - this.stripBase) / w)
  }

  pickTarget () {
    const t = this.team ? this.team() : { i: 0, n: 1 }
    if (t.n > 1) {
      // Own strips first; when they're done (or blocked), help anywhere
      const own = this.pickTargetIn((b) => this.stripOf(b) % t.n === t.i)
      if (own.i >= 0) return own
      const any = this.pickTargetIn(null)
      for (const m of own.missing) any.missing.add(m)
      return any
    }
    return this.pickTargetIn(null)
  }

  pickTargetIn (filter) {
    const bot = this.bot
    const now = Date.now()
    const have = new Map()
    const missing = new Set()
    const me = bot.entity.position
    const maxD2 = this.cfg.maxDistance * this.cfg.maxDistance
    let far = 0
    let firstUndone = -1
    for (let i = this.firstUndone; i < this.blocks.length; i++) {
      if (this.done[i]) continue
      if (firstUndone < 0) firstUndone = i
      if (this.skipUntil[i] > now) continue
      const b = this.blocks[i]
      if (filter && !filter(b)) continue
      // Too far away: skip it
      const dx = this.base.x + b.x - me.x; const dy = this.base.y + b.y - me.y; const dz = this.base.z + b.z - me.z
      if (dx * dx + dy * dy + dz * dz > maxD2) { far++; continue }
      let c = have.get(b.item)
      if (c === undefined) { c = this.count(b.item); have.set(b.item, c) }
      if (c <= 0) { missing.add(b.item); continue }
      const pos = this.worldPos(i)
      const block = bot.blockAt(pos)
      if (!block) return { i, unloaded: true, missing, firstUndone } // fly there so it loads
      if (this.matches(block, b, pos)) { this.markDone(i); continue }
      if (!this.cfg.airPlace && !this.hasSupport(pos, b)) continue
      return { i, missing, firstUndone, far }
    }
    this.firstUndone = firstUndone < 0 ? this.blocks.length : firstUndone
    return { i: -1, missing, firstUndone, far }
  }

  /** Place every unfinished block in reach that we have items for, bottom-up. */
  /** Sneak so clicking chests / hoppers / scaffolding places against them instead of opening or stacking. */
  setSneak (on) {
    if (this.sneaking === on) return
    this.sneaking = on
    try { this.bot.setControlState('sneak', on) } catch (e) {}
  }

  async placeAround () {
    if (!this.sneaking) { this.setSneak(true); await this.bot.waitForTicks(2) }
    try { return await this.placeAroundInner() } finally { this.setSneak(false) }
  }

  async placeAroundInner () {
    const bot = this.bot
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0)
    const r = Math.ceil(this.cfg.reach)
    const list = []
    for (let dy = -r - 1; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const x = Math.floor(eye.x) + dx; const y = Math.floor(eye.y) + dy; const z = Math.floor(eye.z) + dz
          const i = this.at(x, y, z)
          if (i === undefined || this.done[i] || this.skipUntil[i] > Date.now()) continue
          const d = eye.distanceTo(new Vec3(x + 0.5, y + 0.5, z + 0.5))
          if (d > this.cfg.reach) continue
          list.push([i, d])
        }
      }
    }
    list.sort((a, b) => this.blocks[a[0]].y - this.blocks[b[0]].y || a[1] - b[1])
    let n = 0
    // A few rounds: blocks get support from the ones just placed
    for (let round = 0; round < 3; round++) {
      let progress = false
      for (const [i] of list) {
        if (!this.running) return n
        if (this.done[i]) continue
        const b = this.blocks[i]
        if (this.count(b.item) <= 0) continue
        const pos = this.worldPos(i)
        if (!this.cfg.airPlace && !this.hasSupport(pos, b)) continue
        let ok = false
        try {
          ok = await withTimeout(this.placeAt(i), this.cfg.stuckSeconds * 1000)
        } catch (e) {
          this.log(`Stuck placing at ${this.worldPos(i)}, skipping that block.`)
          this.skipUntil[i] = Date.now() + this.cfg.skipStuckMinutes * 60000
          continue
        }
        if (ok) {
          n++; progress = true
          if (this.cfg.placeDelayMs > 0) await sleep(this.cfg.placeDelayMs)
        } else {
          this.skipUntil[i] = Date.now() + 15000 // try again later
        }
      }
      if (!progress) break
    }
    return n
  }

  hoverPointFor (pos) {
    if (this.walking) return pos.offset(0.5, 0, 0.5)
    // A couple of blocks above the block, raised if that's inside something
    let p = pos.offset(0.5, 2, 0.5)
    for (let k = 0; k < 6; k++) {
      const b = this.bot.blockAt(p.floored())
      const b2 = this.bot.blockAt(p.floored().offset(0, 1, 0))
      if ((!b || b.boundingBox !== 'block') && (!b2 || b2.boundingBox !== 'block')) break
      p = p.offset(0, 1, 0)
    }
    return p
  }

  // ------------------------------------------------------------ upkeep: food, elytra
  elytraLeft () {
    const it = this.bot.inventory.slots[this.bot.getEquipmentDestSlot('torso')]
    if (!it || it.name !== 'elytra') return 0
    return (it.maxDurability || 432) - (it.durabilityUsed || 0)
  }

  async upkeep () {
    const bot = this.bot
    // Eat
    if (bot.food < this.cfg.eatBelow) {
      const food = bot.inventory.items().find(i => /apple|bread|steak|porkchop|carrot|potato|mutton|chicken|cod|salmon|cookie|melon_slice|beef|rabbit|stew/.test(i.name) && !i.name.includes('golden_apple'))
        || bot.inventory.items().find(i => i.name === 'golden_apple')
      if (food) {
        try { await bot.equip(food, 'hand'); await bot.consume() } catch (e) {}
      }
    }
    // Running low on XP bottles: top up from the XP chest (at most once a minute)
    if (this.xpChestPos() && this.count('experience_bottle') < this.cfg.xpRefillBelow &&
        Date.now() - (this.lastXpTrip || 0) > 60000) {
      try { await this.fetchXp() } catch (e) { this.log(`XP chest: ${e.message}`) }
    }
    if (this.walking) return // no elytra to look after
    // Elytra: mend with XP bottles, or swap to a spare
    const left = this.elytraLeft()
    if (left > 0 && left < this.cfg.mendBelow && this.count('experience_bottle') > 0) {
      this.log(`Elytra at ${left} durability, mending with XP bottles...`)
      this.hover.hold()
      while (this.elytraLeft() < this.cfg.mendTo && this.count('experience_bottle') > 0 && this.running) {
        if (!await this.equipItem('experience_bottle')) break
        await bot.look(bot.entity.yaw, -Math.PI / 2, true)
        bot.activateItem()
        await bot.waitForTicks(3)
      }
    }
    if (this.elytraLeft() < 15) {
      const spare = bot.inventory.items()
        .filter(i => i.name === 'elytra' && (i.maxDurability || 432) - (i.durabilityUsed || 0) > 30)
        .sort((a, b) => (a.durabilityUsed || 0) - (b.durabilityUsed || 0))[0]
      if (spare) {
        this.log('Swapping to a spare elytra.')
        await bot.equip(spare, 'torso')
      } else if (this.elytraLeft() < 8) {
        throw new Error('elytra is about to break and there are no XP bottles or spare elytras')
      }
    }
  }

  // ------------------------------------------------------------ refill
  chestPos () { return new Vec3(this.cfg.supplyChest.x, this.cfg.supplyChest.y, this.cfg.supplyChest.z) }

  wanted (name, needMap) {
    if (this.buildItems.has(name)) return true
    const n = needMap.get(name)
    return n !== undefined && n > 0
  }

  extrasNeeded () {
    const m = new Map()
    m.set('experience_bottle', this.cfg.xpReserve - this.count('experience_bottle'))
    const food = this.bot.inventory.items().filter(i => /apple|bread|steak|porkchop|carrot|potato|mutton|chicken|cod|salmon|cookie|beef/.test(i.name)).reduce((a, i) => a + i.count, 0)
    m.set('apple', this.cfg.foodReserve - food)
    m.set('golden_apple', this.cfg.foodReserve - food)
    m.set('bread', this.cfg.foodReserve - food)
    m.set('cooked_beef', this.cfg.foodReserve - food)
    if (!this.walking) m.set('elytra', this.cfg.spareElytras + 1 - this.count('elytra') - (this.elytraLeft() > 0 ? 1 : 0))
    return m
  }

  async openChest (pos = this.chestPos(), what = 'supplyChest') {
    const chest = this.bot.blockAt(pos)
    if (!chest) throw new Error(`${what} is not loaded`)
    if (!/chest|barrel/.test(chest.name)) throw new Error(`${what} ${pos} is ${chest.name}, not a chest`)
    return this.bot.openContainer(chest)
  }

  xpChestPos () {
    const c = this.cfg.xpChest
    if (!c || (c.x === 0 && c.y === 0 && c.z === 0)) return null
    return new Vec3(c.x, c.y, c.z)
  }

  /** Fly to the XP chest and take XP bottles (and food if short), then come back to work. */
  async fetchXp () {
    const pos = this.xpChestPos()
    if (!pos) return false
    this.lastXpTrip = Date.now()
    const bot = this.bot
    this.log('Getting XP bottles from the XP chest...')
    await this.hover.flyTo(pos.offset(0.5, 1.6, 0.5), 1.0)
    this.hover.hold()
    const win = await this.openChest(pos, 'xpChest')
    const extras = this.extrasNeeded()
    let took = 0
    for (const it of win.containerItems()) {
      if (bot.inventory.emptySlotCount() <= this.cfg.keepFreeSlots) break
      const want = it.name === 'experience_bottle'
        ? this.count('experience_bottle') < this.cfg.xpReserve
        : (extras.get(it.name) || 0) > 0 && it.name !== 'elytra'
      if (!want) continue
      await bot.clickWindow(it.slot, 0, 1)
      took += it.count
      await sleep(150)
    }
    win.close()
    this.log(took > 0 ? `Took ${took} items from the XP chest (${this.count('experience_bottle')} XP bottles now).` : 'The XP chest is empty!')
    return took > 0
  }

  // Shift-click shulkers from the bot's inventory part of the window into the chest
  async depositShulkers (win) {
    for (let slot = win.inventoryStart; slot < win.inventoryEnd; slot++) {
      const it = win.slots[slot]
      if (!it || !it.name.endsWith('shulker_box')) continue
      if (win.firstEmptyContainerSlot() === null) { this.log('Supply chest is full, keeping the shulker.'); return }
      await this.bot.clickWindow(slot, 0, 1)
      await sleep(150)
    }
  }

  findBoxSpot (c = this.chestPos()) {
    const bot = this.bot
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0)
    let best = null; let bestD = Infinity
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          const p = c.offset(dx, dy, dz)
          if (p.equals(c) || this.at(p.x, p.y, p.z) !== undefined || this.at(p.x, p.y + 1, p.z) !== undefined) continue
          const here = bot.blockAt(p); const up = bot.blockAt(p.offset(0, 1, 0)); const down = bot.blockAt(p.offset(0, -1, 0))
          if (!here || !up || !down) continue
          if (here.name !== 'air' || up.name !== 'air' || down.boundingBox !== 'block' || CLICKABLE.test(down.name)) continue
          // not where the bot itself is
          if (bot.entity.position.floored().equals(p) || bot.entity.position.floored().equals(p.offset(0, 1, 0))) continue
          const d = eye.distanceTo(p.offset(0.5, 0, 0.5))
          if (d < 4.2 && d < bestD) { bestD = d; best = p }
        }
      }
    }
    return best
  }

  async refill () {
    if (this.cfg.refillMode === 'stash') return this.stash.refill()
    const bot = this.bot
    const c = this.chestPos()
    if (c.x === 0 && c.y === 0 && c.z === 0) throw new Error('supplyChest is not set in config.json')
    this.log('Going to the supply chest...')
    await this.hover.flyTo(c.offset(0.5, 1.6, 0.5), 1.0)
    this.hover.hold()

    const extras = this.extrasNeeded()
    let win = await this.openChest()
    await this.depositShulkers(win)

    // Loose items first (blocks, XP, food, elytras lying in the chest)
    let took = 0
    for (const it of win.containerItems()) {
      if (bot.inventory.emptySlotCount() <= this.cfg.keepFreeSlots) break
      if (it.name.endsWith('shulker_box')) continue
      if (this.wanted(it.name, extras)) {
        await bot.clickWindow(it.slot, 0, 1)
        took += it.count
        await sleep(150)
      }
    }

    // Then the first shulker we haven't tried yet
    const box = win.containerItems().find(it => it.name.endsWith('shulker_box') && !this.chestTried.has(it.slot))
    if (!box) {
      win.close()
      if (took > 0) return
      this.chestTried.clear()
      throw new Error('the supply chest has nothing left that the build uses')
    }
    const boxSlot = box.slot
    if (bot.inventory.emptySlotCount() < 2) { win.close(); throw new Error('inventory is full') }
    await bot.clickWindow(boxSlot, 0, 1)
    await sleep(300)
    win.close()

    // Put the box down next to the chest
    const spot = this.findBoxSpot()
    if (!spot) throw new Error('no free spot next to the chest for a shulker (needs a solid floor and 2 air above)')
    const boxItem = bot.inventory.items().find(i => i.name.endsWith('shulker_box'))
    if (!boxItem) throw new Error('taking the shulker from the chest failed')
    await bot.equip(boxItem, 'hand')
    const floor = bot.blockAt(spot.offset(0, -1, 0))
    try { await bot._placeBlockWithOptions(floor, new Vec3(0, 1, 0), { forceLook: true, swingArm: 'right' }) } catch (e) {}
    await sleep(300)
    const placedBox = bot.blockAt(spot)
    if (!placedBox || !placedBox.name.endsWith('shulker_box')) throw new Error(`couldn't place the shulker at ${spot}`)

    // Empty the shulker: take everything in it (until only keepFreeSlots are left)
    const shulkerWin = await bot.openContainer(placedBox)
    let fromBox = 0
    for (const it of shulkerWin.containerItems()) {
      if (bot.inventory.emptySlotCount() <= this.cfg.keepFreeSlots) {
        this.log('Inventory full, leaving the rest in the shulker.')
        break
      }
      if (this.cfg.takeEverything || this.wanted(it.name, extras)) {
        await bot.clickWindow(it.slot, 0, 1)
        fromBox += it.count
        await sleep(120)
      }
    }
    shulkerWin.close()
    took += fromBox
    if (fromBox === 0) this.chestTried.add(boxSlot)
    this.log(`Took ${fromBox} items from the shulker.`)

    // Break it and pick it back up
    const before = this.count(placedBox.name)
    const pick = bot.inventory.items().find(i => i.name.endsWith('_pickaxe'))
    if (pick) await bot.equip(pick, 'hand')
    await bot.dig(bot.blockAt(spot), true)
    const start = Date.now()
    while (this.count(placedBox.name) <= before && Date.now() - start < 10000) {
      const drop = Object.values(bot.entities).find(e => e.name === 'item' && e.position.distanceTo(spot) < 6)
      if (drop) await this.hover.flyTo(drop.position.offset(0, 0.3, 0), 0.6).catch(() => {})
      await sleep(100)
    }
    if (this.count(placedBox.name) <= before) this.log('Warning: could not pick the shulker back up.')

    // Put it back
    await this.hover.flyTo(c.offset(0.5, 1.6, 0.5), 1.0)
    this.hover.hold()
    win = await this.openChest()
    await this.depositShulkers(win)
    win.close()
    if (took === 0 && this.chestTried.size > 50) throw new Error('none of the shulkers have anything the build uses')
  }

  /** Get an elytra (plus spares) from the stash or the supply chest. True if it has one afterwards. */
  async grabElytra () {
    const has = () => this.count('elytra') > 0 || this.elytraLeft() > 0
    const n = this.cfg.spareElytras + 1
    if (this.cfg.refillMode === 'stash') {
      await this.stash.refill(new Map([['elytra', n]]))
    } else {
      const c = this.chestPos()
      if (c.x === 0 && c.y === 0 && c.z === 0) return has()
      await this.hover.flyTo(c.offset(0.5, 1.6, 0.5), 1.0)
      this.hover.hold()
      const win = await this.openChest()
      let took = 0
      for (const it of win.containerItems()) {
        if (took >= n) break
        if (it.name !== 'elytra') continue
        await this.bot.clickWindow(it.slot, 0, 1)
        took++
        await sleep(150)
      }
      win.close()
    }
    if (has()) {
      const best = this.bot.inventory.items().filter(i => i.name === 'elytra').sort((a, b) => (a.durabilityUsed || 0) - (b.durabilityUsed || 0))[0]
      if (best && this.elytraLeft() === 0) await this.bot.equip(best, 'torso')
      this.log('Got an elytra.')
      return true
    }
    return false
  }

  // ------------------------------------------------------------ main loop
  async run () {
    this.running = true
    const bot = this.bot
    const far = bot.entity.position.distanceTo(this.base)
    if (far > this.cfg.maxDistance) {
      this.log(`Note: the build origin is ${Math.round(far)} blocks away; blocks further than maxDistance (${this.cfg.maxDistance}) are skipped.`)
    }
    this.phase = 'scanning'
    await this.scan()
    // Hovering with no elytra: wait for one instead of giving up
    for (let warned = false; this.running && !this.walking && !bot.inventory.items().concat(bot.inventory.slots[bot.getEquipmentDestSlot('torso')] || []).some(i => i && i.name === 'elytra');) {
      if (!warned) { this.log('No elytra! Give the bot an elytra (drop one to it, or put it in its inventory). Waiting...'); warned = true }
      this.phase = 'waiting for elytra'
      await sleep(5000)
    }
    if (!this.running) return
    this.phase = 'taking off'
    await this.hover.takeoff()
    if (this.cfg.startAtChest) {
      try { await this.refill() } catch (e) { this.log(`Refill: ${e.message}`) }
    }

    let lastReport = 0
    while (this.running) {
      await this.upkeep()
      if (Date.now() - lastReport > 30000) { this.log(this.status()); lastReport = Date.now() }

      const t = this.pickTarget()
      if (t.i < 0) {
        if (t.firstUndone < 0) {
          this.phase = 'finished'
          this.log(`Build finished! ${this.status()}`)
          await this.hover.land()
          this.running = false
          return
        }
        // Only blocks that are too far away are left: skip them and finish
        if (t.missing.size === 0 && t.far > 0 && this.onlyFarLeft(t.far)) {
          this.phase = 'finished (far blocks skipped)'
          this.log(`Built everything within ${this.cfg.maxDistance} blocks. Skipped ${t.far} blocks that are further away.`)
          await this.hover.land()
          this.running = false
          return
        }
        if (t.missing.size > 0) {
          this.log(`Out of: ${[...t.missing].slice(0, 6).join(', ')}${t.missing.size > 6 ? '...' : ''}`)
          this.phase = 'refilling'
          try { await withTimeout(this.refill(), 180000); this.idlePasses = 0 } catch (e) {
            this.log(`Refill problem: ${e.message}. Trying again in 60s.`)
            this.hover.hold()
            await sleep(60000)
          }
          continue
        }
        // Everything left is waiting (nothing to place against / just failed): retry soon
        this.phase = 'waiting for support'
        if (++this.idlePasses % 10 === 1) this.log('Waiting: the blocks left have nothing next to them yet (turn on airPlace if the build floats).')
        this.skipUntil.fill(0)
        await sleep(3000)
        continue
      }
      this.idlePasses = 0
      this.phase = 'building'

      const pos = this.worldPos(t.i)
      const skipMs = this.cfg.skipStuckMinutes * 60000
      try {
        // Normal flight time plus stuckSeconds; longer than that means it's standing still
        const flyMs = this.cfg.stuckSeconds * 1000 + bot.entity.position.distanceTo(pos) / Math.max(0.1, this.cfg.hoverSpeed) * 60
        await withTimeout(this.hover.flyTo(this.hoverPointFor(pos), 1.2), flyMs)
      } catch (e) {
        this.log(`Can't get to ${pos} (${e instanceof StuckError ? 'stuck' : e.message}), skipping that block.`)
        this.skipUntil[t.i] = Date.now() + skipMs
        this.hover.hold()
        continue
      }
      this.hover.hold()
      if (t.unloaded) continue // it's loaded now; pick again
      const placedBefore = this.placed
      try {
        await withTimeout(this.placeAround(), this.cfg.stuckSeconds * 4000)
      } catch (e) {
        this.log(`Froze while placing near ${pos}, skipping it.`)
        this.skipUntil[t.i] = Date.now() + skipMs
        continue
      }
      // Went there and placed nothing: skip this block for a while so it doesn't stand around
      if (this.placed === placedBefore) this.skipUntil[t.i] = Date.now() + skipMs
    }
  }

  /** True when every unfinished block is one of the 'far' ones. */
  onlyFarLeft (far) {
    let left = 0
    for (let i = this.firstUndone; i < this.blocks.length; i++) if (!this.done[i]) left++
    return left === far
  }

  stop () {
    this.running = false
  }
}

module.exports = { Builder }
