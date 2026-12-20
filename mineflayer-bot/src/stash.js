// Stash refill: instead of one supply chest, scan every chest, barrel and shulker box in an area
// (your stash), remember what's in each one, and fetch exactly what the build still needs.
// Shulkers inside chests are read without opening them (1.21 item components); the bot only
// unpacks the boxes that actually hold something it needs.
const { Vec3 } = require('vec3')
const { sleep } = require('./hover')

const CONTAINER = /^(chest|trapped_chest|barrel|([a-z_]+_)?shulker_box)$/
const key = (p) => `${p.x},${p.y},${p.z}`
const FOOD = /^(apple|golden_apple|bread|cooked_[a-z]+|baked_potato|carrot|cookie|melon_slice|pumpkin_pie)$/
// All food shares one budget ('@food')
const wantKey = (name) => FOOD.test(name) ? '@food' : name

function withTimeout (p, ms, what) {
  let t
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise((resolve, reject) => { t = setTimeout(() => reject(new Error(`${what} timed out`)), ms) })
  ])
}

class Stash {
  constructor (builder) {
    this.b = builder
    this.containers = new Map() // key -> { pos, name, loose: Map, boxes: Map(slot -> {name, contents: Map|null}), blocked, seen }
    this.indexedAt = 0
  }

  get bot () { return this.b.bot }
  get cfg () { return this.b.cfg }
  log (m) { this.b.log(m) }

  center () { const c = this.cfg.stashCenter; return new Vec3(c.x, c.y, c.z) }

  // ------------------------------------------------------------ what to fetch
  stackSize (name) {
    const it = this.bot.registry.itemsByName[name]
    return it ? it.stackSize : 64
  }

  /**
   * Items to fetch, in build order (bottom-up), until the free inventory is used up.
   * Returns Map item -> amount still wanted.
   */
  needs () {
    const b = this.b
    const slotsFree = Math.max(0, this.bot.inventory.emptySlotCount() - this.cfg.keepFreeSlots)
    const want = new Map()
    const have = new Map()
    let slots = 0
    // With a team, fetch for this bot's own strips first
    const t = b.team ? b.team() : { i: 0, n: 1 }
    const order = []
    if (t.n > 1) {
      for (let i = b.firstUndone; i < b.blocks.length; i++) if (!b.done[i] && b.stripOf(b.blocks[i]) % t.n === t.i) order.push(i)
    }
    for (let i = b.firstUndone; i < b.blocks.length; i++) if (!b.done[i] && (t.n <= 1 || b.stripOf(b.blocks[i]) % t.n !== t.i)) order.push(i)
    for (const i of order) {
      if (slots >= slotsFree) break
      const item = b.blocks[i].item
      if (!have.has(item)) have.set(item, b.count(item))
      if (have.get(item) > 0) { have.set(item, have.get(item) - 1); continue } // already carrying it
      const n = (want.get(item) || 0) + 1
      if (n % this.stackSize(item) === 1) slots++ // starts a new stack
      want.set(item, n)
    }
    // XP / food / spare elytras, like the normal refill
    const extras = b.extrasNeeded()
    if (!b.walking && extras.get('experience_bottle') > 0) want.set('experience_bottle', extras.get('experience_bottle'))
    if (extras.get('elytra') > 0) want.set('elytra', extras.get('elytra'))
    if (extras.get('apple') > 0) want.set('@food', extras.get('apple'))
    return want
  }

  // ------------------------------------------------------------ reading containers
  readBox (item) {
    // 1.21+: the box's items are in its 'container' component
    const comp = item.componentMap && item.componentMap.get('container')
    const list = comp && comp.data && (comp.data.contents || comp.data)
    if (Array.isArray(list)) {
      const m = new Map()
      for (const s of list) {
        if (!s || !s.itemCount) continue
        const def = this.bot.registry.items[s.itemId]
        if (def) m.set(def.name, (m.get(def.name) || 0) + s.itemCount)
      }
      return m
    }
    // Older NBT style
    const items = item.nbt && item.nbt.value && item.nbt.value.BlockEntityTag && item.nbt.value.BlockEntityTag.value.Items
    if (items && items.value && Array.isArray(items.value.value)) {
      const m = new Map()
      for (const s of items.value.value) {
        const name = String((s.id && s.id.value) || '').replace('minecraft:', '')
        const c = (s.Count && s.Count.value) || (s.count && s.count.value) || 1
        if (name) m.set(name, (m.get(name) || 0) + c)
      }
      return m
    }
    return item.componentMap ? new Map() : null // has components but no container = empty box
  }

  record (pos, name, win) {
    const k = key(pos)
    const old = this.containers.get(k)
    const e = { pos, name, loose: new Map(), boxes: new Map(), blocked: false, seen: Date.now() }
    for (const it of win.containerItems()) {
      if (it.name.endsWith('shulker_box')) {
        let contents = this.readBox(it)
        // Couldn't read it: keep what we learned last time we unpacked it
        if (contents === null && old && old.boxes.has(it.slot)) contents = old.boxes.get(it.slot).contents
        e.boxes.set(it.slot, { name: it.name, contents })
      } else {
        e.loose.set(it.name, (e.loose.get(it.name) || 0) + it.count)
      }
    }
    this.containers.set(k, e)
    return e
  }

  /** Find every container in the stash area (fly there first so the chunks are loaded). */
  async discover () {
    const bot = this.bot
    const c = this.center()
    const r = Math.max(2, Math.min(64, this.cfg.stashRadius))
    this.log(`Looking for containers within ${r} blocks of the stash (${c})...`)
    await this.b.hover.flyTo(c.offset(0.5, 2, 0.5), 1.5)
    this.b.hover.hold()
    await sleep(1500) // let chunks arrive
    const ids = Object.values(bot.registry.blocksByName).filter(bl => CONTAINER.test(bl.name)).map(bl => bl.id)
    const found = bot.findBlocks({ point: c, matching: ids, maxDistance: r, count: 4000 })
    let n = 0
    for (const p of found) {
      const bl = bot.blockAt(p)
      if (!bl) continue
      if (Math.abs(p.y - c.y) > r) continue
      // Double chest: both halves open the same inventory, keep one half
      if (/chest/.test(bl.name)) {
        const t = bl.getProperties().type
        if (t === 'right') continue
      }
      // Don't take from the build itself
      if (this.b.index.has(key(p))) continue
      if (!this.containers.has(key(p))) {
        this.containers.set(key(p), { pos: p, name: bl.name, loose: null, boxes: new Map(), blocked: false, seen: 0 })
      }
      n++
    }
    this.indexedAt = Date.now()
    this.log(`Found ${n} containers in the stash.`)
    if (n === 0) throw new Error('no chests, barrels or shulkers found around the stash center (check Stash center / radius)')
  }

  // ------------------------------------------------------------ moving around the stash
  /** A free spot within reach of the container to stand/hover at. */
  standPoint (pos) {
    const bot = this.bot
    const walking = this.b.walking
    const target = pos.offset(0.5, 0.5, 0.5)
    let best = null; let bestScore = Infinity
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = -2; dy <= 3; dy++) {
          const p = pos.offset(dx, dy, dz)
          const feet = bot.blockAt(p); const head = bot.blockAt(p.offset(0, 1, 0))
          if (!feet || !head || feet.boundingBox === 'block' || head.boundingBox === 'block') continue
          if (walking) {
            const floor = bot.blockAt(p.offset(0, -1, 0))
            if (!floor || floor.boundingBox !== 'block') continue
          }
          const eye = p.offset(0.5, 1.62, 0.5)
          const d = eye.distanceTo(target)
          if (d > this.cfg.reach - 0.3) continue
          const score = d + (dy < 0 ? 1 : 0) // prefer being level or above
          if (score < bestScore) { bestScore = score; best = p.offset(0.5, walking ? 0 : 0.1, 0.5) }
        }
      }
    }
    return best || pos.offset(0.5, 1.6, 0.5)
  }

  async goTo (pos) {
    await this.b.hover.flyTo(this.standPoint(pos), 0.6)
    this.b.hover.hold()
  }

  async open (e) {
    const bl = this.bot.blockAt(e.pos)
    if (!bl || !CONTAINER.test(bl.name)) { this.containers.delete(key(e.pos)); throw new Error(`container at ${e.pos} is gone`) }
    try {
      return await withTimeout(this.bot.openContainer(bl), 6000, `opening ${bl.name} at ${e.pos}`)
    } catch (err) {
      e.blocked = true // blocked lid, someone else using it, etc.
      throw err
    }
  }

  // ------------------------------------------------------------ taking things
  async takeLoose (win, want) {
    const bot = this.bot
    let took = 0
    for (const it of win.containerItems()) {
      if (bot.inventory.emptySlotCount() <= this.cfg.keepFreeSlots) break
      if (it.name.endsWith('shulker_box')) continue
      const k = wantKey(it.name)
      const n = want.get(k) || 0
      if (n <= 0) continue
      await bot.clickWindow(it.slot, 0, 1) // shift-click the whole stack
      want.set(k, n - it.count)
      took += it.count
      await sleep(this.cfg.stashClickDelayMs)
    }
    return took
  }

  /** Take a shulker out of a container, unpack what we need, then put it back in the same slot. */
  async unpackBox (e, slot, want) {
    const bot = this.bot
    if (bot.inventory.emptySlotCount() < 2) throw new Error('inventory is full')
    let win = await this.open(e)
    const box = win.slots[slot]
    if (!box || !box.name.endsWith('shulker_box')) { this.record(e.pos, e.name, win); win.close(); return 0 }
    await bot.clickWindow(slot, 0, 1)
    await sleep(300)
    win.close()

    const spot = this.b.findBoxSpot(e.pos)
    if (!spot) throw new Error(`no free spot next to ${e.pos} to put a shulker down (needs a solid floor and 2 air above)`)
    const boxItem = bot.inventory.items().find(i => i.name === box.name)
    if (!boxItem) throw new Error('taking the shulker out failed')
    await bot.equip(boxItem, 'hand')
    const floor = bot.blockAt(spot.offset(0, -1, 0))
    try { await bot._placeBlockWithOptions(floor, new Vec3(0, 1, 0), { forceLook: true, swingArm: 'right' }) } catch (err) {}
    await sleep(300)
    const placed = bot.blockAt(spot)
    if (!placed || !placed.name.endsWith('shulker_box')) throw new Error(`couldn't place the shulker at ${spot}`)

    const sw = await withTimeout(bot.openContainer(placed), 6000, 'opening the shulker')
    const took = await this.takeLoose(sw, want)
    const left = new Map()
    for (const it of sw.containerItems()) left.set(it.name, (left.get(it.name) || 0) + it.count)
    sw.close()
    this.log(`Unpacked ${took} items from a ${box.name.replace(/_/g, ' ')}.`)

    // Break it and pick it up
    const before = bot.inventory.items().filter(i => i.name === box.name).reduce((a, i) => a + i.count, 0)
    const pick = bot.inventory.items().find(i => i.name.endsWith('_pickaxe'))
    if (pick) await bot.equip(pick, 'hand')
    await bot.dig(bot.blockAt(spot), true)
    const start = Date.now()
    const countBoxes = () => bot.inventory.items().filter(i => i.name === box.name).reduce((a, i) => a + i.count, 0)
    while (countBoxes() <= before && Date.now() - start < 10000) {
      const drop = Object.values(bot.entities).find(en => en.name === 'item' && en.position.distanceTo(spot) < 6)
      if (drop) await this.b.hover.flyTo(drop.position.offset(0, 0.3, 0), 0.6).catch(() => {})
      await sleep(100)
    }
    if (countBoxes() <= before) { this.log('Warning: could not pick the shulker back up.'); return took }

    // Back into the same slot so the stash stays tidy
    await this.goTo(e.pos)
    win = await this.open(e)
    const invSlot = (() => {
      for (let s = win.inventoryStart; s < win.inventoryEnd; s++) {
        const it = win.slots[s]
        if (it && it.name === box.name) return s
      }
      return -1
    })()
    if (invSlot >= 0) {
      if (!win.slots[slot]) {
        await bot.clickWindow(invSlot, 0, 0) // pick up
        await sleep(120)
        await bot.clickWindow(slot, 0, 0) // put down in its old slot
      } else {
        await bot.clickWindow(invSlot, 0, 1) // its slot got used: anywhere is fine
      }
      await sleep(200)
    }
    const e2 = this.record(e.pos, e.name, win)
    if (e2.boxes.has(slot) && e2.boxes.get(slot).contents === null) e2.boxes.get(slot).contents = left
    win.close()
    return took
  }

  /** Visit a container: note what's in it and take loose items we need. */
  async visit (e, want) {
    await this.goTo(e.pos)
    const win = await this.open(e)
    const took = await this.takeLoose(win, want)
    this.record(e.pos, e.name, win)
    win.close()
    return took
  }

  // ------------------------------------------------------------ picking where to go
  stillWanted (want) {
    for (const v of want.values()) if (v > 0) return true
    return false
  }

  usefulIn (map, want) {
    let n = 0
    if (!map) return 0
    for (const [name, c] of map) { const w = want.get(wantKey(name)) || 0; if (w > 0) n += Math.min(w, c) }
    return n
  }

  /** Best next move: loose items in a chest, then a box known to hold what we need, then an unseen container. */
  pickSource (want) {
    const me = this.bot.entity.position
    let best = null; let bestScore = -Infinity
    for (const e of this.containers.values()) {
      if (e.blocked) continue
      const dist = me.distanceTo(e.pos)
      if (e.loose === null) { // never opened: worth a look
        const s = 1 - dist
        if (s > bestScore) { bestScore = s; best = { e, kind: 'visit' } }
        continue
      }
      const loose = this.usefulIn(e.loose, want)
      if (loose > 0) {
        const s = 100000 + loose - dist * 4
        if (s > bestScore) { bestScore = s; best = { e, kind: 'visit' } }
      }
      for (const [slot, box] of e.boxes) {
        const useful = box.contents === null ? 1 : this.usefulIn(box.contents, want)
        if (useful <= 0) continue
        const s = (box.contents === null ? 0 : 50000) + useful - dist * 4
        if (s > bestScore) { bestScore = s; best = { e, kind: 'box', slot } }
      }
    }
    return best
  }

  // ------------------------------------------------------------ main entry
  async refill (only = null) {
    const bot = this.bot
    const c = this.center()
    if (c.x === 0 && c.y === 0 && c.z === 0) throw new Error('Stash center is not set')
    const stale = Date.now() - this.indexedAt > this.cfg.stashRescanMinutes * 60000
    if (this.containers.size === 0 || stale) {
      await this.discover()
      for (const e of this.containers.values()) e.blocked = false
    }

    const want = only || this.needs()
    if (!this.stillWanted(want)) return
    const list = [...want].filter(([, n]) => n > 0).slice(0, 6).map(([k, n]) => `${n} ${k}`).join(', ')
    this.log(`Fetching from the stash: ${list}${want.size > 6 ? '...' : ''}`)

    let took = 0
    const tried = new Set()
    for (let step = 0; step < this.cfg.stashMaxStops && this.b.running; step++) {
      if (!this.stillWanted(want)) break
      if (bot.inventory.emptySlotCount() <= this.cfg.keepFreeSlots) break
      const src = this.pickSource(want)
      if (!src) break
      const id = `${key(src.e.pos)}#${src.kind}#${src.slot}`
      if (tried.has(id)) { src.e.blocked = true; continue } // went there already this trip and got nothing
      tried.add(id)
      try {
        const got = src.kind === 'box' ? await this.unpackBox(src.e, src.slot, want) : await this.visit(src.e, want)
        took += got
      } catch (err) {
        this.log(`Stash: ${err.message}`)
        if (/inventory is full/.test(err.message)) break
      }
    }

    // Upkeep extras are optional; only complain about build blocks
    const short = [...want].filter(([name, n]) => n > 0 && (only || this.b.buildItems.has(name)))
    if (took === 0) {
      const names = short.map(([n]) => n).slice(0, 6).join(', ')
      throw new Error(`the stash has none of: ${names || 'what the build needs'}`)
    }
    if (short.length) this.log(`Stash is out of: ${short.map(([n]) => n).slice(0, 6).join(', ')}${short.length > 6 ? '...' : ''} (building what it can).`)
    this.log(`Refill done, took ${took} items.`)
  }

  /** Short summary for the log. */
  summary () {
    const total = new Map()
    for (const e of this.containers.values()) {
      for (const [n, c] of e.loose || []) total.set(n, (total.get(n) || 0) + c)
      for (const box of e.boxes.values()) for (const [n, c] of box.contents || []) total.set(n, (total.get(n) || 0) + c)
    }
    return total
  }
}

module.exports = { Stash }
