// Refill from a chest full of shulker boxes:
// pick the shulker with the most blocks we still need, place it, take what we need,
// break it, pick it up and drop the empty-ish shulker somewhere out of the way.
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { controlFlyTo, stopControl } = require('./elytra');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isShulker = name => /shulker_box$/.test(name || '');

// what's inside a shulker item: { blockName: count } or null if we can't tell
function shulkerContents (item, registry) {
  const out = {};
  const add = (name, n) => { name = String(name).replace(/^minecraft:/, ''); out[name] = (out[name] || 0) + (Number(n) || 1); };
  try {
    // 1.20.5+ item components
    if (Array.isArray(item.components)) {
      const c = item.components.find(c => c.type === 'container');
      if (c) {
        const list = c.data?.contents || c.data || [];
        for (const e of list) {
          const it = e.item || e;
          const id = it.itemId ?? it.id ?? it.type;
          const name = typeof id === 'number' ? registry.items[id]?.name : id;
          if (name) add(name, it.itemCount ?? it.count ?? 1);
        }
        return out;
      }
    }
    // up to 1.20.4: NBT BlockEntityTag.Items
    if (item.nbt) {
      const nbt = require('prismarine-nbt').simplify(item.nbt);
      const items = nbt?.BlockEntityTag?.Items;
      if (Array.isArray(items)) {
        for (const e of items) add(e.id, e.Count ?? e.count);
        return out;
      }
      if (nbt && !nbt.BlockEntityTag) return out; // nbt but no contents = empty shulker
    }
    if (!item.nbt && !item.components) return out; // plain item = empty shulker
  } catch (_) {}
  return null;
}

function countInv (bot, name) {
  return bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
}

function freeSlots (bot) {
  return bot.inventory.emptySlotCount ? bot.inventory.emptySlotCount() : 36 - bot.inventory.items().length;
}

async function withLock (s, fn, key = '_chestLock') {
  // one bot at a chest at a time
  const prev = s[key] || Promise.resolve();
  let release;
  s[key] = new Promise(r => { release = r; });
  await prev;
  try { return await fn(); } finally { release(); }
}

async function walkTo (bot, pos, range = 2, ms = 20000) {
  await Promise.race([
    bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range)).catch(() => {}),
    sleep(ms)
  ]);
  bot.pathfinder.setGoal(null);
}

async function travel (runner, pos) {
  const bot = runner.bot;
  const far = bot.entity.position.distanceTo(pos) > (Number(runner.s.minFlyDistance) || 40);
  if (runner.s.travelMode === 'control' && (far || bot._controlFly)) {
    // fly to just above the spot, then drop onto it
    await controlFlyTo(bot, pos.offset(0.5, 1.2, 0.5), runner.travelOpts({ hover: true, arriveDistance: 0.6, timeoutMs: 60000 }));
    if (bot._controlFly) { stopControl(bot); await sleep(1500); }
  }
  await walkTo(bot, pos, 2);
}

// a block to stand a shulker on: solid, with 2 air above, near us, not the chest
function placeSpot (bot, avoid) {
  const me = bot.entity.position.floored();
  const spots = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        const base = me.offset(dx, dy, dz);
        const b = bot.blockAt(base), a1 = bot.blockAt(base.offset(0, 1, 0)), a2 = bot.blockAt(base.offset(0, 2, 0));
        if (!b || b.boundingBox !== 'block' || isShulker(b.name) || /chest|barrel/.test(b.name)) continue;
        if (!a1 || a1.name !== 'air' || !a2 || a2.name !== 'air') continue;
        const top = base.offset(0, 1, 0);
        if (avoid.some(v => v.equals(top))) continue;
        // not where we're standing
        if (top.x === me.x && top.z === me.z && Math.abs(top.y - me.y) < 2) continue;
        const d = bot.entity.position.offset(0, 1.62, 0).distanceTo(top.offset(0.5, 0.5, 0.5));
        if (d < 1.5 || d > 4) continue;
        spots.push({ base, d });
      }
    }
  }
  spots.sort((a, b) => a.d - b.d);
  return spots[0] ? spots[0].base : null;
}

// open containers with an empty hand: holding a block can make the click place it instead of opening
async function emptyHand (bot) {
  try {
    const free = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => !bot.inventory.slots[36 + i]);
    if (free != null) bot.setQuickBarSlot(free);
    else await bot.unequip('hand');
    await sleep(100);
  } catch (_) {}
}

async function openWithEmptyHand (bot, block) {
  await emptyHand(bot);
  await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true).catch(() => {});
  return bot.openContainer(block);
}

async function equipPickaxe (bot) {
  const pick = bot.inventory.items().find(i => /_pickaxe$/.test(i.name));
  if (pick) await bot.equip(pick, 'hand').catch(() => {});
}

// need: { blockName: count still needed }. Returns how many blocks were taken.
async function refillFromChest (runner, need) {
  const s = runner.s;
  const bot = runner.bot;
  const c = s.refillChest || {};
  if (!s.refillEnabled || [c.x, c.y, c.z].some(v => v === '' || v == null || isNaN(Number(v)))) return 0;
  const chestPos = new Vec3(Number(c.x), Number(c.y), Number(c.z));
  const wanted = Object.keys(need).filter(k => need[k] > 0);
  if (!wanted.length) return 0;

  return withLock(s, async () => {
    if (runner.bot !== bot) return 0;
    runner.setStatus('refilling');
    runner.log(`refilling: need ${wanted.slice(0, 6).map(n => `${need[n]} ${n}`).join(', ')}${wanted.length > 6 ? '…' : ''}`);
    await travel(runner, chestPos);

    const chest = bot.blockAt(chestPos);
    if (!chest || !/chest|barrel|shulker_box/.test(chest.name)) {
      runner.log(`no chest at ${chestPos} (found ${chest ? chest.name : 'unloaded chunk'}) — check the refill chest coords`);
      return 0;
    }

    let taken = 0;
    const tried = new Set();
    for (let round = 0; round < 6; round++) {
      if (runner.bot !== bot || !runner.wanted) break;
      if (!Object.values(need).some(n => n > 0)) break;
      if (freeSlots(bot) < 2) { runner.log('inventory full, going back to build'); break; }

      // 1) pick the best shulker from the chest
      let win;
      try { win = await openWithEmptyHand(bot, chest); } catch (e) { runner.log('could not open the refill chest: ' + e.message); break; }
      await sleep(300);
      const shulkers = win.containerItems().filter(i => isShulker(i.name));
      let best = null;
      for (const it of shulkers) {
        const key = it.slot;
        if (tried.has(key)) continue;
        const inside = shulkerContents(it, bot.registry);
        let score = 0;
        if (inside === null) score = 0.5; // unknown: worth a look if nothing better
        else for (const n of Object.keys(inside)) if (need[n] > 0) score += Math.min(inside[n], need[n]);
        if (score > 0 && (!best || score > best.score)) best = { it, score, inside };
      }
      if (!best) {
        win.close();
        runner.log(shulkers.length ? 'no shulker in the chest has the blocks I need' : 'the refill chest has no shulkers in it');
        runner.alert('chest', shulkers.length ? `the refill chest has no shulkers with what ${runner.account.username} needs` : 'the refill chest is empty', { reason: 'Refill chest', detail: shulkers.length ? 'None of the shulkers have the blocks it needs. Add more shulkers.' : 'The refill chest is empty. Fill it with shulkers of blocks.', blocks: Object.keys(need).filter(n => need[n] > 0) });
        break;
      }
      tried.add(best.it.slot);
      runner.log(`chest: ${shulkers.length} shulker(s); taking the ${best.it.name}${best.inside ? ' with ' + Object.entries(best.inside).filter(([n]) => need[n] > 0).map(([n, c]) => c + ' ' + n).join(', ') : ' (contents unknown)'}`);
      const before = bot.inventory.items().filter(i => isShulker(i.name)).length;
      try {
        await win.withdraw(best.it.type, null, 1, best.it.nbt);
      } catch (e) { runner.log('could not take a shulker: ' + e.message); win.close(); break; }
      win.close();
      await sleep(300);
      const shulkerItem = bot.inventory.items().filter(i => isShulker(i.name)).slice(-1)[0];
      runner.log(shulkerItem ? 'got the shulker' : 'the shulker did not arrive (the server may have refused the click)');
      if (!shulkerItem || bot.inventory.items().filter(i => isShulker(i.name)).length <= before) { runner.log('shulker did not arrive in inventory'); break; }

      // 2) place it next to us
      const base = placeSpot(bot, [chestPos]);
      if (!base) { runner.log('no room to place the shulker near the chest'); await bot.tossStack(shulkerItem).catch(() => {}); break; }
      const target = base.offset(0, 1, 0);
      try {
        await bot.equip(shulkerItem, 'hand');
        await bot.lookAt(target.offset(0.5, 0.5, 0.5), true);
        await bot.placeBlock(bot.blockAt(base), new Vec3(0, 1, 0));
      } catch (_) {}
      await sleep(300);
      const placed = bot.blockAt(target);
      if (!placed || !isShulker(placed.name)) { runner.log(`could not place the shulker at ${target} (there is ${placed ? placed.name : 'nothing loaded'})`); break; }
      runner.log(`placed the shulker at ${target}`);

      // 3) take what we need out of it
      let box;
      try { box = await openWithEmptyHand(bot, placed); } catch (e) { runner.log('could not open the shulker: ' + e.message); }
      if (box) {
        await sleep(300);
        for (const it of box.containerItems()) {
          if (!(need[it.name] > 0)) continue;
          if (freeSlots(bot) < 1 && countInv(bot, it.name) % 64 === 0) break;
          const n = Math.min(it.count, need[it.name]);
          try {
            await box.withdraw(it.type, null, n);
            need[it.name] -= n;
            taken += n;
          } catch (_) { break; } // inventory full
        }
        box.close();
        await sleep(200);
        runner.log(`took ${taken} blocks so far`);
      }

      // 4) break it and pick it back up
      await equipPickaxe(bot);
      try { await bot.dig(placed, true); } catch (e) { runner.log('could not break the shulker: ' + e.message); }
      await walkTo(bot, target, 0, 5000);
      await sleep(800);

      // 5) drop it somewhere out of the way
      const back = bot.inventory.items().filter(i => isShulker(i.name)).slice(-1)[0];
      if (back) await dropShulker(runner, back, chestPos);
    }

    runner.log(`refill done: took ${taken} blocks`);
    runner.setStatus('building');
    return taken;
  });
}

async function dropShulker (runner, item, chestPos) {
  const bot = runner.bot;
  const d = runner.s.dropSpot || {};
  const hasSpot = runner.s.dropMode === 'spot' && [d.x, d.y, d.z].every(v => v !== '' && v != null && !isNaN(Number(v)));
  if (hasSpot) {
    const spot = new Vec3(Number(d.x), Number(d.y), Number(d.z));
    await travel(runner, spot);
    await bot.lookAt(spot.offset(0.5, 0.5, 0.5), true).catch(() => {});
  } else {
    // throw it away from the chest
    const away = bot.entity.position.minus(chestPos.offset(0.5, 0, 0.5));
    const yaw = Math.atan2(-away.x, -away.z);
    await bot.look(yaw, 0, true).catch(() => {});
  }
  await bot.tossStack(item).catch(() => {});
  runner.log(`dropped the shulker${hasSpot ? ' at the drop spot' : ''}`);
}

// ---------------- elytra restock ----------------
function elytraLeft (bot, item) {
  if (!item) return 0;
  const max = bot.registry.itemsByName.elytra.maxDurability || 432;
  return max - (item.durabilityUsed || 0);
}

// the elytra the bot is wearing, or the best one in its inventory
function currentElytra (bot) {
  const worn = bot.inventory.slots[6];
  if (worn && worn.name === 'elytra') return worn;
  return bot.inventory.items().filter(i => i.name === 'elytra').sort((a, b) => elytraLeft(bot, b) - elytraLeft(bot, a))[0] || null;
}

function needsElytra (runner) {
  const s = runner.s;
  if (!s.elytraRestockEnabled || !runner.bot) return false;
  if (!['control', 'elytra'].includes(s.travelMode)) return false;
  const c = s.elytraChest || {};
  if ([c.x, c.y, c.z].some(v => v === '' || v == null || isNaN(Number(v)))) return false;
  const cur = currentElytra(runner.bot);
  return !cur || elytraLeft(runner.bot, cur) < (Number(s.elytraMinDurability) || 40);
}

async function restockElytra (runner) {
  const s = runner.s;
  const bot = runner.bot;
  const c = s.elytraChest;
  const chestPos = new Vec3(Number(c.x), Number(c.y), Number(c.z));
  const min = Number(s.elytraMinDurability) || 40;

  return withLock(s, async () => {
    if (runner.bot !== bot) return false;
    const old = currentElytra(bot);
    runner.setStatus('restocking elytra');
    runner.log(old ? `elytra low (${elytraLeft(bot, old)} left), getting a new one` : 'no elytra, getting one');

    // fly there only if the current elytra still has some life, otherwise walk
    const canFly = old && elytraLeft(bot, old) > 10;
    if (canFly) await travel(runner, chestPos);
    else { if (bot._controlFly) { stopControl(bot); await sleep(1500); } await walkTo(bot, chestPos, 2, 120000); }

    const chest = bot.blockAt(chestPos);
    if (!chest || !/chest|barrel|shulker_box/.test(chest.name)) {
      runner.log(`no elytra chest at ${chestPos} (found ${chest ? chest.name : 'unloaded chunk'}) — check its coords`);
      runner.setStatus('building');
      return false;
    }
    let win;
    try { win = await openWithEmptyHand(bot, chest); } catch (e) { runner.log('could not open the elytra chest: ' + e.message); runner.setStatus('building'); return false; }
    await sleep(300);

    const fresh = win.containerItems()
      .filter(i => i.name === 'elytra' && elytraLeft(bot, i) >= min)
      .sort((a, b) => elytraLeft(bot, b) - elytraLeft(bot, a))[0];
    if (!fresh) {
      win.close();
      runner.log('the elytra chest has no usable elytras left');
      runner.alert('chest', 'the elytra chest has no usable elytras left', { reason: 'Elytra chest', detail: 'No usable elytras left. Put some fresh elytras in the chest.' });
      runner.setStatus('building');
      return false;
    }
    try {
      await win.withdraw(fresh.type, null, 1, fresh.nbt);
    } catch (e) { runner.log('could not take an elytra: ' + e.message); win.close(); runner.setStatus('building'); return false; }
    await sleep(300);

    // the worn one: back into the chest while it's open, unless we keep/drop it
    const mode = s.wornElytraMode || 'chest';
    const wornItem = old && bot.inventory.slots[6] === old ? old : null;
    if (wornItem) {
      // take it off first so it can be moved
      await bot.unequip('torso').catch(() => {});
      await sleep(200);
    }
    const newOne = bot.inventory.items().filter(i => i.name === 'elytra').sort((a, b) => elytraLeft(bot, b) - elytraLeft(bot, a))[0];
    const worn = bot.inventory.items().filter(i => i.name === 'elytra' && i !== newOne && elytraLeft(bot, i) < min);
    if (mode === 'chest') {
      for (const w of worn) await win.deposit(w.type, null, 1, w.nbt).catch(() => {});
    }
    win.close();
    await sleep(200);
    if (mode === 'drop') for (const w of worn) await bot.tossStack(w).catch(() => {});

    const best = bot.inventory.items().filter(i => i.name === 'elytra').sort((a, b) => elytraLeft(bot, b) - elytraLeft(bot, a))[0];
    if (best) await bot.equip(best, 'torso').catch(() => {});
    const on = bot.inventory.slots[6];
    const ok = !!(on && on.name === 'elytra' && elytraLeft(bot, on) >= min);
    runner.log(ok ? `wearing a new elytra (${elytraLeft(bot, on)} durability)` : 'could not put the new elytra on');
    runner.setStatus('building');
    return ok;
  }, '_elytraLock');
}

module.exports = { travel, refillFromChest, shulkerContents, isShulker, needsElytra, restockElytra, elytraLeft, currentElytra };
