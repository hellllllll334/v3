// Keep bots alive on 6b6t: eat when hungry, keep a totem in the off-hand.
const sleep = ms => new Promise(r => setTimeout(r, ms));

// never eat these: teleporting, poisonous, or just bad
const BAD_FOOD = new Set(['chorus_fruit', 'rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'raw_chicken', 'chicken']);
// prefer these first (best value)
const GOOD_FIRST = ['enchanted_golden_apple', 'golden_carrot', 'golden_apple', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_salmon', 'baked_potato', 'cooked_chicken', 'cooked_cod', 'rabbit_stew', 'bread', 'cooked_rabbit', 'mushroom_stew', 'beetroot_soup', 'pumpkin_pie', 'apple', 'carrot', 'melon_slice', 'sweet_berries', 'glow_berries', 'cookie', 'dried_kelp', 'potato', 'beetroot'];

function pickFood (bot, lowHealth) {
  const foods = bot.registry.foodsByName || {};
  const have = bot.inventory.items().filter(i => foods[i.name] && !BAD_FOOD.has(i.name));
  if (!have.length) return null;
  // golden apples only when health is low - they're precious
  const usable = have.filter(i => lowHealth || !/golden_apple/.test(i.name));
  const list = usable.length ? usable : (lowHealth ? have : []);
  if (!list.length) return null;
  const rank = n => { const i = GOOD_FIRST.indexOf(n); return i < 0 ? 99 : i; };
  const score = i => (foods[i.name].foodPoints || 0) + (foods[i.name].saturation || 0);
  return list.sort((a, b) => (lowHealth && /golden_apple/.test(a.name) ? -100 : rank(a.name)) - (lowHealth && /golden_apple/.test(b.name) ? -100 : rank(b.name)) || score(b) - score(a))[0];
}

// mobs that attack you (neutral ones like endermen, piglins, wolves are left alone)
const HOSTILE = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'wither_skeleton', 'spider', 'cave_spider',
  'creeper', 'witch', 'pillager', 'vindicator', 'evoker', 'vex', 'ravager', 'slime', 'magma_cube', 'phantom', 'silverfish', 'endermite',
  'blaze', 'ghast', 'hoglin', 'zoglin', 'piglin_brute', 'guardian', 'elder_guardian', 'breeze', 'shulker', 'creaking']);
// best weapon first: [name, swing cooldown ms]
const WEAPONS = [['netherite_sword', 625], ['diamond_sword', 625], ['iron_sword', 625], ['netherite_axe', 1000], ['diamond_axe', 1000],
  ['stone_sword', 625], ['iron_axe', 1100], ['golden_sword', 625], ['wooden_sword', 625], ['stone_axe', 1250], ['mace', 1700]];

function bestWeapon (bot) {
  for (const [name, cd] of WEAPONS) {
    const it = bot.inventory.items().find(i => i.name === name);
    if (it) return { item: it, cooldown: cd };
  }
  return { item: null, cooldown: 300 };
}

function nearestHostile (bot, range, ignore) {
  const me = bot.entity.position;
  const now = Date.now();
  return bot.nearestEntity(e => e !== bot.entity && HOSTILE.has(e.name) && e.position.distanceTo(me) <= range && !((ignore && ignore.get(e.id)) > now));
}

const eyeDist = (bot, e) => bot.entity.position.offset(0, 1.62, 0).distanceTo(e.position.offset(0, Math.min(1.4, (e.height || 1.8) * 0.75), 0));

function attachSurvival (runner, bot) {
  const s = runner.s;
  let eating = false, warnedNoFood = 0, totemBusy = false, warnedTotem = false, nextEat = 0, fighting = false;

  const ignore = new Map(); // mobs we couldn't kill: leave them alone for a minute
  const hits = new Map();
  async function defend () {
    if (s.autoDefend === false || fighting || eating || !bot.entity || bot._controlFly) return;
    const range = Number(s.defendRange) || 4;
    // only fight what we can actually hit; a mob further out doesn't stop the building
    const target = nearestHostile(bot, range, ignore);
    if (!target || eyeDist(bot, target) > 3.2) return;
    fighting = true;
    runner.fighting = true;
    try {
      const w = bestWeapon(bot);
      if (w.item && (!bot.heldItem || bot.heldItem.name !== w.item.name)) await bot.equip(w.item, 'hand').catch(() => {});
      await bot.lookAt(target.position.offset(0, Math.min(1.4, (target.height || 1.8) * 0.75), 0), true).catch(() => {});
      if (bot.entities[target.id] && eyeDist(bot, target) <= 3.2) {
        bot.attack(target);
        const n = (hits.get(target.id) || 0) + 1;
        hits.set(target.id, n);
        if (n === 1) runner.log(`fighting a ${target.name}`);
        if (n >= 12) { // not dying: maybe we can't really hurt it
          ignore.set(target.id, Date.now() + 60000);
          runner.log(`can't seem to kill that ${target.name} after ${n} hits, ignoring it for a minute`);
        }
        await sleep(w.cooldown);
      }
    } catch (_) {}
    fighting = false;
    runner.fighting = false;
  }
  bot.on('entityGone', e => {
    const n = hits.get(e.id);
    if (n) { hits.delete(e.id); if (HOSTILE.has(e.name)) runner.log(`killed a ${e.name} (${n} hits)`); }
  });

  async function maybeEat () {
    if (s.autoEat === false || eating || !bot.entity || Date.now() < nextEat) return;
    if (bot._controlFly) return; // not mid-flight
    const below = Number(s.eatBelow) || 14;
    const lowHealth = bot.health != null && bot.health <= 10 && bot.food < 20;
    if (!(bot.food != null && bot.food < below) && !lowHealth) return;
    const food = pickFood(bot, lowHealth);
    if (!food) {
      if (Date.now() - warnedNoFood > 120000) { warnedNoFood = Date.now(); runner.log(`hungry (${bot.food}/20) but has no safe food`); runner.alert('nofood', `${runner.account.username} is hungry (${bot.food}/20) and has no food`, { detail: `Hunger **${bot.food}/20** and nothing safe to eat. Give it bread, steak or golden carrots.` }); }
      return;
    }
    eating = true;
    const before = bot.food;
    try {
      await bot.equip(food, 'hand');
      await Promise.race([bot.consume(), sleep(5000)]);
      await sleep(300);
      if (bot.food > before) runner.log(`ate ${food.name} (hunger ${before} → ${bot.food})`);
      else { runner.log(`tried to eat ${food.name}, hunger still ${bot.food} - trying again in 30s`); nextEat = Date.now() + 30000; }
    } catch (e) {
      runner.log(`could not eat (${e.message}) - trying again in 30s`);
      nextEat = Date.now() + 30000;
    } finally {
      try { bot.deactivateItem(); } catch (_) {}
      eating = false;
    }
  }

  async function keepTotem () {
    if (s.autoTotem === false || totemBusy || !bot.entity) return;
    const off = bot.inventory.slots[45];
    if (off && off.name === 'totem_of_undying') return;
    const totem = bot.inventory.items().find(i => i.name === 'totem_of_undying');
    if (!totem) {
      if (!warnedTotem && off == null) { warnedTotem = true; }
      return;
    }
    totemBusy = true;
    try {
      await bot.equip(totem, 'off-hand');
      runner.log('totem in the off-hand');
    } catch (e) { runner.log('could not hold the totem: ' + e.message); }
    totemBusy = false;
  }

  // a totem popped (entity status 35 on ourselves): put the next one in straight away
  bot._client.on('entity_status', p => {
    if (bot.entity && p.entityId === bot.entity.id && p.entityStatus === 35) {
      runner.log('totem used!'); { const left = bot.inventory.items().filter(i => i.name === 'totem_of_undying').reduce((n, i) => n + i.count, 0); runner.alert('totem', `${runner.account.username} just used a totem`, { detail: left ? `${left} totem${left > 1 ? 's' : ''} left in its inventory.` : '**No totems left!** Give it more.' }); } setTimeout(keepTotem, 100);
    }
  });
  bot.on('health', () => { maybeEat().catch(() => {}); });
  const timer = setInterval(() => { maybeEat().catch(() => {}); keepTotem().catch(() => {}); }, 3000);
  const guard = setInterval(() => { defend().catch(() => {}); }, 250);
  bot.once('end', () => { clearInterval(timer); clearInterval(guard); });
  return { maybeEat, keepTotem, defend, isEating: () => eating, isFighting: () => fighting };
}

module.exports = { attachSurvival, pickFood, BAD_FOOD, HOSTILE, bestWeapon };
