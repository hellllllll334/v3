// Elytra travel for the 6b6t builder.
//   mode "control" -> ElytraFly Control style: no rockets, flies straight at a set speed, can hover in place
//   mode "elytra"  -> rocket-boosted gliding
//   anything else  -> walk only (pathfinder)
const { Vec3 } = require('vec3');

function countItem(bot, name) {
  return bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
}

async function equipElytra(bot, name = 'elytra') {
  const chest = bot.inventory.slots[6];
  if (chest && chest.name === name) return true;
  const ely = bot.inventory.items().find(i => i.name === name);
  if (!ely) return false;
  try { await bot.equip(ely, 'torso'); return true; } catch (_) { return false; }
}

// jump, open the elytra once falling, wait for the server to confirm gliding
async function deployElytra(bot, tries = 3) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (bot.entity.elytraFlying) return true;
    if (bot.entity.onGround) {
      bot.setControlState('jump', true);
      await bot.waitForTicks(2);
      bot.setControlState('jump', false);
    }
    for (let t = 0; t < 20 && bot.entity.velocity.y > -0.05; t++) await bot.waitForTicks(1);
    try { await bot.elytraFly(); } catch (_) {}
    for (let t = 0; t < 10; t++) {
      if (bot.entity.elytraFlying) return true;
      await bot.waitForTicks(1);
    }
  }
  return !!bot.entity.elytraFlying;
}

// ---------------- CONTROL MODE ----------------
// Physics is turned off while control flying; we move the bot ourselves every tick (50ms)
// and mineflayer keeps sending our position to the server.
function solidAt(bot, pos) {
  const b = bot.blockAt(pos.floored());
  return b && b.boundingBox === 'block';
}

function freeFor(bot, pos) {
  // bot is ~1.8 tall; while gliding its hitbox is ~0.6, but keep head room for safety
  return !solidAt(bot, pos) && !solidAt(bot, pos.offset(0, 1, 0));
}

// What 6b6t accepts for a glide (from your friend's efly.js, which flies there):
const MAX_SPEED = 1.0;    // blocks/tick sideways (the speed adapts: slower after a setback, back up when smooth)
const CLIMB = 0.06;       // blocks/tick up - an elytra can't climb fast without rockets
const CRUISE_SINK = 0.01; // sink a little while flying level, like a real glide
const HOLD_SINK = 0.004;  // and a tiny bit while hovering
const ACCEL = 0.03;       // speed up gradually

function stepToward(bot, target, hSpeed, vSpeed, state) {
  const pos = bot.entity.position;
  const d = target.minus(pos);
  const horiz = Math.hypot(d.x, d.z);
  // ramp speed up from 0 (reset to 0 after every setback)
  state.v = Math.min(hSpeed, (state.v || 0) + ACCEL);
  const hs = Math.min(state.v, horiz);
  let vs;
  if (d.y > 0.05) vs = Math.min(CLIMB, d.y);
  else if (d.y < -0.05) vs = Math.max(-vSpeed, d.y);
  else vs = horiz > 0.3 ? -CRUISE_SINK : 0;
  const step = horiz > 1e-6 ? new Vec3((d.x / horiz) * hs, vs, (d.z / horiz) * hs) : new Vec3(0, vs, 0);

  let next = pos.plus(step);
  if (!freeFor(bot, next)) {
    // blocked: try climbing over, then sliding along each axis
    const options = [
      pos.offset(0, CLIMB, 0),
      pos.offset(step.x, Math.max(step.y, 0), 0),
      pos.offset(0, Math.max(step.y, 0), step.z)
    ];
    next = options.find(p => freeFor(bot, p)) || pos;
  }
  bot.entity.position.set(next.x, next.y, next.z);
  bot.entity.velocity.set(0, 0, 0);
  if (horiz > 0.5) {
    bot.entity.yaw = Math.atan2(-d.x, -d.z);
    bot.entity.pitch = 0;
  }
  return bot.entity.position.distanceTo(target);
}

function attachControl(bot, cfg) {
  if (bot._controlFly) return bot._controlFly;
  const state = {
    target: null,
    hSpeed: Math.min(MAX_SPEED, cfg.speed),
    vSpeed: Math.max(0.05, cfg.verticalSpeed),
    rubberbands: 0,
    recent: [],
    v: 0,
    closedTicks: 0,
    timer: null,
    onForced: null
  };
  // anticheat pulled us back: carry on from where the server put us, from zero speed, a bit slower
  state.onForced = () => {
    state.rubberbands++;
    state.v = 0;
    state.hSpeed = Math.max(cfg.minSpeed, state.hSpeed * 0.85);
    const now = Date.now();
    state.recent = state.recent.filter(t => now - t < 10000);
    state.recent.push(now);
    if (state.rubberbands <= 5 || state.rubberbands % 20 === 0) {
      bot.emit('elytraNote', `rubberband #${state.rubberbands}, speed -> ${state.hSpeed.toFixed(2)}${bot.entity.elytraFlying ? '' : ' (glide not open)'}`);
    }
    // pulled back over and over: give up flying for now and walk
    if (state.recent.length >= 25) {
      bot.emit('elytraNote', 'the server keeps pulling the bot back - stopping flight for a minute and walking');
      bot._noFlyUntil = now + 60000;
      detachControl(bot);
    }
  };
  bot.on('forcedMove', state.onForced);
  bot.physicsEnabled = false;
  state.timer = setInterval(() => {
    if (!bot.entity) return;
    const gliding = bot.entity.elytraFlying || !cfg.requireGlide;
    if (state.target && gliding) stepToward(bot, state.target, state.hSpeed, state.vSpeed, state);
    else if (gliding) {
      // hover: sink a tiny bit, climb back now and then, so it looks like a glide to the server
      state.v = 0;
      const p = bot.entity.position;
      const holdY = state.holdY != null ? state.holdY : (state.holdY = p.y);
      if (p.y < holdY - 0.3) p.y += CLIMB * 0.7;
      else p.y -= HOLD_SINK;
      bot.entity.velocity.set(0, 0, 0);
    } else {
      // glide not open on the server: don't move (that's what gets you set back), just reopen it
      state.v = 0;
    }
    if (state.target) state.holdY = null;
    // 6b6t shuts a glide that hovers still: open it again straight away
    if (cfg.requireGlide && !bot.entity.elytraFlying) {
      if (state.closedTicks++ % 10 === 0) {
        if (state.closedTicks === 1) bot.emit('elytraNote', 'server closed the glide, reopening');
        try {
          bot._client.write('entity_action', {
            entityId: bot.entity.id,
            actionId: bot.supportFeature('entityActionUsesStringMapper') ? 'start_elytra_flying' : 8,
            jumpBoost: 0
          });
        } catch (_) {}
      }
    } else state.closedTicks = 0;
    // mineflayer only fires physicsTick while physics is on; fire it ourselves so
    // bot.waitForTicks / placeBlock / pathfinder timers keep working while flying
    bot.emit('physicsTick');
  }, 50);
  bot.once('end', () => detachControl(bot));
  bot._controlFly = state;
  return state;
}

function detachControl(bot) {
  const s = bot._controlFly;
  if (!s) return;
  clearInterval(s.timer);
  bot.removeListener('forcedMove', s.onForced);
  bot._controlFly = null;
  bot.physicsEnabled = true; // glides down / falls normally again
}

const CONTROL_DEFAULTS = {
  speed: 0.6,          // blocks per tick sideways (0.6 = 12 blocks/s); drops by itself if 6b6t pulls the bot back
  verticalSpeed: 0.4,  // blocks per tick down
  climbSpeed: 0.3,     // blocks per tick up (6 blocks/s); drops with the speed after setbacks
  minSpeed: 0.1,       // never slow below this after rubberbands
  arriveDistance: 1.0,
  timeoutMs: 120000,
  hover: false,        // true = stay hovering at the target (for building in the air)
  requireGlide: true   // only fly if the server confirms the elytra is open
};

// Elytra flight on 6b6t uses your friend's efly.js (take-off, air paths, real block shapes,
// "not on the ground" while flying, setbacks, glide reopening). This wrapper flies long trips in legs.
const { Efly, passable } = require('./efly');

function getEfly (bot, cfg) {
  if (!bot._efly) {
    // the bot's own cell counts as air when it is standing/hovering on top of what's in it (snow layer, carpet, slab...)
    const blockAt = v => {
      const b = bot.blockAt(v);
      const e = bot.entity;
      if (!b || b.boundingBox !== 'block' || !e) return b;
      const p = e.position;
      if (Math.floor(p.x) !== v.x || Math.floor(p.z) !== v.z || Math.floor(p.y + 1e-3) !== v.y) return b;
      const top = Math.max(0, ...(b.shapes || [[0, 0, 0, 1, 1, 1]]).map(s => s[4]));
      return v.y + top <= p.y + 0.02 ? { name: 'air', boundingBox: 'empty', position: v } : b;
    };
    const ef = new Efly(bot, m => bot.emit('elytraNote', m), { speed: Math.min(MAX_SPEED, Number(cfg.speed) || 0.25), blockAt });
    bot._efly = ef;
    // "flying" for the rest of the bot = efly has its timer running
    Object.defineProperty(bot, '_controlFly', { configurable: true, get: () => (ef.flying ? ef : null), set: () => {} });
    // physics is off while efly flies, so mineflayer stops counting ticks: keep waitForTicks / placeBlock working
    // auto speed: a setback (6b6t pulling the bot back) slows flying AND climbing by 20%;
    // 8s without one speeds both back up toward the settings
    let seen = 0, lastSetback = 0, lastNote = 0;
    if (bot._flyFactor == null) bot._flyFactor = 1;
    const adapt = () => {
      if (ef.setbacks > seen) {
        seen = ef.setbacks;
        lastSetback = Date.now();
        bot._flyFactor = Math.max(0.2, bot._flyFactor * 0.8);
        if (Date.now() - lastNote > 5000) { lastNote = Date.now(); bot.emit('elytraNote', `pulled back by the server, flying slower: speed ${(bot._flyTarget * bot._flyFactor).toFixed(2)}, climb ${(bot._climbTarget * bot._flyFactor).toFixed(2)}`); }
      } else if (ef.flying && bot._flyFactor < 1 && Date.now() - lastSetback > 8000) {
        bot._flyFactor = Math.min(1, bot._flyFactor + 0.05);
        lastSetback = Date.now() - 6000; // next step up in ~2s
      }
      if (ef.toSafe) return; // the friend's emergency move sets its own speed
      ef.speed = Math.max(0.1, (bot._flyTarget || 0.25) * bot._flyFactor);
      ef.climb = Math.max(0.06, (bot._climbTarget || 0.06) * bot._flyFactor);
    };
    const ticker = setInterval(() => { if (ef.flying && !bot.physicsEnabled) bot.emit('physicsTick'); adapt(); }, 50);
    bot.once('end', () => { clearInterval(ticker); try { ef.stop('disconnected'); } catch (_) {} });
  }
  bot._flyTarget = Math.min(MAX_SPEED, Number(cfg.speed) || 0.25);
  bot._climbTarget = Math.min(0.6, Math.max(0.06, Number(cfg.climbSpeed) || 0.06));
  bot._efly.speed = Math.max(0.1, bot._flyTarget * (bot._flyFactor || 1));
  bot._efly.climb = Math.max(0.06, bot._climbTarget * (bot._flyFactor || 1));
  return bot._efly;
}

async function controlFlyTo (bot, target, opts = {}) {
  const cfg = { ...CONTROL_DEFAULTS, ...opts };
  if (bot._noFlyUntil && Date.now() < bot._noFlyUntil && !bot._controlFly) return false;
  if (!(await equipElytra(bot, cfg.elytraName))) {
    if (!bot._warnedNoElytra) { bot._warnedNoElytra = true; bot.emit('elytraNote', 'no elytra in inventory, walking instead'); }
    return false;
  }
  const ef = getEfly(bot, cfg);
  if (!ef.flying) {
    try { await ef.takeoff(); } catch (e) {
      bot.emit('elytraNote', `take-off failed (${e.message}), walking for a minute`);
      bot._noFlyUntil = Date.now() + 60000;
      return false;
    }
  }
  // fly to open air: lift the destination out of snow/grass/etc
  target = target.clone();
  for (let up = 0; up < 4; up++) {
    const a = bot.blockAt(target.floored()), b2 = bot.blockAt(target.floored().offset(0, 1, 0));
    if ((!a || passable(a)) && (!b2 || passable(b2))) break;
    target.y = Math.floor(target.y) + 1;
  }
  const far = bot.entity.position.distanceTo(target);
  if (far > 10) bot.emit('elytraNote', `flying to ${target.floored()} (${far.toFixed(0)}m)`);
  let toldNoPath = false;

  const t0 = Date.now();
  let fails = 0, noLeg = 0;
  while (bot.entity && bot.entity.position.distanceTo(target) > cfg.arriveDistance && Date.now() - t0 < cfg.timeoutMs) {
    const p = bot.entity.position;
    const d = target.minus(p);
    const h = Math.hypot(d.x, d.z);
    // short legs that end inside loaded chunks, in open air (the path planner can't see unloaded chunks)
    let leg = target;
    // a big climb: go straight up first, then across. A diagonal climb cuts through any hill in between.
    let climbing = false;
    if (target.y - p.y > 6 && h > 3) {
      const top = Math.floor(target.y) + 2;
      if (columnClear(bot, p, Math.floor(p.y) + 1, top + 1)) { leg = new Vec3(p.x, top, p.z); climbing = true; }
    }
    if (!climbing && h > 24) {
      let len = 24, found = null;
      while (len >= 6 && !found) {
        let c = new Vec3(p.x + d.x * (len / h), Math.max(target.y, p.y), p.z + d.z * (len / h));
        if (bot.world.getColumnAt(c)) {
          for (let up = 0; up <= 12 && !found; up += 2) {
            const b = bot.blockAt(c.offset(0, up, 0).floored());
            const b2 = bot.blockAt(c.offset(0, up + 1, 0).floored());
            if (b && b2 && passable(b) && passable(b2)) found = c.offset(0, up, 0);
          }
        }
        len /= 2;
      }
      if (!found) {
        // can't see the way ahead (chunks there aren't loaded): don't freeze - land and walk for a bit
        noLeg++;
        if (noLeg === 1) {
          const cols = bot.world.async && bot.world.async.columns ? Object.keys(bot.world.async.columns).length : '?';
          bot.emit('elytraNote', `can't see the way ahead from ${p.floored()} (${cols} chunks loaded around the bot)`);
        }
        if (noLeg >= 10) {
          bot.emit('elytraNote', 'switching to walking for 30s to load the way ahead');
          await landNow(bot);
          bot._noFlyUntil = Date.now() + 30000;
          return false;
        }
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      noLeg = 0;
      leg = found;
    }
    try {
      if (!ef.flying) await ef.reopen();
      const dv = leg.minus(bot.entity.position);
      const legMs = 1000 * (Math.hypot(dv.x, dv.z) / (Math.max(0.1, ef.speed) * 20) + Math.max(0, dv.y) / (Math.max(0.06, ef.climb) * 20));
      await ef.moveTo(leg, { tolerance: leg === target ? Math.min(0.5, cfg.arriveDistance) : 1.5, timeoutMs: Math.max(30000, legMs * 3) });
      fails = 0;
    } catch (e) {
      fails++;
      if (/no air path/.test(e.message)) {
        if (!toldNoPath) {
          toldNoPath = true;
          const here = bot.blockAt(bot.entity.position.floored()), there = bot.blockAt(leg.floored());
          // what's in the way on the straight line?
          let blocker = 'nothing on the straight line';
          const a0 = bot.entity.position, dd = leg.minus(a0), steps = Math.ceil(dd.norm() * 2);
          for (let i = 1; i <= steps; i++) {
            const q = a0.plus(dd.scaled(i / steps)).floored();
            const qb = bot.blockAt(q);
            if (!qb) { blocker = `unloaded chunk at ${q}`; break; }
            if (!passable(qb)) { blocker = `${qb.name} at ${q}`; break; }
          }
          bot.emit('elytraNote', `flight: no air path from ${bot.entity.position.floored()} (in ${here ? here.name : 'unloaded'}) to ${leg.floored()} (${there ? there.name : 'unloaded'}); first thing in the way: ${blocker}`);
        }
        // blocked by something: climb straight up and try again from higher
        if (fails <= 4 && bot.entity.position.y < Math.max(target.y, p.y) + 60) {
          const from = bot.entity.position;
          if (columnClear(bot, from, Math.floor(from.y) + 1, Math.floor(from.y) + 17)) {
            bot.emit('elytraNote', `climbing 16 blocks to get over it`);
            try { if (!ef.flying) await ef.reopen(); await ef.moveTo(from.offset(0, 16, 0), { timeoutMs: 30000 }); continue; } catch (_) {}
          }
        }
        if (fails >= 3) {
          // can't plan from here: walk a bit instead of retrying instantly
          await landNow(bot);
          bot._noFlyUntil = Date.now() + 15000;
          return false;
        }
        await new Promise(r => setTimeout(r, 300));
        continue;
      }
      bot.emit('elytraNote', `flight: ${e.message}`);
      if (fails >= 6) break;
      // blocked: go up a little (never far above the goal) and try again
      if (bot.entity.position.y < target.y + 24) {
        try { if (!ef.flying) await ef.reopen(); await ef.moveTo(bot.entity.position.offset(0, 3, 0), { timeoutMs: 15000 }); } catch (_) {}
      }
    }
  }
  const arrived = !!bot.entity && bot.entity.position.distanceTo(target) <= cfg.arriveDistance + 0.5;
  if (!cfg.hover) await landNow(bot);
  return arrived;
}

// all air (passable and loaded) straight above p from y0 to y1?
function columnClear (bot, p, y0, y1) {
  const x = Math.floor(p.x), z = Math.floor(p.z);
  for (let y = y0; y <= y1; y++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (!b || !passable(b)) return false;
  }
  return true;
}

async function landNow (bot) {
  const ef = bot._efly;
  if (!ef || !ef.flying) return;
  try { await ef.land(); } catch (e) { bot.emit('elytraNote', 'landing: ' + e.message); }
  if (ef.flying) ef.stop('landed');
}

function hover (bot) {
  const ef = bot._efly;
  if (ef && ef.flying) ef.target = bot.entity.position.clone();
}

function stopControl (bot) {
  const ef = bot._efly;
  if (ef && ef.flying) ef.stop('done');
  if (bot.entity) bot.physicsEnabled = true;
}

// ---------------- ROCKET MODE ----------------
async function rocketTravel(bot, target, opts = {}) {
  const cfg = { fireworkName: 'firework_rocket', elytraName: 'elytra', maxRockets: 8, ...opts };
  if (countItem(bot, cfg.fireworkName) === 0) { console.log(`[${bot.username}] no rockets, walking`); return false; }
  if (!(await equipElytra(bot, cfg.elytraName))) { console.log(`[${bot.username}] no elytra, walking`); return false; }

  console.log(`[${bot.username}] elytra -> ${target} (${bot.entity.position.distanceTo(target).toFixed(0)}m)`);
  await deployElytra(bot, 1);
  let used = 0;
  while (bot.entity.position.distanceTo(target) > 5 && used < cfg.maxRockets) {
    const dir = target.minus(bot.entity.position).normalize();
    await bot.look(Math.atan2(-dir.x, -dir.z), Math.asin(Math.max(-1, Math.min(1, dir.y))), true);
    const rocket = bot.inventory.items().find(i => i.name === cfg.fireworkName);
    if (!rocket) break;
    try { await bot.equip(rocket, 'hand'); bot.activateItem(); used++; } catch (_) {}
    await bot.waitForTicks(20);
    if (bot.entity.onGround) break;
  }
  for (let t = 0; t < 200 && !bot.entity.onGround; t++) {
    const d = target.minus(bot.entity.position);
    await bot.look(Math.atan2(-d.x, -d.z), -0.5, true);
    await bot.waitForTicks(1);
  }
  return bot.entity.position.distanceTo(target) <= 12;
}

// ---------------- SHARED ----------------
async function elytraTravel(bot, target, opts = {}) {
  const mode = opts.mode || 'control';
  const minDistance = opts.minDistance ?? 40;
  if (!bot._controlFly && bot.entity.position.distanceTo(target) < minDistance) return false;
  if (mode === 'control') return controlFlyTo(bot, target, opts);
  if (mode === 'elytra') return rocketTravel(bot, target, opts);
  return false;
}

async function goTo(bot, pathfinder, goals, pos, travelOpts = {}, timeout = 15000) {
  const flew = await elytraTravel(bot, pos, travelOpts).catch(() => false);
  if (flew && bot.entity.position.distanceTo(pos) <= 3) return;
  if (bot._controlFly) return; // hovering: don't hand over to pathfinder mid-air
  const goal = new goals.GoalNear(pos.x, pos.y, pos.z, 2);
  await Promise.race([
    bot.pathfinder.goto(goal).catch(() => {}),
    new Promise(r => setTimeout(r, timeout))
  ]);
  bot.pathfinder.setGoal(null);
}

module.exports = { elytraTravel, controlFlyTo, rocketTravel, hover, stopControl, goTo, countItem, deployElytra };
