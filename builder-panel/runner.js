// One builder bot: connects, logs in, builds its share of the schematic, reconnects.
const { EventEmitter } = require('events');
const mineflayer = require('mineflayer');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { controlFlyTo, hover, stopControl, goTo } = require('./elytra');
const { refillFromChest, unpackCarried, needsElytra, restockElytra } = require('./refill');
const R = require('./rules');
const G = require('./joinguard');
const { fixEntityAction } = require('./protofix');
const { attachSurvival } = require('./survival');
// clicking these opens a menu instead of placing against them
const INTERACT = /chest|barrel|shulker_box|crafting_table|furnace|smoker|anvil|_door$|_trapdoor$|_fence_gate$|_button$|lever|_bed$|enchanting_table|hopper|dispenser|dropper|loom|stonecutter|grindstone|smithing_table|cartography_table|brewing_stand|beacon|lectern|note_block|repeater|comparator|daylight_detector|_sign$|bell|cake|composter|cauldron|respawn_anchor|crafter/;
const MC_YAW = deg => (180 - deg) * Math.PI / 180;

const VERIFY_URL = /https?:\/\/(?:verify\.[A-Za-z0-9.-]+|[A-Za-z0-9.-]+\/verify)[^\s"'<>]*/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FACES = [
  new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)
];
const REPLACEABLE = new Set(['air', 'cave_air', 'void_air', 'water', 'lava', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'snow', 'dead_bush', 'vine', 'seagrass', 'tall_seagrass', 'fire']);

class BotRunner extends EventEmitter {
  constructor (account, settings, job) {
    super();
    this.account = account;       // { username, password, auth }
    this.s = settings;            // shared panel settings
    this.job = job;               // { blocks: [{pos, name}] } in world coords
    this.status = 'stopped';
    this.placed = 0;
    this.skipped = 0;
    this.missing = {};
    this.lines = [];
    this.wanted = false;
    this.bot = null;
    this.done = false;
    this.verifyUrl = null;
    this.failures = 0;
    this.failsOnServer = 0;
    this.silentHolds = 0;
    this.serverIndex = 0;
    this.timer = null;
  }

  servers () {
    const list = String(this.s.host || '').split(',').map(x => x.trim()).filter(Boolean).map(h => {
      const m = /^(.+?)(?::(\d{1,5}))?$/.exec(h);
      return { host: m[1], port: Number(m[2] || this.s.port || 25565) };
    });
    return list.length ? list : [{ host: '6b6t.org', port: 25565 }];
  }

  log (msg) {
    const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
    this.lines.push(line);
    if (this.lines.length > 300) this.lines.shift();
    this.emit('log', `${this.account.username}: ${msg}`);
  }

  setStatus (s) { this.status = s; }

  // Discord alert (the panel decides whether it's switched on and holds back repeats)
  // extra: { detail, link, reason, blocks } - shown nicely in Discord
  alert (kind, text, extra = {}) { this.emit('alert', kind, text, this.account.username, extra); }

  // "Bring bots to me" button: fly/walk to the player (position from the Meteor addon)
  requestComeTo (p) {
    const bot = this.bot;
    if (!bot || !bot.entity) return false;
    const myDim = String(bot.game && bot.game.dimension || '').replace(/^minecraft:/, '').replace(/^the_/, '');
    if (p.dim && myDim && p.dim !== myDim) { this.log(`can't come to you: you're in the ${p.dim}, I'm in the ${myDim}`); return false; }
    this._comeTo = { x: p.x, y: p.y, z: p.z };
    if (!this._building) this.comeNow().catch(e => this.log('come to you: ' + e.message)); // not in the build loop: go straight away
    return true;
  }

  async comeNow () {
    const c = this._comeTo; this._comeTo = null;
    if (!c || !this.bot) return;
    const { Vec3 } = require('vec3');
    const { travel } = require('./refill');
    const target = new Vec3(c.x, c.y, c.z);
    // you might be in the air: aim for the first solid block under you
    let ground = target.clone();
    for (let i = 0; i < 64; i++) {
      const b = this.bot.blockAt(ground.offset(0, -1, 0));
      if (!b || b.boundingBox === 'block') break;
      ground = ground.offset(0, -1, 0);
    }
    const before = this.status;
    this.setStatus('coming to you');
    this.log(`coming to you at ${c.x} ${c.y} ${c.z} (${Math.round(this.bot.entity.position.distanceTo(target))}m away)`);
    try { await travel(this, ground); } catch (e) { this.log('got as close as I could: ' + e.message); }
    const d = this.bot && this.bot.entity ? Math.round(this.bot.entity.position.distanceTo(target)) : '?';
    this.log(`here (${d}m from you)` + (this._building ? ', waiting 20s then back to building' : ''));
    if (this._building) { await sleep(20000); this.setStatus('building'); }
    else this.setStatus(this.done ? 'done' : before);
  }

  // "Restock" button: go to the chests now, not only when something runs out
  requestRestock () {
    if (!this.bot) { this.log('not connected - press Start first'); return false; }
    if (!this.s.refillEnabled && !this.s.elytraRestockEnabled) { this.log('turn on the refill chest and/or elytra chest in Settings first'); return false; }
    this._restockNow = true;
    this.log('restock requested');
    return true;
  }

  say (text) {
    if (!this.bot || !text) return false;
    this.bot.chat(String(text).slice(0, 256));
    this.log('you said: ' + text);
    return true;
  }

  info () {
    const b = this.bot && this.bot.entity;
    return {
      username: this.account.username,
      status: this.status,
      placed: this.placed,
      skipped: this.skipped,
      wrongWay: this.wrongWay || 0,
      total: this.job ? this.job.blocks.length : 0,
      done: this.job && this.left != null ? this.job.blocks.length - this.left : this.placed,
      missing: this.missing,
      pos: b ? b.position.floored().toString() : null,
      health: this.bot && this.bot.health != null ? Math.round(this.bot.health) : null,
      flying: !!(this.bot && this.bot._controlFly),
      verifyUrl: this.verifyUrl || null,
      lines: this.lines.slice(-80)
    };
  }

  start () {
    if (this.wanted) return;
    this.wanted = true;
    this.done = false;
    this.failures = 0;
    this.silentHolds = 0;
    clearTimeout(this.timer);
    this.connect();
  }

  stop () {
    this.wanted = false;
    clearTimeout(this.timer);
    this.setStatus('stopped');
    if (this.bot) {
      try { stopControl(this.bot); } catch (_) {}
      try { this.bot.quit(); } catch (_) {}
    }
  }

  connect () {
    if (!this.wanted) return;
    this.setStatus('connecting');
    const list = this.servers();
    const server = list[this.serverIndex % list.length];
    this.log(`connecting to ${server.host}${server.port === 25565 ? '' : ':' + server.port} (${this.s.version})`);
    const conn = { startedAt: Date.now(), everSpawned: false, errorCode: null };
    this.lastKick = null;
    this.authed = !this.account.password;
    this.onMain = false;
    this.joinCooldownUntil = 0;
    const opts = {
      host: server.host,
      port: server.port,
      username: this.account.username,
      version: this.s.version,
      auth: this.account.auth === 'microsoft' ? 'microsoft' : 'offline',
      checkTimeoutInterval: 60000
    };
    if (opts.auth === 'microsoft') {
      opts.profilesFolder = this.s.profilesFolder; // remembers the Microsoft login
      opts.onMsaCode = d => this.log(`Microsoft login: go to ${d.verification_uri} and enter code ${d.user_code}`);
    }
    let bot;
    try { bot = mineflayer.createBot(opts); } catch (e) { this.log('connect failed: ' + e.message); return this.retry({ waitMs: 10000, why: 'connect failed' }); }
    this.bot = bot;
    fixEntityAction(bot, this.s.version); // 1.21.6+: send elytra/sprint commands mineflayer gets wrong
    bot.loadPlugin(pathfinder);
    bot.once('spawn', () => { this.survival = attachSurvival(this, bot); });

    let loggedIn = !this.account.password;
    bot.on('messagestr', (msg) => {
      const text = String(msg);
      // only server messages that matter to the bot (login, verification, waits, joining) - not player chat
      if (text.trim() && (this.s.showChat || (!/^\s*(\[[^\]]*\]\s*)*[A-Za-z0-9_]{2,16}\s*[»:>]/.test(text) && /login|register|verif|cooldown|wait|portal|worker|queue|teleport|kick|ban|password|captcha|human|server|restart|full|limit|connect|spawn|death|died|slain|killed|inventory/i.test(text)))) {
        this.log('server: ' + text.slice(0, 200));
      }
      const v = text.match(VERIFY_URL);
      if (v && v[0] !== this.verifyUrl) {
        this.verifyUrl = v[0];
        this.log('verification needed: open the link in the panel and complete it yourself');
        this.emit('verify', v[0]);
      }
      if (G.LOGGED_IN.test(text)) this.authed = true;
      if (/now playing on worker-\d+/i.test(text)) { this.onMain = true; bot.emit('onMain'); }
      const cd = G.JOIN_COOLDOWN.exec(text);
      if (cd) this.joinCooldownUntil = Date.now() + Number(cd[1]) * 1000 + 500;
      if (!this.account.password || loggedIn) return;
      if (/\/register/i.test(text)) { bot.chat(`/register ${this.account.password} ${this.account.password}`); }
      else if (/\/login/i.test(text)) { bot.chat(`/login ${this.account.password}`); loggedIn = true; }
    });

    bot.once('spawn', async () => {
      conn.everSpawned = true;
      this.log('joined');
      this.verifyUrl = null;
      const mv = new Movements(bot);
      mv.canDig = false;
      mv.allow1by1towers = false;
      bot.pathfinder.setMovements(mv);
      // wait for the login to be confirmed (cracked accounts with a password)
      if (!this.authed) {
        this.setStatus('logging in');
        for (let t = 0; t < 40 && !this.authed && bot === this.bot; t++) await sleep(500);
        if (!this.authed) this.log('login not confirmed after 20s, trying the portal anyway');
      }
      const wait = Number(this.s.joinWaitMs) || 10000;
      this.setStatus('waiting after login');
      this.log(`waiting ${Math.round(wait / 1000)}s after login`);
      await sleep(wait);
      if (this.joinCooldownUntil > Date.now()) {
        const ms = this.joinCooldownUntil - Date.now();
        this.setStatus('join cooldown');
        this.log(`join cooldown: waiting ${Math.ceil(ms / 1000)}s`);
        await sleep(ms);
      }
      if (bot !== this.bot || !this.wanted) return;
      const through = await this.walkPortals(bot).catch(e => { this.log('portal walk error: ' + e.message); return false; });
      if (!through) { this.log('could not get through the portals, reconnecting'); try { bot.quit(); } catch (_) {} return; }
      this.failures = 0; this.failsOnServer = 0; this.silentHolds = 0; // made it in
      this._building = true;
      this.run().catch(e => {
        this.log('build error: ' + e.message);
        if (bot === this.bot) try { bot.quit(); } catch (_) {}
      }).finally(() => { if (bot === this.bot || !this.bot) this._building = false; });
    });

    bot.on('kicked', r => {
      const k = G.kickText(r);
      this.lastKick = { ...G.classifyKick(k), text: k.text };
      this.log('kicked: ' + k.text.replace(/\s+/g, ' ').slice(0, 300));
    });
    bot.on('error', e => {
      conn.errorCode = e.code || conn.errorCode;
      if (opts.auth === 'microsoft' && /fetch failed|ENOTFOUND|auth/i.test(e.message)) this.log('premium sign-in failed: ' + e.message + ' (check your internet, then press Start)');
      else this.log('error: ' + e.message);
    });
    bot.on('death', () => { this.log('died'); this.alert('death', `${this.account.username} died at ${bot.entity ? bot.entity.position.floored() : '?'}`, { detail: 'It respawns and carries on, but its items may be on the ground there.' }); });
    bot.on('elytraNote', m => this.log(m));
    bot.on('end', (why) => {
      if (bot !== this.bot) return;
      this.log('disconnected' + (why ? ` (${why})` : ''));
      this.bot = null;
      if (this.done) { this.setStatus('done'); return; }
      if (!this.wanted) return;
      const d = G.decide(this.lastKick, {
        failures: this.failures, everSpawned: conn.everSpawned, heldMs: Date.now() - conn.startedAt,
        silentHolds: this.silentHolds, errorCode: conn.errorCode
      });
      if (d.silentHold) this.silentHolds++;
      if (d.stop) {
        // don't keep reconnecting: 6b6t makes the next wait longer each time
        this.wanted = false;
        this.setStatus(d.status);
        for (const l of d.lines || [d.why]) this.log(l);
        if (d.link) { this.verifyUrl = d.link; this.emit('verify', d.link); this.alert('verify', `${this.account.username} needs verifying: ${d.link}`, { link: d.link }); }
        else this.alert('stopped', `${this.account.username} stopped: ${d.status}. ${(d.lines || []).join(' ')}`.trim(), { reason: d.status, detail: (d.lines || []).join('\n') });
        return;
      }
      if (d.status) this.cooldownStatus = d.status;
      this.retry(d);
    });
  }

  retry (d = {}) {
    if (!this.wanted || this.done) return;
    this.failures++;
    this.failsOnServer++;
    if (this.failures >= G.MAX_FAILURES) {
      this.wanted = false;
      this.setStatus('gave up');
      this.alert('stopped', `${this.account.username} gave up after ${this.failures} failed joins (last: ${d.why || 'unknown'})`, { reason: `gave up after ${this.failures} failed joins`, detail: `Last problem: ${d.why || 'unknown'}\nCheck your internet, then press Start again.` });
      this.log(`tried ${this.failures} times in a row without getting in (last: ${d.why || 'unknown'}). Check your internet, then press Start later.`);
      return;
    }
    const list = this.servers();
    let note = '';
    if ((d.rotate === true || (d.rotate !== false && this.failsOnServer >= 2)) && list.length > 1) {
      const cur = list[this.serverIndex % list.length].host.toLowerCase();
      const want = (d.prefer || []).map(h => String(h).toLowerCase()).filter(h => h !== cur);
      const hit = list.findIndex(sv => want.includes(sv.host.toLowerCase()));
      this.serverIndex = hit >= 0 ? hit : this.serverIndex + 1;
      this.failsOnServer = 0;
      note = ` via ${list[this.serverIndex % list.length].host}`;
    }
    const ms = d.waitMs != null ? d.waitMs : 20000;
    this.setStatus(d.status || `reconnecting in ${Math.round(ms / 1000)}s`);
    this.log(`${d.why || 'disconnected'}. Reconnecting in ${Math.round(ms / 1000)}s${note}`);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), ms);
  }

  // ---------------- join: walk through the spawn portals ----------------
  // walk forward until the dimension changes, as many times as portalWalks says
  async walkPortals (bot) {
    const premium = this.account.auth === 'microsoft';
    const n = Number(premium ? this.s.portalWalksPremium : this.s.portalWalks) || 0;
    const timeoutMs = (Number(this.s.portalTimeoutSec) || 30) * 1000;
    for (let i = 1; i <= n; i++) {
      if (bot !== this.bot || !this.wanted) return false;
      if (this.onMain) { this.log('already on the main server'); break; }
      this.setStatus(`portal ${i}/${n}`);
      const from = bot.game.dimension;
      this.log(`portal ${i}/${n}: walking forward (in ${from})`);
      const changed = await new Promise(resolve => {
        let finished = false;
        const done = (v) => {
          if (finished) return; finished = true;
          clearTimeout(timer); clearInterval(poll);
          bot.removeListener('respawn', onRespawn);
          bot.removeListener('login', onRespawn);
          bot.removeListener('onMain', onRespawn);
          bot.removeListener('end', onEnd);
          resolve(v);
        };
        const onRespawn = () => done(true);
        const onEnd = () => done(false);
        const timer = setTimeout(() => done(false), timeoutMs);
        const portalId = bot.registry.blocksByName.nether_portal && bot.registry.blocksByName.nether_portal.id;
        const portal = portalId != null ? bot.findBlock({ matching: portalId, maxDistance: 32 }) : null;
        let poll;
        if (portal) {
          this.log(`portal ${i}/${n}: found a portal ${Math.round(portal.position.distanceTo(bot.entity.position))}m away, walking into it`);
          bot.pathfinder.setGoal(new goals.GoalBlock(portal.position.x, portal.position.y, portal.position.z));
          // fall back to holding W if the pathfinder gives up
          poll = setInterval(() => { if (bot.entity && !bot.pathfinder.isMoving()) bot.setControlState('forward', true); }, 1000);
        } else {
          // keep W held (a respawn or teleport can release it)
          poll = setInterval(() => { if (bot.entity) bot.setControlState('forward', true); }, 250);
          bot.setControlState('forward', true);
        }
        bot.on('respawn', onRespawn);
        bot.on('login', onRespawn); // 6b6t's proxy moves you to another server with a fresh login
        bot.on('onMain', onRespawn);
        bot.once('end', onEnd);
      });
      try { bot.pathfinder.setGoal(null); bot.clearControlStates(); } catch (_) {}
      if (!changed) {
        if (this.onMain) break; // the message came, the dimension just didn't change
        this.log(`portal ${i}/${n}: no dimension change after ${timeoutMs / 1000}s`);
        return false;
      }
      this.log(this.onMain ? `portal ${i}/${n}: on the main server` : `portal ${i}/${n}: through (now in ${bot.game.dimension})`);
      try { await Promise.race([bot.waitForChunksToLoad(), sleep(10000)]); } catch (_) {}
      await sleep(1500);
    }
    // give the new server a moment, then make sure chunks are there
    if (n) {
      await sleep(2000);
      try { await Promise.race([bot.waitForChunksToLoad(), sleep(10000)]); } catch (_) {}
      this.log(`through the portals${this.onMain ? ', on the main server' : ''} (${bot.game.dimension})`);
    }
    return true;
  }

  // ---------------- building ----------------
  travelOpts (extra = {}) {
    return {
      mode: this.s.travelMode,
      speed: Number(this.s.speed) || 1.0,
      verticalSpeed: Number(this.s.verticalSpeed) || 0.5,
      climbSpeed: Number(this.s.climbSpeed) || 0.3,
      minDistance: Number(this.s.minFlyDistance) || 40,
      requireGlide: this.s.requireGlide !== false,
      ...extra
    };
  }

  // straight from chunk data, no Block objects: fast enough for millions of checks
  stateNameAt (pos) {
    if (!this.bot.world.getColumnAt(pos)) return null; // chunk not loaded
    const id = this.bot.world.getBlockStateId(pos);
    const st = this.bot.registry.blocksByStateId[id];
    return st ? st.name : null;
  }

  isDone (b) {
    return this.stateNameAt(b.pos) === b.name;
  }

  // what's left, sorted bottom-up. A full re-check runs at most every 15s so big builds don't freeze.
  refreshPending (force) {
    const now = Date.now();
    if (!force && this._pending && now - this._pendingAt < 15000) return this._pending;
    if (!this._sorted) this._sorted = [...this.job.blocks].sort((a, c) => a.pos.y - c.pos.y);
    const pending = [];
    let unloaded = 0;
    for (const b of this._sorted) {
      if (b._skip) continue;
      const n = this.stateNameAt(b.pos);
      if (n === b.name) continue;
      if (n === null) unloaded++;
      pending.push(b);
    }
    // layer index: [{ y, start, end }]
    const layers = [];
    for (let i = 0; i < pending.length; i++) {
      const y = pending[i].pos.y;
      if (!layers.length || layers[layers.length - 1].y !== y) layers.push({ y, start: i, end: i + 1 });
      else layers[layers.length - 1].end = i + 1;
    }
    this._pending = pending;
    this._layers = layers;
    this._pendingAt = now;
    this._placedAtRefresh = this.placed;
    this._unloaded = unloaded;
    return pending;
  }

  remaining () {
    return this.refreshPending(true);
  }

  // the k blocks closest to a point
  nearest (list, p, k) {
    if (list.length <= k) return [...list].sort((a, c) => a.pos.distanceSquared(p) - c.pos.distanceSquared(p));
    const d = list.map(b => [b.pos.distanceSquared(p), b]);
    d.sort((a, c) => a[0] - c[0]);
    return d.slice(0, k).map(x => x[1]);
  }

  hasItem (name) {
    const want = R.itemFor(name);
    return this.bot.inventory.items().some(i => i.name === want);
  }

  async ensureItem (name) {
    if (this.hasItem(name)) return true;
    const item = R.itemFor(name);
    if (this.bot.game.gameMode === 'creative' && this.bot.registry.itemsByName[item]) {
      const Item = require('prismarine-item')(this.bot.registry);
      await this.bot.creative.setInventorySlot(36, new Item(this.bot.registry.itemsByName[item].id, 64));
      await sleep(100);
      return true;
    }
    return false;
  }

  // which block face to click, and which way to look, so the block lands facing the right way
  placementFor (b) {
    const bot = this.bot;
    const props = b.props || {};
    const click = R.clickFor(b.name, props);
    if (!click) return null;
    const kind = R.kindOf(b.name, props);
    const want = click.face;
    const faces = [want];
    if (kind === 'pillar') faces.push(R.OPP[want]);
    let half = null;
    if (kind === 'stairs' || kind === 'trapdoor') half = props.half === 'top' ? 'top' : 'bottom';
    if (kind === 'slab' && props.type !== 'double') half = props.type === 'top' ? 'top' : 'bottom';
    if (half) for (const f of ['north', 'south', 'east', 'west']) faces.push(f); // side click, high or low on the face
    if (kind === 'plain' && !R.supportOf(b.name, props)) for (const f of Object.keys(R.DIRS)) if (!faces.includes(f)) faces.push(f);
    if (kind === 'slab' && props.type === 'double') for (const f of Object.keys(R.DIRS)) if (!faces.includes(f)) faces.push(f);

    for (const f of faces) {
      const d = R.DIRS[f];
      const dir = new Vec3(d[0], d[1], d[2]);
      const ref = bot.blockAt(b.pos.minus(dir));
      if (!ref || ref.boundingBox !== 'block' || REPLACEABLE.has(ref.name) || INTERACT.test(ref.name)) continue;
      // where on the clicked face to aim
      let dx = 0.5 + dir.x * 0.5, dy = 0.5 + dir.y * 0.5, dz = 0.5 + dir.z * 0.5;
      if (dir.y === 0 && half) dy = half === 'top' ? 0.85 : 0.15;
      return {
        ref,
        face: dir,
        delta: new Vec3(dx, dy, dz),
        yaw: click.yaw != null ? MC_YAW(click.yaw) : null,
        pitch: click.pitch != null ? -click.pitch * Math.PI / 180 : null,
        then: click.then || []
      };
    }
    return null;
  }

  referenceFor (pos) { // kept for anything that only has a position
    const b = this.job.blocks.find(x => x.pos.equals(pos));
    return b ? this.placementFor(b) : null;
  }

  insideBot (pos) {
    const p = this.bot.entity.position;
    return pos.x + 1 > p.x - 0.3 && pos.x < p.x + 0.3 &&
           pos.z + 1 > p.z - 0.3 && pos.z < p.z + 0.3 &&
           pos.y + 1 > p.y && pos.y < p.y + 1.8;
  }

  inReach (pos) {
    const eye = this.bot.entity.position.offset(0, 1.62, 0);
    return eye.distanceTo(pos.offset(0.5, 0.5, 0.5)) <= (Number(this.s.reach) || 4.5);
  }

  async placeOne (b) {
    const bot = this.bot;
    const cur = bot.blockAt(b.pos);
    if (!cur) return false;
    if (cur.name === b.name) return true;
    if (!REPLACEABLE.has(cur.name)) { b._skip = true; this.skipped++; this.log(`skip ${b.pos}: ${cur.name} is in the way`); return false; }
    const r = this.placementFor(b);
    if (!r || this.insideBot(b.pos)) return false;
    if (!(await this.ensureItem(b.name))) {
      const it = R.itemFor(b.name);
      this.missing[it] = (this.missing[it] || 0) + 1;
      return false;
    }
    // wait while fighting a mob, then hold the block again
    for (let t = 0; t < 200 && this.fighting; t++) await sleep(100);
    const itemName = R.itemFor(b.name);
    const item = bot.inventory.items().find(i => i.name === itemName);
    if (!item) return false;
    await bot.equip(item, 'hand');
    try {
      if (r.yaw != null) {
        // face the way the block needs to point, then click without turning
        await bot.look(r.yaw, r.pitch || 0, true);
        await bot.waitForTicks(1);
        await Promise.race([bot._genericPlace(r.ref, r.face, { delta: r.delta, forceLook: 'ignore', swingArm: 'right' }), sleep(2500)]);
      } else {
        await bot.lookAt(r.ref.position.plus(r.delta), true);
        await Promise.race([bot._genericPlace(r.ref, r.face, { delta: r.delta, forceLook: 'ignore', swingArm: 'right' }), sleep(2500)]);
      }
      // wait for the server to confirm the block
      for (let t = 0; t < 10 && !this.isDone(b); t++) await bot.waitForTicks(1);
      if (this.isDone(b)) {
        if (r.then.includes('again')) { // double slab: place a second slab into it
          await Promise.race([bot._genericPlace(r.ref, r.face, { delta: r.delta, forceLook: 'ignore' }), sleep(1500)]);
          await bot.waitForTicks(3);
        }
        if (r.then.includes('toggle')) { // open door / trapdoor / gate
          await bot.activateBlock(bot.blockAt(b.pos)).catch(() => {});
          await bot.waitForTicks(3);
        }
      }
    } catch (_) { /* checked below */ }
    await bot.waitForTicks(1);
    const ok = this.isDone(b);
    if (ok) {
      this.placed++;
      this.emit('progress');
      const now = bot.blockAt(b.pos);
      const actual = { name: now.name, props: now.getProperties ? Object.fromEntries(Object.entries(now.getProperties()).map(([k, v]) => [k, String(v)])) : {} };
      if (!R.same({ name: b.name, props: b.props || {} }, actual)) {
        this.wrongWay = (this.wrongWay || 0) + 1;
        if (this.wrongWay <= 5) this.log(`${b.name} at ${b.pos} landed facing the wrong way`);
      }
    }
    const delay = Number(this.s.placeDelayMs) || 0;
    if (delay) await sleep(delay);
    return ok;
  }

  // a free place to hover that can reach the block and isn't where another block still has to go
  hoverSpotFor (b, pending) {
    const reach = (Number(this.s.reach) || 4.5) - 0.4;
    const busy = new Set(pending.map(p => p.pos.toString()));
    const free = v => {
      const blk = this.bot.blockAt(v);
      // truly open (air, grass...): not snow layers or water, which a flying bot can't sit in
      return (!blk || blk.boundingBox === 'empty') && !/water|lava/.test(blk ? blk.name : '') && !busy.has(v.toString());
    };
    const me = this.bot.entity.position;
    const spots = [];
    for (let dy = 1; dy <= 3; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const feet = b.pos.offset(dx, dy, dz);
          if (!free(feet) || !free(feet.offset(0, 1, 0))) continue;
          const spot = feet.offset(0.5, 0, 0.5);
          if (spot.offset(0, 1.62, 0).distanceTo(b.pos.offset(0.5, 0.5, 0.5)) > reach) continue;
          const under = this.bot.blockAt(feet.offset(0, -1, 0));
          spot.stand = !!(under && under.boundingBox === 'block' && !REPLACEABLE.has(under.name) && !busy.has(feet.offset(0, -1, 0).toString()));
          spots.push(spot);
        }
      }
    }
    // standing spots first (6b6t closes a glide that hovers still), then the closest
    const cost = v => v.distanceTo(me) + Math.abs(v.y - b.pos.y - 2) * 2 - (v.stand ? 6 : 0);
    spots.sort((a, c) => cost(a) - cost(c));
    return spots[0] || b.pos.offset(0.5, 2, 0.5);
  }

  async moveNear (b, pending = []) {
    const bot = this.bot;
    const flyMode = this.s.travelMode === 'control';
    if (flyMode && bot.entity.onGround && !bot._controlFly && bot.entity.position.distanceTo(b.pos) < 8) {
      // already standing nearby: just walk over
      await goTo(bot, null, goals, b.pos, this.travelOpts({ mode: 'none' }), 8000);
      if (this.inReach(b.pos) && !this.insideBot(b.pos)) return true;
    }
    if (flyMode) {
      const spot = this.hoverSpotFor(b, pending);
      const ok = await controlFlyTo(bot, spot, this.travelOpts({ hover: true, arriveDistance: 0.6, timeoutMs: 30000 }));
      if (ok && spot.stand && bot._controlFly) {
        // land and build standing
        stopControl(bot);
        for (let t = 0; t < 20 && !bot.entity.onGround; t++) await bot.waitForTicks(1);
      }
      if (ok) return true;
      if (bot._controlFly) return false;
    }
    if (this.insideBot(b.pos)) {
      // standing where the block goes: step off it first
      const away = new goals.GoalInvert(new goals.GoalNear(b.pos.x, b.pos.y, b.pos.z, 1));
      await Promise.race([bot.pathfinder.goto(away).catch(() => {}), sleep(8000)]);
      bot.pathfinder.setGoal(null);
      return !this.insideBot(b.pos) && this.inReach(b.pos);
    }
    await goTo(bot, null, goals, b.pos, this.travelOpts({ mode: flyMode ? 'none' : this.s.travelMode }), 20000);
    return this.inReach(b.pos);
  }

  async run () {
    const bot = this.bot;
    this.setStatus('building');
    this.missing = {};
    let stuck = 0;
    this.refreshPending(true);
    while (this.wanted && bot === this.bot) {
      let pending = this.refreshPending(false);
      if (!pending.length) {
        pending = this.refreshPending(true);
        if (!pending.length) {
          // one more try at blocks skipped as "can't place" (often just bad timing)
          const retry = this.job.blocks.filter(b => b._skip === 'place' && !this.isDone(b));
          if (retry.length && !this._retriedSkips) {
            this._retriedSkips = true;
            this.log(`trying ${retry.length} skipped block(s) once more`);
            for (const b of retry) b._skip = false;
            this.skipped -= retry.length;
            continue;
          }
          break;
        }
      }
      this.left = Math.max(0, pending.length - (this.placed - this._placedAtRefresh));
      if (!this._reportedAlready && this._unloaded < Math.max(1, this.job.blocks.length * 0.01)) {
        // build site loaded: say how much was already there
        this._reportedAlready = true;
        const total = this.job.blocks.length;
        const there = total - pending.length - this.placed;
        if (there > 0) this.log(`${there} of ${total} blocks are already placed correctly, skipping those`);
      }
      if (this.survival) await this.survival.maybeEat().catch(() => {});
      if (this._comeTo) { await this.comeNow().catch(e => this.log('come to you: ' + e.message)); continue; }
      if (this._restockNow) {
        this._restockNow = false;
        if (this.s.elytraRestockEnabled) {
          const { currentElytra, elytraLeft } = require('./refill');
          const cur = currentElytra(bot);
          if (!cur || elytraLeft(bot, cur) < 432 - 20) await restockElytra(this).catch(e => this.log('elytra restock error: ' + e.message));
          else this.log('elytra is nearly new, not swapping it');
        }
        if (this.s.refillEnabled) {
          const need = this.stillNeeded(pending);
          if (Object.keys(need).length) {
            const got = await refillFromChest(this, need).catch(e => { this.log('refill error: ' + e.message); return 0; });
            if (got > 0) this.missing = {};
          } else this.log('the bot already has every block it still needs');
        }
        this.setStatus('building');
        continue;
      }
      if (needsElytra(this) && Date.now() > (this._nextElytraTry || 0)) {
        const ok = await restockElytra(this).catch(e => { this.log('elytra restock error: ' + e.message); return false; });
        if (!ok) this._nextElytraTry = Date.now() + 60000; // don't keep running back; walk meanwhile
        continue;
      }

      // bottom-up: the lowest layer that has something placeable near us AND that we have blocks for.
      // A layer we have nothing for is skipped (its blocks go on the shopping list), so the bot keeps
      // building higher up with what it carries instead of going down and waiting.
      const me = bot.entity.position;
      let near = null, placeable = [], unloadedHere = null, checked = 0, lacking = null;
      for (const L of this._layers) {
        if (checked++ >= (lacking ? 60 : 6)) break;
        const list = [];
        for (let i = L.start; i < L.end; i++) {
          const b = pending[i];
          if (b._skip) continue;
          const n = this.stateNameAt(b.pos);
          if (n === b.name) continue;
          if (n === null) { if (!unloadedHere) unloadedHere = b; continue; }
          list.push(b);
        }
        if (!list.length) continue;
        const cand = this.nearest(list, me, 300);
        const ok = cand.filter(b => this.placementFor(b));
        if (!ok.length) continue;
        const mine = ok.filter(b => this.hasItemOrCreative(b.name));
        if (mine.length) { near = cand; placeable = mine; break; }
        for (const b of ok) { const it = R.itemFor(b.name); this.missing[it] = (this.missing[it] || 0) + 1; }
        if (!lacking) lacking = { cand, ok };
      }
      if (!placeable.length && lacking) {
        // nothing we carry fits anywhere: refill / report what's missing
        near = lacking.cand; placeable = lacking.ok;
      } else if (lacking && !this._saidSkipping) {
        this._saidSkipping = true;
        this.log(`no ${Object.keys(this.missing).slice(0, 4).join(', ')} on me: building higher up with the blocks I have first`);
      }
      if (!lacking) this._saidSkipping = false;

      // anything placeable from where we are now?
      const here = placeable.filter(b => this.inReach(b.pos) && !this.insideBot(b.pos));
      let progress = false;
      for (const b of here) {
        if (!this.wanted || bot !== this.bot) return;
        if (await this.placeOne(b)) progress = true;
      }
      if (progress) { stuck = 0; if (this.status !== 'building') this.setStatus('building'); continue; }

      // otherwise go to the closest placeable block we have the item for
      const haveMissing = Object.keys(this.missing).length > 0;
      const next = placeable.find(b => !haveMissing || this.hasItemOrCreative(b.name));

      if (!next) {
        // build site not loaded yet (too far away): travel toward it first
        if (unloadedHere || (!placeable.length && this._unloaded)) {
          if (!unloadedHere && (!this._travelGoal || this.stateNameAt(this._travelGoal.pos) !== null)) {
            this._travelGoal = pending.find(b => this.stateNameAt(b.pos) === null) || null;
          }
          const goal = unloadedHere || this._travelGoal;
          if (goal && goal.pos.distanceTo(me) > 20000) {
            // thousands of km away: respawned at spawn (died) - flying back isn't possible
            const cmd = String(this.s.homeCommand || '').trim();
            this._homeTries = this._homeTries || 0;
            if (cmd && this._homeTries < 3 && Date.now() - (this._homeAt || 0) > 30000) {
              this._homeAt = Date.now();
              this._homeTries++;
              this.log(`${Math.round(goal.pos.distanceTo(me))} blocks from the build (respawned at spawn?) - sending ${cmd}`);
              bot.chat(cmd.startsWith('/') ? cmd : '/' + cmd);
              await sleep(10000);
              this._pendingAt = 0;
              continue;
            }
            if (!cmd || this._homeTries >= 3) {
              this.log(`${Math.round(goal.pos.distanceTo(me))} blocks from the build, too far to fly. ` + (cmd ? `${cmd} didn't bring me back (3 tries) - check the home exists.` : 'Set a /home command in Settings -> Joining (a home at the build), then press ▶.'));
              this.alert('stopped', `${this.account.username} is too far from the build`, { reason: 'too far from the build', detail: 'It probably died and respawned at spawn. Set a /home command in Settings -> Joining (a home at the build site), then press ▶.' });
              this.wanted = false;
              this.setStatus('too far from the build');
              try { bot.quit(); } catch (_) {}
              return;
            }
            await sleep(5000);
            continue;
          }
          this._homeTries = 0;
          if (goal) {
            if (this.status !== 'travelling') { this.setStatus('travelling'); this.log(`build site not loaded, heading to ${goal.pos} (${goal.pos.distanceTo(me).toFixed(0)}m)`); }
            await this.moveNear(goal, near || []);
            await sleep(500);
            this._pendingAt = Math.min(this._pendingAt, Date.now() - 12000); // re-check in ~3s, now that more chunks are loaded
            continue;
          }
        }
        if (this.status === 'travelling') this.setStatus('building');
        const miss = Object.keys(this.missing);
        if (miss.length) {
          // own shulkers first: no trip to the chest
          const got = await unpackCarried(this, this.stillNeeded(pending)).catch(e => { this.log('unpacking my shulker: ' + e.message); return 0; });
          if (got > 0) { this.missing = {}; continue; }
        }
        if (miss.length && this.s.refillEnabled) {
          const need = this.stillNeeded(pending);
          const got = await refillFromChest(this, need).catch(e => { this.log('refill error: ' + e.message); return 0; });
          if (got > 0) { this.missing = {}; continue; }
        }
        if (miss.length && this._chestUnreachable) {
          this.setStatus("can't reach refill chest");
          this.alert('chest', `${this.account.username} can't get to the refill chest`, { reason: 'Refill chest', detail: 'It tried to fly or walk there and couldn\'t. Check nothing blocks the way, or move the chest somewhere easier to reach.', blocks: miss });
          this.log(`out of: ${miss.slice(0, 8).join(', ')}${miss.length > 8 ? '…' : ''}, and I couldn't get to the refill chest. Trying again in 60s`);
          this.missing = {};
          await sleep(60000);
          this.setStatus('building');
          continue;
        }
        if (miss.length) {
          this.setStatus('missing blocks');
          this.alert('missing', `${this.account.username} is out of: ${miss.join(', ')}`, { blocks: miss, detail: this.s.refillEnabled ? 'The refill chest has none of these either.' : 'Put them in its inventory, or turn on the refill chest.' });
          this.log('out of: ' + miss.join(', ') + (this.s.refillEnabled ? ' and the refill chest has none' : ' (turn on the refill chest, or put them in the bot\'s inventory)'));
          this.missing = {};
          await sleep(this.s.refillEnabled ? 30000 : 10000);
          this.setStatus('building');
          continue;
        }
        if (this.left === 0) { this.refreshPending(true); continue; } // just finished: re-check, no need to wait
        this.log(`${this.left} blocks have nothing to attach to yet, waiting`);
        this.setStatus('waiting');
        await sleep(5000);
        this._pendingAt = 0;
        this.setStatus('building');
        continue;
      }
      await this.moveNear(next, near || []);
      if (++stuck > 20) { next._skip = 'place'; this.skipped++; this.log(`can't place ${next.name} at ${next.pos}, skipping for now`); stuck = 0; }
    }

    if (!this.wanted || bot !== this.bot) return;
    if (bot._controlFly) stopControl(bot);
    this.left = this.remaining().length;
    this.done = true;
    this.setStatus('done');
    this.log(`finished: ${this.placed} placed, ${this.skipped} skipped`);
    this.alert('done', `${this.account.username} finished its part: ${this.placed} placed${this.skipped ? ', ' + this.skipped + ' skipped' : ''}`, { detail: `Placed **${this.placed}** blocks` + (this.skipped ? `, skipped ${this.skipped}` : '') + '.' });
    this.emit('progress');
  }

  // blocks still to place minus what's already in the inventory
  // is this spot part of the build? (never put a shulker there)
  isBuildCell (p) {
    if (!this.job) return false;
    if (!this._cells || this._cellsFor !== this.job) {
      this._cellsFor = this.job;
      this._cells = new Set(this.job.blocks.map(b => b.pos.x + ',' + b.pos.y + ',' + b.pos.z));
    }
    return this._cells.has(p.x + ',' + p.y + ',' + p.z);
  }

  stillNeeded (remaining) {
    const need = {};
    for (const b of remaining) { const it = R.itemFor(b.name); need[it] = (need[it] || 0) + 1; }
    for (const it of this.bot.inventory.items()) if (need[it.name]) need[it.name] -= it.count;
    for (const k of Object.keys(need)) if (need[k] <= 0) delete need[k];
    return need;
  }

  hasItemOrCreative (name) {
    return this.hasItem(name) || (this.bot && this.bot.game.gameMode === 'creative');
  }
}

module.exports = { BotRunner };
