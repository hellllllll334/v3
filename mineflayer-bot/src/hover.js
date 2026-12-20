// "ElytraFly"-style hover hack for Mineflayer.
// While the elytra is open, every physics tick we put the bot where we want it
// (a small step toward the target) and zero its velocity, so it hovers in place
// and flies in straight lines like Meteor's ElytraFly in Vanilla mode. No fireworks.
const { Vec3 } = require('vec3')

function sleep (ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

class Hover {
  constructor (bot, cfg, log) {
    this.bot = bot
    this.cfg = cfg
    this.log = log
    this.active = false
    this.pos = null // where we put the bot last tick
    this.target = null
    this.speedScale = 1 // drops when the server pulls us back while cruising, comes back slowly
    this.cruising = false
    this.lastSlowLog = 0
    bot.on('physicsTick', () => this._tick())
    // Server pulled us back (rubberband / teleport): continue from there, and cruise slower for a bit
    bot.on('forcedMove', () => {
      if (this.pos) this.pos = bot.entity.position.clone()
      if (this.cruising) {
        this.speedScale = Math.max(0.25, this.speedScale * 0.6)
        if (Date.now() - this.lastSlowLog > 15000) {
          this.lastSlowLog = Date.now()
          this.log(`Server pulled the bot back, flying at ${Math.round(this.cfg.flySpeed * this.speedScale * 20)} blocks/s for a bit.`)
        }
      }
    })
  }

  get flying () { return !!this.bot.entity.elytraFlying }

  _free (x, y, z) {
    // Gliding hitbox is 0.6 x 0.6 x 0.6
    for (const dx of [-0.3, 0.3]) {
      for (const dz of [-0.3, 0.3]) {
        for (const dy of [0, 0.6]) {
          const b = this.bot.blockAt(new Vec3(x + dx, y + dy, z + dz))
          if (b && (b.boundingBox === 'block' || b.name === 'water' || b.name === 'lava')) return false
        }
      }
    }
    return true
  }

  _tick () {
    if (!this.active) return
    const bot = this.bot
    if (!this.flying) { this.pos = null; return } // elytra closed: let normal physics happen
    const cur = this.pos || bot.entity.position.clone()
    const tgt = this.target || cur
    const dx = tgt.x - cur.x; const dz = tgt.z - cur.z
    const horiz = Math.sqrt(dx * dx + dz * dz)
    this.speedScale = Math.min(1, this.speedScale + 0.0006)
    // Long trip: elytra fly at cruise speed and height, then slow to hover speed for the last blocks
    const cruiseFrom = Math.max(8, this.cfg.cruiseFrom || 16)
    this.cruising = this.cfg.flySpeed > this.cfg.hoverSpeed && horiz > cruiseFrom
    const wantY = this.cruising
      ? Math.max(tgt.y + this.cfg.flyHeight, Math.min(cur.y, tgt.y + 40)) // don't dive into hills on the way
      : tgt.y + (horiz > 4 ? Math.min(horiz, 6) : 0) // come in from above, not through the build
    const speed = this.cruising
      ? Math.max(this.cfg.hoverSpeed, this.cfg.flySpeed * this.speedScale)
      : this.cfg.hoverSpeed
    const hs = Math.min(horiz, speed)
    const vs = this.cruising ? Math.max(this.cfg.hoverVerticalSpeed, 0.9) : this.cfg.hoverVerticalSpeed
    let sx = horiz > 1e-6 ? dx / horiz * hs : 0
    let sz = horiz > 1e-6 ? dz / horiz * hs : 0
    const sy = Math.max(-vs, Math.min(vs, wantY - cur.y))
    // Chunks ahead not loaded yet: wait for them instead of flying blind
    if (this.cruising && !bot.blockAt(new Vec3(cur.x + sx * 8, cur.y, cur.z + sz * 8))) { sx = 0; sz = 0 }

    let next = new Vec3(cur.x + sx, cur.y + sy, cur.z + sz)
    if (!this._free(next.x, next.y, next.z)) {
      // Blocked: try just the vertical part, then climb
      if (this._free(cur.x, cur.y + sy, cur.z)) next = new Vec3(cur.x, cur.y + sy, cur.z)
      else if (this._free(cur.x, cur.y + vs, cur.z)) next = new Vec3(cur.x, cur.y + vs, cur.z)
      else next = cur.clone()
    }
    bot.entity.position.set(next.x, next.y, next.z)
    bot.entity.velocity.set(0, 0, 0)
    this.pos = next.clone()
  }

  distanceTo (p) {
    return this.bot.entity.position.distanceTo(p)
  }

  async takeoff () {
    const bot = this.bot
    const elytra = bot.inventory.items().find(i => i.name === 'elytra')
    const torso = bot.inventory.slots[bot.getEquipmentDestSlot('torso')]
    if ((!torso || torso.name !== 'elytra') && elytra) await bot.equip(elytra, 'torso')
    const worn = bot.inventory.slots[bot.getEquipmentDestSlot('torso')]
    if (!worn || worn.name !== 'elytra') throw new Error('no elytra to wear')

    for (let attempt = 0; attempt < 6 && !this.flying; attempt++) {
      if (bot.entity.onGround) {
        bot.setControlState('jump', true)
        await bot.waitForTicks(2)
        bot.setControlState('jump', false)
      }
      // Wait until we're falling, then open the elytra
      for (let t = 0; t < 20 && bot.entity.velocity.y >= 0; t++) await bot.waitForTicks(1)
      try { await bot.elytraFly() } catch (e) { /* on ground / already flying */ }
      for (let t = 0; t < 10 && !this.flying; t++) await bot.waitForTicks(1)
    }
    if (!this.flying) throw new Error('could not open the elytra (roof above?)')
    this.pos = bot.entity.position.clone()
    this.target = this.pos.clone()
    this.active = true
  }

  /** Fly to point p and hover there. Resolves when close (or throws on timeout). */
  async flyTo (p, closeEnough = 0.8) {
    if (!this.active || !this.flying) await this.takeoff()
    this.target = p.clone()
    const timeoutMs = 10000 + this.distanceTo(p) / Math.max(0.1, this.cfg.hoverSpeed) * 60
    const start = Date.now()
    while (this.distanceTo(p) > closeEnough) {
      if (!this.flying) { await this.takeoff(); this.target = p.clone() }
      if (Date.now() - start > timeoutMs) throw new Error(`couldn't fly to ${p.floored()}`)
      await sleep(50)
    }
  }

  /** Stay where we are. */
  hold () {
    if (this.active) this.target = (this.pos || this.bot.entity.position).clone()
  }

  /** Come down onto the ground below and close the elytra. */
  async land () {
    if (!this.active) return
    const bot = this.bot
    let ground = null
    for (let y = Math.floor(bot.entity.position.y); y > bot.entity.position.y - 64; y--) {
      const b = bot.blockAt(new Vec3(bot.entity.position.x, y, bot.entity.position.z))
      if (b && b.boundingBox === 'block') { ground = y + 1; break }
    }
    if (ground != null) {
      try { await this.flyTo(new Vec3(bot.entity.position.x, ground + 0.6, bot.entity.position.z), 0.4) } catch (e) {}
    }
    this.active = false
    this.pos = null
    this.target = null
  }
}

module.exports = { Hover, sleep }
