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
    const far2 = bot.entity.position.distanceTo(pos), up = Math.max(0, pos.y - bot.entity.position.y);
    await controlFlyTo(bot, pos.offset(0.5, 1.2, 0.5), runner.travelOpts({ hover: true, arriveDistance: 0.6, timeoutMs: 60000 + far2 * 400 + up * 1000 }));
    if (bot._controlFly) { stopControl(bot); await sleep(1500); }
  }
  await walkTo(bot, pos, 2);
}

// What's in a cell: 'air', 'soft' (snow layer / grass: a click replaces it) or null (in the way).
const AIRS = new Set(['air', 'cave_air', 'void_air']);
const SOFT = new Set(['short_grass', 'grass', 'fern', 'dead_bush']);
function cellKind (b) {
  if (!b) return null;
  if (AIRS.has(b.name)) return 'air';
  if (SOFT.has(b.name)) return 'soft';
  if (b.name === 'snow') {
    let layers = 1;
    try { layers = Number(b.getProperties().layers) || 1; } catch (_) {}
    return layers === 1 ? 'soft' : null;
  }
  return null;
}

// someone (a player, another bot, a mob) standing in the cell?
function occupied (bot, cell) {
  for (const e of Object.values(bot.entities)) {
    if (!e || !e.position || e.name === 'item' || e.name === 'experience_orb' || e.name === 'arrow') continue;
    const w = (e.width || 0.6) / 2, h = e.height || 1.8;
    if (e.position.x + w > cell.x && e.position.x - w < cell.x + 1 &&
        e.position.z + w > cell.z && e.position.z - w < cell.z + 1 &&
        e.position.y + h > cell.y && e.position.y < cell.y + 1) return true;
  }
  return false;
}

// Spots to put a shulker down, best first: { target (where it goes), ref (block to click), delta (where on it) }.
// Needs solid ground, the cell free (air, snow layer or grass) and room above so the lid can open.
function placeSpots (bot, avoid, isBuildCell = () => false) {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const me = bot.entity.position.floored();
  const spots = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        const base = me.offset(dx, dy, dz);
        const b = bot.blockAt(base);
        if (!b || b.boundingBox !== 'block' || isShulker(b.name) || /chest|barrel|table|furnace|hopper|door|gate|anvil|bed|button|lever|trapdoor|sign/.test(b.name)) continue;
        const target = base.offset(0, 1, 0);
        const k1 = cellKind(bot.blockAt(target)), k2 = cellKind(bot.blockAt(target.offset(0, 1, 0)));
        if (!k1 || !k2) continue;
        if (avoid.some(v => v.equals(target))) continue;
        if (isBuildCell(target)) continue; // never on a spot the build still needs
        if (occupied(bot, target)) continue;
        // click the snow/grass itself, or the top of the ground block
        const ref = k1 === 'soft' ? bot.blockAt(target) : b;
        const delta = k1 === 'soft' ? new Vec3(0.5, 0.1, 0.5) : new Vec3(0.5, 1, 0.5);
        const d = eye.distanceTo(ref.position.plus(delta));
        if (d < 1.2 || d > 4.2) continue;
        spots.push({ target, ref, delta, d, sameLevel: dy === -1 });
      }
    }
  }
  spots.sort((a, b) => (b.sameLevel - a.sameLevel) || (a.d - b.d));
  return spots;
}

// put the shulker down near us. Returns the placed block or null.
const shulkerSlots = bot => new Set(bot.inventory.items().filter(i => isShulker(i.name)).map(i => i.slot));
const newShulker = (bot, before) => bot.inventory.items().find(i => isShulker(i.name) && !before.has(i.slot));

async function placeShulker (runner, avoid, item) {
  const bot = runner.bot;
  const spots = placeSpots(bot, avoid, p => runner.isBuildCell ? runner.isBuildCell(p) : false);
  if (!spots.length) { runner.log('no free spot to put the shulker down within 3 blocks (needs ground with 2 free blocks above)'); return null; }
  for (const sp of spots.slice(0, 3)) {
    try {
      if (!(bot.heldItem && isShulker(bot.heldItem.name) && item && bot.heldItem.name === item.name)) {
        const held = (item && bot.inventory.slots[item.slot] && isShulker(bot.inventory.slots[item.slot].name)) ? bot.inventory.slots[item.slot] : null;
        if (!held) { runner.log('the shulker is no longer in my inventory'); return null; }
        await bot.equip(held, 'hand');
      }
      await bot.lookAt(sp.ref.position.plus(sp.delta), true);
      await sleep(80);
      await Promise.race([bot._genericPlace(sp.ref, new Vec3(0, 1, 0), { delta: sp.delta, forceLook: 'ignore', swingArm: 'right' }).catch(() => {}), sleep(2500)]);
    } catch (e) { runner.log('placing the shulker: ' + e.message); }
    // the server can be slow to show it
    for (let t = 0; t < 25; t++) {
      const b = bot.blockAt(sp.target);
      if (b && isShulker(b.name)) return b;
      await sleep(100);
    }
    const now = bot.blockAt(sp.target);
    runner.log(`the shulker didn't appear at ${sp.target} (there is ${now ? now.name : 'nothing loaded'}), trying another spot`);
  }
  return null;
}

// couldn't use it: put the shulker back in the chest rather than throwing it away
async function returnShulker (runner, chest, it) {
  const bot = runner.bot;
  const item = it && bot.inventory.slots[it.slot] && isShulker(bot.inventory.slots[it.slot].name) ? bot.inventory.slots[it.slot] : null;
  if (!item) return;
  try {
    const win = await openWithEmptyHand(bot, chest);
    await sleep(300);
    await win.deposit(item.type, null, 1, item.nbt);
    win.close();
    runner.log('put the shulker back in the chest');
  } catch (e) { runner.log('could not put the shulker back (' + e.message + '), keeping it'); }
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

// gear and food the bot always keeps
const KEEP = /elytra|_pickaxe|_sword|_axe$|_shovel|totem|firework|shulker_box|golden_apple|golden_carrot|bread|cooked_|steak|baked_potato|^apple$|^carrot$|pumpkin_pie|mushroom_stew|beetroot_soup|melon_slice|cookie|sweet_berries|mace/;

// Inventory full: put blocks back in the (open) chest until there's room.
// Blocks the build doesn't need go first, then the biggest piles of blocks it needs later - never the ones it's stuck on.
async function makeRoom (runner, win, need, urgent, wantFree = 8) {
  const bot = runner.bot;
  if (freeSlots(bot) >= wantFree) return 0;
  const total = {};
  for (const i of bot.inventory.items()) total[i.name] = (total[i.name] || 0) + i.count;
  const stacks = bot.inventory.items()
    .filter(i => !KEEP.test(i.name) && !urgent.has(i.name))
    .sort((a, b) => ((need[a.name] > 0) - (need[b.name] > 0)) || (total[b.name] - total[a.name]));
  let freed = 0;
  const put = {};
  for (const it of stacks) {
    if (freeSlots(bot) >= wantFree) break;
    try {
      await win.deposit(it.type, null, it.count, it.nbt);
      freed++;
      put[it.name] = (put[it.name] || 0) + it.count;
    } catch (e) { if (/full|space/i.test(e.message)) break; }
  }
  if (freed) runner.log(`inventory was full: put back ${Object.entries(put).map(([n, c]) => c + ' ' + n).join(', ')}`);
  return freed;
}

// break a placed shulker and pick it up again. Returns the shulker item (or null).
async function breakAndPickUp (runner, placed) {
  const bot = runner.bot;
  const target = placed.position;
  const before = shulkerSlots(bot);
  await equipPickaxe(bot);
  try { await bot.dig(placed, true); } catch (e) { runner.log('could not break the shulker: ' + e.message); }
  for (let t = 0; t < 30; t++) {
    const got = newShulker(bot, before);
    if (got) return got;
    if (t === 3) {
      // not picked up by itself: go onto it
      if (bot._controlFly) await controlFlyTo(bot, target.offset(0.5, 0.2, 0.5), runner.travelOpts({ hover: true, arriveDistance: 0.4, timeoutMs: 8000 })).catch(() => {});
      else await walkTo(bot, target, 0, 5000);
    }
    await sleep(200);
  }
  runner.log(`didn't pick the shulker back up (it should be on the ground at ${target})`);
  return null;
}

// The bot ran out: look in the shulkers it CARRIES first. Put one down right here, take the blocks,
// pick it back up. No trip to the refill chest needed. Returns how many blocks it got.
async function unpackCarried (runner, need) {
  const bot = runner.bot;
  const urgent = new Set(Object.keys(runner.missing || {}).filter(n => need[n] > 0));
  let taken = 0;
  const tried = new Set();
  for (let round = 0; round < 4; round++) {
    if (runner.bot !== bot || !runner.wanted) break;
    let best = null;
    for (const it of bot.inventory.items().filter(i => isShulker(i.name))) {
      if (tried.has(it.slot)) continue;
      const inside = shulkerContents(it, bot.registry);
      if (!inside) continue;
      let score = 0;
      for (const n of Object.keys(inside)) if (need[n] > 0) score += Math.min(inside[n], need[n]) * (urgent.has(n) ? 100 : 1);
      if (score > 0 && (!best || score > best.score)) best = { it, score, inside };
    }
    if (!best) break;
    tried.add(best.it.slot);
    if (round === 0) runner.setStatus('unpacking a shulker');
    runner.log(`using a ${best.it.name} I carry: ${Object.entries(best.inside).filter(([n]) => need[n] > 0).slice(0, 5).map(([n, c]) => c + ' ' + n).join(', ')}`);
    const placed = await placeShulker(runner, [], best.it);
    if (!placed) break;

    let box = null;
    try { box = await openWithEmptyHand(bot, placed); } catch (e) { runner.log('could not open my shulker: ' + e.message); }
    let left = 0;
    if (box) {
      await sleep(300);
      for (const it of box.containerItems().sort((a, b) => urgent.has(b.name) - urgent.has(a.name))) {
        if (!(need[it.name] > 0)) continue;
        if (freeSlots(bot) < 1) {
          // full: swap a stack of junk (not needed by the build, not gear) into the shulker
          const junk = bot.inventory.items().find(i => !KEEP.test(i.name) && !(need[i.name] > 0));
          if (!junk) break;
          try { await box.deposit(junk.type, null, junk.count, junk.nbt); } catch (_) { break; }
        }
        const n = Math.min(it.count, need[it.name]);
        try { await box.withdraw(it.type, null, n); need[it.name] -= n; taken += n; } catch (_) { break; }
      }
      left = box.containerItems().length;
      box.close();
      await sleep(200);
    }
    const back = await breakAndPickUp(runner, placed);
    if (back && !left) { await bot.tossStack(back).catch(() => {}); runner.log('that shulker is empty now, dropped it'); }
    if (!Object.values(need).some(n => n > 0) || !urgent.size || [...urgent].every(n => countInv(bot, n) > 0)) break;
  }
  if (taken) runner.log(`took ${taken} blocks from my own shulkers`);
  runner.setStatus('building');
  return taken;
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

  if (bot.entity && bot.entity.position.distanceTo(chestPos) > 20000) {
    runner.log(`the refill chest is ${Math.round(bot.entity.position.distanceTo(chestPos))} blocks away (respawned at spawn?) - going home first`);
    return 0;
  }

  return withLock(s, async () => {
    if (runner.bot !== bot) return 0;
    runner.setStatus('refilling');
    runner.log(`refilling: need ${wanted.slice(0, 6).map(n => `${need[n]} ${n}`).join(', ')}${wanted.length > 6 ? '…' : ''}`);
    await travel(runner, chestPos);

    // didn't get there (flight/walk failed): don't try to open a chest 100 blocks away
    const away = bot.entity.position.distanceTo(chestPos.offset(0.5, 0.5, 0.5));
    if (away > 5) {
      runner._chestUnreachable = true;
      runner.log(`couldn't get to the refill chest, still ${Math.round(away)} blocks away`);
      runner.setStatus('building');
      return 0;
    }
    runner._chestUnreachable = false;
    const chest = bot.blockAt(chestPos);
    if (!chest || !/chest|barrel|shulker_box/.test(chest.name)) {
      runner.log(chest ? `no chest at ${chestPos} (there is ${chest.name}) — check the refill chest coords` : `couldn't get to the refill chest, still ${Math.round(bot.entity.position.distanceTo(chestPos))} blocks away`);
      return 0;
    }

    let taken = 0;
    const tried = new Set();
    // the blocks it's stuck on right now: fetch these first
    const urgent = new Set(Object.keys(runner.missing || {}).filter(n => need[n] > 0));
    if (urgent.size) runner.log(`stuck on: ${[...urgent].slice(0, 5).join(', ')}`);
    for (let round = 0; round < 6; round++) {
      if (runner.bot !== bot || !runner.wanted) break;
      if (!Object.values(need).some(n => n > 0)) break;
      // 1) pick the best shulker from the chest
      let win;
      try { win = await openWithEmptyHand(bot, chest); } catch (e) { runner.log('could not open the refill chest: ' + e.message); break; }
      await sleep(300);
      if (freeSlots(bot) < 4) await makeRoom(runner, win, need, urgent);
      if (freeSlots(bot) < 2) { win.close(); runner.log('inventory full and nothing I can put back (the chest may be full too)'); break; }
      // loose blocks in the chest: just take them
      for (const it of win.containerItems().sort((a, b) => urgent.has(b.name) - urgent.has(a.name))) {
        if (isShulker(it.name) || !(need[it.name] > 0)) continue;
        if (freeSlots(bot) < 1 && countInv(bot, it.name) % 64 === 0) break;
        const n = Math.min(it.count, need[it.name]);
        try { await win.withdraw(it.type, null, n); need[it.name] -= n; taken += n; } catch (_) { break; }
      }
      if (taken && round === 0) runner.log(`took ${taken} loose blocks from the chest`);
      if (!Object.values(need).some(n => n > 0)) { win.close(); break; }
      const shulkers = win.containerItems().filter(i => isShulker(i.name));
      let best = null;
      for (const it of shulkers) {
        const key = it.slot;
        if (tried.has(key)) continue;
        const inside = shulkerContents(it, bot.registry);
        let score = 0;
        if (inside === null) score = 0.5; // unknown: worth a look if nothing better
        else for (const n of Object.keys(inside)) if (need[n] > 0) score += Math.min(inside[n], need[n]) * (urgent.has(n) ? 100 : 1);
        if (score > 0 && (!best || score > best.score)) best = { it, score, inside };
      }
      if (!best) {
        win.close();
        if (taken > 0) { runner.log(shulkers.length ? 'no shulker has more of what I need' : 'no shulkers in the chest, going with the loose blocks'); break; }
        runner.log(shulkers.length ? 'no shulker in the chest has the blocks I need' : 'the refill chest has no shulkers in it');
        runner.alert('chest', shulkers.length ? `the refill chest has no shulkers with what ${runner.account.username} needs` : 'the refill chest is empty', { reason: 'Refill chest', detail: shulkers.length ? 'None of the shulkers have the blocks it needs. Add more shulkers.' : 'The refill chest is empty. Fill it with shulkers of blocks.', blocks: Object.keys(need).filter(n => need[n] > 0) });
        break;
      }
      tried.add(best.it.slot);
      runner.log(`chest: ${shulkers.length} shulker(s); taking the ${best.it.name}${best.inside ? ' with ' + Object.entries(best.inside).filter(([n]) => need[n] > 0).map(([n, c]) => c + ' ' + n).join(', ') : ' (contents unknown)'}`);
      const before = bot.inventory.items().filter(i => isShulker(i.name)).length;
      const slotsBefore = shulkerSlots(bot);
      try {
        await win.withdraw(best.it.type, null, 1, best.it.nbt);
      } catch (e) { runner.log('could not take a shulker: ' + e.message); win.close(); break; }
      win.close();
      await sleep(300);
      const shulkerItem = newShulker(bot, slotsBefore);
      runner.log(shulkerItem ? 'got the shulker' : 'the shulker did not arrive (the server may have refused the click)');
      if (!shulkerItem || bot.inventory.items().filter(i => isShulker(i.name)).length <= before) { runner.log('shulker did not arrive in inventory'); break; }

      // 2) put it down next to us (snow layers / grass are fine, they get replaced)
      const avoid = [chestPos, ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => chestPos.offset(x, 0, z)).filter(p => { const b = bot.blockAt(p); return b && /chest/.test(b.name); })];
      const placed = await placeShulker(runner, avoid, shulkerItem);
      if (!placed) { await returnShulker(runner, chest, shulkerItem); break; }
      const target = placed.position;
      runner.log(`placed the shulker at ${target}`);

      // 3) take what we need out of it
      let box;
      try { box = await openWithEmptyHand(bot, placed); } catch (e) { runner.log('could not open the shulker: ' + e.message); }
      if (box) {
        await sleep(300);
        for (const it of box.containerItems().sort((a, b) => urgent.has(b.name) - urgent.has(a.name))) {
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
      const back = await breakAndPickUp(runner, placed);

      // 5) drop it somewhere out of the way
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

  // thousands of blocks away (respawned at spawn after dying): /home first, the build loop does that
  if (bot.entity && bot.entity.position.distanceTo(chestPos) > 20000) {
    if (!runner._saidFarElytra) { runner._saidFarElytra = true; runner.log(`the elytra chest is ${Math.round(bot.entity.position.distanceTo(chestPos))} blocks away (respawned at spawn?) - going home first`); }
    return false;
  }
  runner._saidFarElytra = false;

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
      const away = Math.round(bot.entity.position.distanceTo(chestPos));
      runner.log(chest ? `no elytra chest at ${chestPos} (there is ${chest.name}) — check its coords` : `couldn't get to the elytra chest, still ${away} blocks away`);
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

module.exports = { travel, unpackCarried, breakAndPickUp, makeRoom, placeSpots, placeShulker, cellKind, refillFromChest, shulkerContents, isShulker, needsElytra, restockElytra, elytraLeft, currentElytra };
