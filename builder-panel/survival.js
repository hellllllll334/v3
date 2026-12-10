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

function attachSurvival (runner, bot) {
  const s = runner.s;
  let eating = false, warnedNoFood = 0, totemBusy = false, warnedTotem = false, nextEat = 0;

  async function maybeEat () {
    if (s.autoEat === false || eating || !bot.entity || Date.now() < nextEat) return;
    if (bot._controlFly) return; // not mid-flight
    const below = Number(s.eatBelow) || 14;
    const lowHealth = bot.health != null && bot.health <= 10 && bot.food < 20;
    if (!(bot.food != null && bot.food < below) && !lowHealth) return;
    const food = pickFood(bot, lowHealth);
    if (!food) {
      if (Date.now() - warnedNoFood > 120000) { warnedNoFood = Date.now(); runner.log(`hungry (${bot.food}/20) but has no safe food`); runner.alert('nofood', `${runner.account.username} is hungry (${bot.food}/20) and has no food`); }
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
      runner.log('totem used!'); runner.alert('totem', `${runner.account.username} just used a totem`); setTimeout(keepTotem, 100);
    }
  });
  bot.on('health', () => { maybeEat().catch(() => {}); });
  const timer = setInterval(() => { maybeEat().catch(() => {}); keepTotem().catch(() => {}); }, 3000);
  bot.once('end', () => clearInterval(timer));
  return { maybeEat, keepTotem, isEating: () => eating };
}

module.exports = { attachSurvival, pickFood, BAD_FOOD };
