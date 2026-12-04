// Walking travel (no elytra needed), with the same interface as Hover so the builder can use either.
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')

class Walker {
  constructor (bot, cfg, log) {
    this.bot = bot
    this.cfg = cfg
    this.log = log
    this.active = true
    if (!bot.pathfinder) bot.loadPlugin(pathfinder)
    const m = new Movements(bot)
    m.canDig = false // never dig through the build or the chest area
    m.allowParkour = false // no jumping over gaps
    m.allow1by1towers = false // no pillaring with blocks
    m.scafoldingBlocks = []
    m.maxDropDown = 2 // no drops it can't climb back from
    m.allowSprinting = true
    bot.pathfinder.setMovements(m)
  }

  async takeoff () {}

  /** Walk to within reach of point p. */
  async flyTo (p, closeEnough = 1.2) {
    const range = closeEnough < 1.3 ? 3 : Math.ceil(closeEnough)
    const t = p.floored()
    if (this.bot.entity.position.distanceTo(p) <= range + 0.5) return
    await this.bot.pathfinder.goto(new goals.GoalNear(t.x, t.y, t.z, range))
  }

  hold () {
    try { this.bot.pathfinder.setGoal(null) } catch (e) {}
  }

  async land () { this.hold() }
}

module.exports = { Walker }
