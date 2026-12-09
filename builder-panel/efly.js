// Elytra flight engine from your friend's 6b6t bots (pvp/flight/efly.js), unchanged. Proven on 6b6t.
'use strict';
const { Vec3 } = require('vec3');
const TICK_MS = 50;
const START_WAIT_MS = 1500;
const HOLD_SINK = 0.004;
const BOX_HALF = 0.3;
const BOX_HEIGHT = 1.8;
const FLY_HEIGHT = 0.6;
const key = (x, y, z) => `${x},${y},${z}`;
const passable = (b) => !!b && (b.boundingBox === 'empty' || /^(air|cave_air|void_air)$/.test(b.name));
function boxFree(free, p, room = 0.03, height = BOX_HEIGHT) {
    const x0 = Math.floor(p.x - BOX_HALF - room);
    const x1 = Math.floor(p.x + BOX_HALF + room);
    const z0 = Math.floor(p.z - BOX_HALF - room);
    const z1 = Math.floor(p.z + BOX_HALF + room);
    const y0 = Math.floor(p.y + (room >= 0.5 ? -room : 0.001));
    const y1 = Math.floor(p.y + height + room);
    for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++)
            for (let z = z0; z <= z1; z++) {
                if (!free(x, y, z))
                    return false;
            }
    return true;
}
const PORTAL = /^(end_portal|end_gateway|nether_portal)$/;
function portalNear(blockAt, p, pad) {
    for (let x = Math.floor(p.x - 0.3 - pad); x <= Math.floor(p.x + 0.3 + pad); x++)
        for (let y = Math.floor(p.y - pad); y <= Math.floor(p.y + 1.8 + pad); y++)
            for (let z = Math.floor(p.z - 0.3 - pad); z <= Math.floor(p.z + 0.3 + pad); z++) {
                let b = null;
                try {
                    b = blockAt(new Vec3(x, y, z));
                }
                catch (e) { }
                if (b && PORTAL.test(b.name))
                    return b;
            }
    return null;
}
function portalOnWay(blockAt, p, step, pad = 0.5) {
    const deep = portalNear(blockAt, p, pad) ? 0.1 : pad;
    const n = Math.max(1, Math.ceil(Math.hypot(step.x, step.y, step.z) / 0.25));
    for (let i = 1; i <= n; i++) {
        const b = portalNear(blockAt, new Vec3(p.x + step.x * i / n, p.y + step.y * i / n, p.z + step.z * i / n), deep);
        if (b)
            return b;
    }
    return null;
}
function boxClear(blockAt, p, room = 0.02) {
    return boxFree((x, y, z) => passable(blockAt(new Vec3(x, y, z))), p, room);
}
function airPath(blockAt, from, to, { margin = 6, maxCells = 60000, gap = 0 } = {}) {
    const f = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
    const t = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) };
    const lo = { x: Math.min(f.x, t.x) - margin - gap, y: Math.min(f.y, t.y) - margin - gap, z: Math.min(f.z, t.z) - margin - gap };
    const hi = { x: Math.max(f.x, t.x) + margin + gap, y: Math.max(f.y, t.y) + margin + gap, z: Math.max(f.z, t.z) + margin + gap };
    const cache = new Map();
    const free = (x, y, z) => {
        if (x < lo.x || y < lo.y || z < lo.z || x > hi.x || y > hi.y || z > hi.z)
            return false;
        const k = key(x, y, z);
        let v = cache.get(k);
        if (v === undefined) {
            v = passable(blockAt(new Vec3(x, y, z)));
            cache.set(k, v);
        }
        return v;
    };
    const nearEnd = (p) => Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y), Math.abs(p.z - from.z)) <= gap + 1.5 ||
        Math.max(Math.abs(p.x - to.x), Math.abs(p.y - to.y), Math.abs(p.z - to.z)) <= gap + 1.5;
    const roomAt = (p) => (gap > 0 && !nearEnd(p) ? gap + 0.03 : 0.03);
    const clearAt = (p) => boxFree(free, p, 0.03) && (roomAt(p) <= 0.03 || boxFree(free, p, roomAt(p), FLY_HEIGHT));
    const cellOk = (x, y, z) => free(x, y, z) && clearAt({ x: x + 0.5, y, z: z + 0.5 });
    if (!free(t.x, t.y, t.z))
        return null;
    const straight = [{ x: from.x, y: from.y, z: from.z }, { x: t.x + 0.5, y: t.y, z: t.z + 0.5 }];
    if (lineClear(straight[0], straight[1], free, clearAt))
        return straight;
    const prev = new Map([[key(f.x, f.y, f.z), null]]);
    const queue = [f];
    const steps = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (let qi = 0; qi < queue.length && prev.size < maxCells; qi++) {
        const c = queue[qi];
        if (c.x === t.x && c.y === t.y && c.z === t.z) {
            const out = [];
            for (let k = key(c.x, c.y, c.z); k; k = prev.get(k)) {
                const [x, y, z] = k.split(',').map(Number);
                out.push({ x: x + 0.5, y, z: z + 0.5 });
            }
            return simplify([{ x: from.x, y: from.y, z: from.z }, ...out.reverse()], free, clearAt);
        }
        for (const [dx, dy, dz] of steps) {
            const n = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
            const k = key(n.x, n.y, n.z);
            if (prev.has(k) || !cellOk(n.x, n.y, n.z))
                continue;
            prev.set(k, key(c.x, c.y, c.z));
            queue.push(n);
        }
    }
    return null;
}
function lineClear(a, b, free, clearAt = (p) => boxFree(free, p)) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * 4));
    for (let i = 1; i <= n; i++) {
        const s = i / n;
        const p = { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s, z: a.z + (b.z - a.z) * s };
        if (!clearAt(p))
            return false;
    }
    return true;
}
function simplify(pts, free, clearAt = (p) => boxFree(free, p)) {
    if (pts.length <= 2)
        return pts;
    const clear = (a, b) => {
        const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * 4);
        for (let i = 1; i < n; i++) {
            const s = i / n;
            const p = { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s, z: a.z + (b.z - a.z) * s };
            if (!clearAt(p))
                return false;
        }
        return true;
    };
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
        let j = pts.length - 1;
        while (j > i + 1 && !clear(pts[i], pts[j]))
            j--;
        out.push(pts[j]);
        i = j;
    }
    return out;
}
let FENCE = null;
let SAFE = null;
function setFence(f) {
    FENCE = f && Number.isFinite(f.x) && Number.isFinite(f.z) && f.r > 0 ? { x: f.x, z: f.z, r: f.r } : null;
    if (f && f.safe && Number.isFinite(f.safe.x))
        SAFE = f.safe;
}
function watchServerGlide(bot, log) {
    if (bot && log && !bot.__wireLog)
        bot.__wireLog = log;
    try {
        traceWire(bot);
    }
    catch (e) { }
    if (!bot || !bot._client || bot.__srvGlideHook)
        return;
    bot.__srvGlideHook = true;
    bot._client.on('entity_metadata', (p) => {
        try {
            if (!bot.entity || !p || p.entityId !== bot.entity.id || !Array.isArray(p.metadata))
                return;
            const m = p.metadata.find((x) => x && x.key === 0);
            if (!m || typeof m.value !== 'number')
                return;
            bot.__srvGlide = { on: (m.value & 0x80) !== 0, at: Date.now() };
        }
        catch (e) { }
    });
    bot.on('respawn', () => { bot.__srvGlide = null; });
    traceWire(bot);
}
const WIRE_MS = 2000;
function traceWire(bot) {
    const c = bot._client;
    if (!c || c.__wireTrace || !c.serializer || typeof c.serializer.write !== 'function')
        return;
    c.__wireTrace = true;
    const ring = bot.__wireRing = [];
    let last = null;
    let glideOn = false;
    const put = (s) => { const t = Date.now(); ring.push([t, s]); while (ring.length && t - ring[0][0] > WIRE_MS)
        ring.shift(); };
    const n2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '?');
    const sw = c.serializer.write.bind(c.serializer);
    c.serializer.write = (pk, ...rest) => {
        try {
            const name = pk && pk.name;
            const q = (pk && pk.params) || {};
            if (name === 'position' || name === 'position_look') {
                const d = last ? `${n2(q.x - last.x)},${n2(q.y - last.y)},${n2(q.z - last.z)}` : 'first';
                last = { x: q.x, y: q.y, z: q.z };
                const g = q.onGround || (q.flags && q.flags.onGround);
                put(`S ${name === 'position' ? 'pos' : 'posl'} ${d}${g ? ' GROUND' : ''}${name === 'position_look' ? ` p${Math.round(q.pitch)}` : ''}`);
            }
            else if (name === 'flying' || name === 'look') {
                const g = q.onGround || (q.flags && q.flags.onGround);
                put(`S ${name}${g ? ' GROUND' : ''}`);
            }
            else if (name === 'entity_action')
                put(`S action ${q.actionId}`);
            else if (name === 'teleport_confirm')
                put(`S tpconfirm ${q.teleportId}`);
            else if (name === 'window_click')
                put(`S click slot ${q.slot} mode ${q.mode}`);
            else if (name === 'held_item_slot')
                put(`S hotbar ${q.slotId}`);
            else if (name && !/keep_alive|chunk_batch|ping|pong|tick_end|client_tick|ack|chat|settings|custom_payload/.test(name))
                put(`S ${name}`);
        }
        catch (e) { }
        return sw(pk, ...rest);
    };
    c.on('packet', (data, meta) => {
        try {
            const name = meta && meta.name;
            if (name === 'position') {
                const f = data.flags || {};
                const abs = typeof f === 'object' ? !(f.x || f.y || f.z) : !(f & 7);
                const e = bot.entity && bot.entity.position;
                const d = abs && e ? `${n2(data.x - e.x)},${n2(data.y - e.y)},${n2(data.z - e.z)} from us` : 'relative';
                put(`R pullback tp ${data.teleportId} ${d}`);
                if (abs)
                    last = { x: data.x, y: data.y, z: data.z };
            }
            else if (name === 'entity_metadata' && bot.entity && data.entityId === bot.entity.id) {
                const m = Array.isArray(data.metadata) ? data.metadata : [];
                put(`R meta ${m.map((x) => `${x.key}=${typeof x.value === 'object' ? JSON.stringify(x.value).slice(0, 20) : x.value}`).join(' ')}`);
                const f = m.find((x) => x && x.key === 0 && typeof x.value === 'number');
                if (f) {
                    const on = (f.value & 0x80) !== 0;
                    if (glideOn && !on)
                        shutTrace(bot);
                    glideOn = on;
                }
            }
            else if ((name === 'entity_equipment' || name === 'set_slot' || name === 'window_items') && (!data.entityId || (bot.entity && data.entityId === bot.entity.id)))
                put(`R ${name}${name === 'set_slot' ? ` ${data.slot}` : ''}`);
            else if (name === 'entity_effect' && bot.entity && data.entityId === bot.entity.id)
                put(`R effect ${data.effectId}`);
            else if (name === 'game_state_change' || name === 'damage_event' || name === 'entity_velocity' && bot.entity && data.entityId === bot.entity.id)
                put(`R ${name}`);
        }
        catch (e) { }
    });
}
function shutTrace(bot) {
    const ring = bot.__wireRing;
    if (!ring || !bot.__wireLog)
        return;
    const n = bot.__shutTraces = (bot.__shutTraces || 0) + 1;
    if (n > 40 && n % 10)
        return;
    const t = Date.now();
    const e = bot.entity;
    bot.__wireLog(`glide shut by the server (${n}): ${e ? `on the ground ${!!e.onGround}, in water ${!!e.isInWater}, ` : ''}last ${WIRE_MS / 1000} s on the wire (ms before): ${ring.map(([at, s]) => `${at - t} ${s}`).join(' | ')}`);
}
function keepOwnGlide(ctl, who = 'efly') {
    const bot = ctl.bot;
    const e = bot && bot.entity;
    if (!e || e.elytraFlying || !ctl.confirmed || ctl.landing || !bot.__srvGlide || !bot.__srvGlide.on || ctl.o && ctl.o.keepOwnGlide === false)
        return false;
    if (typeof ctl.elytraWorn === 'function' && !ctl.elytraWorn())
        return false;
    const phys = bot.physicsEnabled;
    const was = e.onGround;
    e.elytraFlying = true;
    e.onGround = false;
    bot.physicsEnabled = false;
    ctl.stats = ctl.stats || {};
    const n = ctl.stats.ownCloses = (ctl.stats.ownCloses || 0) + 1;
    if (ctl.log && (n <= 20 || n % 20 === 0)) {
        const p = e.position;
        let under = '?';
        try {
            const b = bot.blockAt(p.offset(0, -0.05, 0));
            under = b ? b.name : 'none';
        }
        catch (err) { }
        ctl.log(`${who}: the elytra closed on our side only (${n}; the server's glide still open; physics ${phys ? 'on' : 'off'}, on the ground ${was}, under it ${under}, y ${p.y.toFixed(2)}) - kept open, no start sent`);
    }
    return true;
}
function installGlideGuard(bot, log, isOn = () => true) {
    if (bot.__glideGuard)
        return;
    let since = 0;
    let busy = false;
    bot.__glideGuard = setInterval(async () => {
        let mine = false;
        try {
            const out = bot.entity && !bot.entity.onGround && outsideFence(bot.entity.position);
            if (busy || !bot.entity || !isOn() || (bot.__eflyActive && !out) || (!bot.entity.elytraFlying && !out) || bot.entity.onGround) {
                since = 0;
                return;
            }
            if (!since) {
                since = Date.now();
                return;
            }
            if (Date.now() - since < 1000)
                return;
            busy = true;
            mine = true;
            const p = bot.entity.position;
            log(`glide guard: gliding with nothing holding it at ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} - taking hold`);
            const ef = new Efly(bot, log, { softLand: true });
            ef.speed = 1;
            ef.climb = 0.6;
            try {
                await ef.reopen();
            }
            catch (e) {
                log(`glide guard: ${e.message}`);
            }
            if (ef.flying) {
                const s = SAFE;
                if (s && (Math.hypot(s.x + 0.5 - bot.entity.position.x, s.z + 0.5 - bot.entity.position.z) < 120 || outsideFence(bot.entity.position))) {
                    try {
                        const up = Math.max(bot.entity.position.y, s.y + 10);
                        await ef.moveTo(new Vec3(bot.entity.position.x, up, bot.entity.position.z), { timeoutMs: 300000 });
                        for (let leg = 0; leg < 120; leg++) {
                            const c = bot.entity.position;
                            const d = Math.hypot(s.x + 0.5 - c.x, s.z + 0.5 - c.z);
                            if (d < 1)
                                break;
                            const f = Math.min(1, 40 / d);
                            await ef.moveTo(new Vec3(c.x + (s.x + 0.5 - c.x) * f, up, c.z + (s.z + 0.5 - c.z) * f), { timeoutMs: 120000 });
                        }
                        await ef.land(new Vec3(s.x + 0.5, s.y, s.z + 0.5));
                        log('glide guard: down on the safe floor');
                    }
                    catch (e) {
                        log(`glide guard: to the safe floor: ${e.message} - /home`);
                        try {
                            bot.chat('/home backup');
                        }
                        catch (e2) { }
                    }
                }
                else
                    await ef.land();
            }
        }
        catch (e) {
            try {
                log(`glide guard: ${e.message}`);
            }
            catch (e2) { }
        }
        finally {
            if (mine) {
                busy = false;
                since = 0;
            }
        }
    }, 250);
}
function claim(ef) {
    const bot = ef.bot;
    if (!FENCE)
        return;
    const was = bot.__eflyNow;
    if (was && was !== ef && was.timer) {
        try {
            was.stop('another flight takes over');
        }
        catch (e) { }
    }
    bot.__eflyNow = ef;
}
function outsideFence(p) { return !!FENCE && Math.hypot(p.x - FENCE.x, p.z - FENCE.z) > FENCE.r; }
class Efly {
    constructor(bot, log, opts = {}) {
        this.bot = bot;
        this.log = log;
        try {
            watchServerGlide(bot, log);
        }
        catch (e) { }
        this.speed = Math.min(opts.speed || 0.25, 0.29);
        this.sink = opts.sink != null ? opts.sink : 0.01;
        this.holdSink = Number.isFinite(opts.holdSink) ? opts.holdSink : HOLD_SINK;
        this.climb = opts.climb != null ? opts.climb : 0.06;
        this.softLand = opts.softLand === true;
        this.gap = opts.gap || 0;
        this.blockAt = opts.blockAt || ((v) => bot.blockAt(v));
        this.timer = null;
        this.target = null;
        this.setbacks = 0;
        this.ends = 0;
        this.reopened = 0;
        this.starts = 0;
        this.blocked = 0;
        this.blockedRun = 0;
        this.v = 0;
        this.startAt = 0;
        this.confirmed = false;
        this.reopening = false;
        this.reopenTries = 0;
        this.fallFrom = null;
        this.onForced = () => {
            if (!this.timer)
                return;
            this.setbacks++;
            const at = this.bot.entity.position;
            const wanted = this.target;
            if (this.log && this.setbacks <= 40)
                this.log(`efly: setback ${this.setbacks}: the server put the bot ${wanted ? at.distanceTo(wanted).toFixed(2) + ' from where it was heading' : 'somewhere'}${this.bot.entity.elytraFlying ? '' : ' (not flying on the server)'}`);
            this.target = at.clone();
            this.v = 0;
        };
    }
    get flying() { return !!this.timer; }
    elytraWorn() {
        const it = this.bot.inventory.slots[6];
        return !!it && it.name === 'elytra';
    }
    sendStart() {
        const bot = this.bot;
        if (bot.entity.elytraFlying)
            return false;
        if (Date.now() - this.startAt < this.startWait())
            return false;
        if (!this.elytraWorn())
            return false;
        return this.writeStart();
    }
    writeStart() {
        const bot = this.bot;
        try {
            bot._client.write('entity_action', { entityId: bot.entity.id, actionId: bot.supportFeature('entityActionUsesStringMapper') ? 'start_elytra_flying' : 8, jumpBoost: 0 });
        }
        catch (e) {
            return false;
        }
        this.startAt = Date.now();
        this.starts++;
        return true;
    }
    startWait() { return START_WAIT_MS; }
    openWait() { const p = this.bot && this.bot.player && this.bot.player.ping; return Number.isFinite(p) && p > 0 ? Math.max(START_WAIT_MS, Math.min(3000, Math.round(p * 2.5 + 500))) : START_WAIT_MS; }
    async takeoff() {
        const bot = this.bot;
        if (this.timer)
            return true;
        if (!this.elytraWorn())
            throw new Error('no elytra worn');
        for (let attempt = 1; attempt <= 3; attempt++) {
            bot.physicsEnabled = true;
            const g0 = Date.now();
            while (Date.now() - g0 < 3000 && !bot.entity.onGround)
                await sleep(TICK_MS);
            try {
                await bot.look(bot.entity.yaw, 0, true);
            }
            catch (e) { }
            const f = bot.entity.position;
            const roofAt = (dy) => { const b = bot.blockAt(new Vec3(Math.floor(f.x), Math.floor(f.y + 1e-3) + dy, Math.floor(f.z))); return !!b && !passable(b); };
            const roof = roofAt(2) || (roofAt(3) && attempt === 1);
            if (roof) {
                bot.setControlState('jump', true);
                const up = await new Promise((resolve) => {
                    let n = 0;
                    const done = (v) => { bot.removeListener('physicsTick', onTick); clearTimeout(tm); resolve(v); };
                    const onTick = () => { n++; if (!bot.entity.onGround)
                        done(true);
                    else if (n > 12)
                        done(false); };
                    const tm = setTimeout(() => done(false), 1500);
                    bot.on('physicsTick', onTick);
                });
                bot.setControlState('jump', false);
                if (!up) {
                    this.log(`efly: take-off ${attempt}: a ceiling over its head and it never left the ground`);
                    continue;
                }
                this.log(`efly: take-off ${attempt}: a ceiling over its head - the start sent rising, at its first tick in the air`);
            }
            else {
                bot.setControlState('jump', true);
                await sleep(TICK_MS * 2);
                bot.setControlState('jump', false);
                const t0 = Date.now();
                while (Date.now() - t0 < 1500 && !(bot.entity.velocity.y < 0 && !bot.entity.onGround))
                    await sleep(TICK_MS);
                if (bot.entity.onGround)
                    continue;
            }
            this.startAt = 0;
            if (!this.sendStart()) {
                this.log('efly: start not sent');
                continue;
            }
            this.hold();
            const ms = await this.waitOpen();
            if (ms) {
                this.log(`efly: airborne (try ${attempt}, the server said so after ${ms} ms)`);
                return true;
            }
            this.stop('the server did not open the elytra');
            this.log(`efly: take-off ${attempt}: no answer from the server in ${this.openWait()} ms`);
        }
        throw new Error('the elytra would not open');
    }
    async waitOpen() {
        const t0 = Date.now();
        const most = this.openWait();
        while (Date.now() - t0 < most) {
            if (!this.timer)
                return 0;
            if (this.bot.entity.elytraFlying) {
                this.confirmed = true;
                const ms = Math.max(1, Date.now() - this.startAt);
                if (ms < 600) {
                    const l = this.bot.__pvpStartRtts || (this.bot.__pvpStartRtts = []);
                    l.push({ at: Date.now(), ms });
                    if (l.length > 10)
                        l.shift();
                }
                return ms;
            }
            await sleep(TICK_MS / 2);
        }
        return 0;
    }
    async reopen() {
        const bot = this.bot;
        if (this.timer)
            return true;
        if (bot.entity.onGround)
            return this.takeoff();
        if (bot.entity.elytraFlying) {
            this.hold();
            this.confirmed = true;
            this.log('efly: gliding - taken hold of');
            return true;
        }
        this.startAt = 0;
        if (!this.sendStart())
            throw new Error('the elytra would not open again');
        this.hold();
        if (await this.waitOpen()) {
            this.log('efly: open again');
            return true;
        }
        this.stop('the server did not open the elytra again');
        throw new Error('the elytra would not open again');
    }
    hold() {
        const bot = this.bot;
        claim(this);
        this.falling = false;
        this.confirmed = !!bot.entity.elytraFlying;
        bot.physicsEnabled = false;
        bot.__eflyActive = true;
        this.target = bot.entity.position.clone();
        bot.on('forcedMove', this.onForced);
        this.timer = setInterval(() => this.tick(), TICK_MS);
    }
    tick() {
        const bot = this.bot;
        if (!bot.entity)
            return this.stop('no entity');
        keepOwnGlide(this);
        if (bot.entity.elytraFlying) {
            if (!this.confirmed)
                this.confirmed = true;
            this.reopenTries = 0;
            if (this.reopening) {
                this.reopening = false;
                this.reopened++;
                this.log && this.log(`efly: open again, ${(this.fallFrom - bot.entity.position.y).toFixed(1)} blocks lower`);
                this.fallFrom = null;
            }
        }
        else {
            if (!this.elytraWorn())
                return this.stop('elytra gone');
            const waiting = Date.now() - this.startAt < START_WAIT_MS;
            if (waiting) {
                this.holdStill();
                return;
            }
            if (!this.confirmed)
                return this.stop('the server never opened the elytra');
            if (bot.entity.onGround)
                return this.stop('on the ground');
            if (!this.reopening) {
                this.reopening = true;
                this.ends++;
                this.fallFrom = bot.entity.position.y;
                this.log && this.log(`efly: the server ended the flight (${this.ends}) at y ${bot.entity.position.y.toFixed(2)} - opening again`);
            }
            if (this.reopenTries >= 3)
                return this.stop('the elytra would not open again');
            if (this.sendStart()) {
                this.reopenTries++;
                bot.physicsEnabled = false;
                this.target = bot.entity.position.clone();
                this.holdStill();
                return;
            }
            bot.physicsEnabled = true;
            return;
        }
        if (bot.physicsEnabled)
            bot.physicsEnabled = false;
        if (this.movedUnsent && bot.__moveSent === false)
            return;
        const p = bot.entity.position;
        const t = this.target || p;
        const d = new Vec3(t.x - p.x, t.y - p.y, t.z - p.z);
        const len = d.norm();
        let next;
        const horiz = Math.hypot(d.x, d.z);
        if (len < 0.01)
            this.holdFor = this.target;
        if (this.holdFor && this.holdFor === this.target && horiz < 0.02 && d.y < 0.1 && d.y > -0.1) {
            this.v = 0;
            if (p.y < t.y - 0.06)
                next = new Vec3(t.x, Math.min(t.y, p.y + 0.02), t.z);
            else
                next = new Vec3(t.x, p.y - this.holdSink, t.z);
        }
        else {
            const want = Math.min(this.speed, 0.04 + 0.35 * len);
            this.v = this.v < want ? Math.min(want, this.v + 0.04) : want;
            let k = Math.min(1, this.v / len);
            if (d.y > 0)
                k = Math.min(k, this.climb / d.y);
            next = p.plus(d.scaled(k));
        }
        if (portalOnWay(this.blockAt, p, next.minus(p))) {
            next = p.offset(0, 0, 0);
            this.stats.portalStops = (this.stats.portalStops || 0) + 1;
            if (this.stats.portalStops === 1 || this.stats.portalStops % 50 === 0)
                this.log && this.log(`efly: a portal on the way - not flown into it (${this.stats.portalStops})`);
        }
        if (!boxClear(this.blockAt, next, 0.001)) {
            if (process.env.EFLY_DEBUG && this.blockedRun === 0)
                console.log(`efly-debug blocked: at ${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)} next ${next.x.toFixed(3)},${next.y.toFixed(3)},${next.z.toFixed(3)} target ${t.x.toFixed(3)},${t.y.toFixed(3)},${t.z.toFixed(3)} hereClear ${boxClear(this.blockAt, p)}`);
            next = p.offset(0, 0, 0);
            this.blocked++;
            this.blockedRun++;
        }
        else
            this.blockedRun = 0;
        if (next.x !== p.x || next.y !== p.y || next.z !== p.z) {
            this.movedUnsent = true;
            if (bot.__moveSent !== undefined)
                bot.__moveSent = false;
        }
        else
            this.movedUnsent = false;
        bot.entity.position = next;
        bot.entity.velocity.set(0, 0, 0);
        bot.entity.onGround = false;
        this.level();
    }
    level() {
        if (this.bot.entity.pitch !== 0)
            this.bot.entity.pitch = 0;
    }
    holdStill() {
        const bot = this.bot;
        bot.entity.velocity.set(0, 0, 0);
        bot.entity.onGround = false;
        this.level();
    }
    report() {
        return { setbacks: this.setbacks, ends: this.ends, reopened: this.reopened, starts: this.starts, blocked: this.blocked };
    }
    async moveTo(goal, opts = {}) {
        const { tolerance = 0.25, timeoutMs = 60000, check = () => { } } = opts;
        const bot = this.bot;
        if (!this.timer)
            throw new Error('not flying');
        const inward = !!FENCE && Math.hypot(goal.x - FENCE.x, goal.z - FENCE.z) < Math.hypot(bot.entity.position.x - FENCE.x, bot.entity.position.z - FENCE.z) - 0.5;
        const upOnly = !!FENCE && Math.hypot(goal.x - bot.entity.position.x, goal.z - bot.entity.position.z) < 0.5;
        if (outsideFence(goal) && !inward && !upOnly)
            throw new Error(`refused: ${Math.round(goal.x)},${Math.round(goal.z)} is outside the fence (${FENCE.r} blocks from the island)`);
        let path = airPath(this.blockAt, bot.entity.position, goal, { gap: this.gap });
        if (!path && this.wideSearch !== false)
            path = airPath(this.blockAt, bot.entity.position, goal, { gap: this.gap, margin: 24, maxCells: 400000 });
        if (path && !inward && !upOnly && path.some(outsideFence))
            throw new Error('refused: the path leaves the fence');
        if (!path)
            throw new Error('no air path');
        const last = path[path.length - 1];
        if (Math.abs(last.x - goal.x) > 1e-6 || Math.abs(last.y - goal.y) > 1e-6 || Math.abs(last.z - goal.z) > 1e-6) {
            if (path.length === 2 && Math.floor(last.y) === Math.floor(goal.y) && Math.floor(last.x) === Math.floor(goal.x) && Math.floor(last.z) === Math.floor(goal.z) && lineClear(path[0], goal, (x, y, z) => passable(this.blockAt(new Vec3(x, y, z)))))
                path[1] = { x: goal.x, y: goal.y, z: goal.z };
            else
                path.push({ x: goal.x, y: goal.y, z: goal.z });
        }
        const t0 = Date.now();
        const setbacksAtStart = this.setbacks;
        const legs = path.slice(1);
        for (let i = 0; i < legs.length; i++) {
            const wp = legs[i];
            this.target = new Vec3(wp.x, wp.y, wp.z);
            const tol = i === legs.length - 1 ? tolerance : 0.01;
            while (this.timer && this.target && bot.entity.position.distanceTo(this.target) > tol) {
                check();
                if (Date.now() - t0 > timeoutMs)
                    throw new Error('flight timed out');
                if (this.setbacks !== setbacksAtStart) {
                    if ((opts._replans || 0) >= 3)
                        throw new Error('flight set back again and again');
                    return this.moveTo(goal, { tolerance, timeoutMs: Math.max(1000, timeoutMs - (Date.now() - t0)), check, _replans: (opts._replans || 0) + 1 });
                }
                if (this.blockedRun >= 10) {
                    this.blockedRun = 0;
                    this.target = bot.entity.position.clone();
                    throw new Error('no air path (blocked on the way)');
                }
                await sleep(TICK_MS);
            }
            if (!this.timer || !this.target)
                throw new Error('flight ended');
        }
    }
    async land(spot) {
        const bot = this.bot;
        if (!this.timer)
            return;
        const p = spot || bot.entity.position;
        let y = Math.floor(p.y);
        while (y > p.y - 40 && passable(this.blockAt(new Vec3(Math.floor(p.x), y - 1, Math.floor(p.z)))))
            y--;
        const floorThere = !passable(this.blockAt(new Vec3(Math.floor(p.x), y - 1, Math.floor(p.z)))) && !!this.blockAt(new Vec3(Math.floor(p.x), y - 1, Math.floor(p.z)));
        if (FENCE && !floorThere && SAFE && !this.toSafe && (this.softLand || outsideFence(bot.entity.position))) {
            this.toSafe = true;
            const was = { speed: this.speed, climb: this.climb };
            this.speed = Math.max(this.speed, 1);
            this.climb = Math.max(this.climb, 0.6);
            this.log('efly: no floor under it - to the safe floor instead');
            try {
                const here = bot.entity.position;
                const up = Math.max(here.y, SAFE.y + 10);
                await this.moveTo(new Vec3(here.x, up, here.z), { timeoutMs: 120000 });
                const goal = new Vec3(SAFE.x + 0.5, up, SAFE.z + 0.5);
                for (let leg = 0; leg < 60; leg++) {
                    const c = bot.entity.position;
                    const d = Math.hypot(goal.x - c.x, goal.z - c.z);
                    if (d < 1)
                        break;
                    const f = Math.min(1, 40 / d);
                    await this.moveTo(new Vec3(c.x + (goal.x - c.x) * f, up, c.z + (goal.z - c.z) * f), { timeoutMs: 120000 });
                }
                return await this.land(new Vec3(SAFE.x + 0.5, SAFE.y, SAFE.z + 0.5));
            }
            catch (e) {
                this.log(`efly: to the safe floor: ${e.message} - held here`);
                throw new Error(`no floor to land on (${e.message})`);
            }
            finally {
                this.toSafe = false;
                this.speed = was.speed;
                this.climb = was.climb;
            }
        }
        if (this.softLand && floorThere && bot.entity.elytraFlying && bot.entity.position.y - y > 1.2) {
            try {
                await this.moveTo(new Vec3(Math.floor(p.x) + 0.5, y + Math.min(2, bot.entity.position.y - y), Math.floor(p.z) + 0.5), { tolerance: 0.1, timeoutMs: 30000 });
                if (await this.closeGlide()) {
                    this.stop('landed');
                    for (const t1 = Date.now(); Date.now() - t1 < 3000 && !bot.entity.onGround;)
                        await sleep(TICK_MS);
                    return;
                }
            }
            catch (e) {
                this.log(`efly: soft landing: ${e.message} - the normal one`);
            }
            if (!this.timer)
                return;
        }
        try {
            await this.moveTo(new Vec3(Math.floor(p.x) + 0.5, y + 0.05, Math.floor(p.z) + 0.5), { tolerance: 0.1, timeoutMs: 30000 });
        }
        catch (e) {
            this.log(`efly: landing path: ${e.message}`);
        }
        this.stop('landed');
        const t0 = Date.now();
        while (Date.now() - t0 < 3000 && !bot.entity.onGround)
            await sleep(TICK_MS);
    }
    async closeGlide() {
        const bot = this.bot;
        if (!bot.entity.elytraFlying)
            return true;
        try {
            bot._client.write('entity_action', { entityId: bot.entity.id, actionId: bot.supportFeature('entityActionUsesStringMapper') ? 'start_elytra_flying' : 8, jumpBoost: 0 });
        }
        catch (e) {
            return false;
        }
        this.startAt = Date.now();
        const t0 = Date.now();
        while (this.timer && bot.entity.elytraFlying && Date.now() - t0 < 1200)
            await sleep(TICK_MS / 2);
        return !!this.timer && !bot.entity.elytraFlying;
    }
    stop(why) {
        if (!this.timer)
            return;
        clearInterval(this.timer);
        this.timer = null;
        this.target = null;
        try {
            this.bot.removeListener('forcedMove', this.onForced);
        }
        catch (e) { }
        try {
            this.bot.physicsEnabled = true;
        }
        catch (e) { }
        this.bot.__eflyActive = false;
        this.bot.__eflyFalling = false;
        this.reopening = false;
        this.stoppedWhy = String(why);
        this.stoppedAt = Date.now();
        this.log(`efly: stopped (${why}), ${JSON.stringify(this.report())}`);
    }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NOFALL_AFTER = 2.5;
const MOVE_PACKETS = new Set(['position', 'position_look', 'flying']);
function installNoFall(bot, log) {
    if (!bot || !bot._client || bot._client.__noFall)
        return;
    if (log)
        bot.__wireLog = log;
    const client = bot._client;
    const write = client.write.bind(client);
    let top = null;
    let saved = 0;
    let drop = 0;
    client.__noFall = true;
    client.write = (name, packet) => {
        try {
            if (name === "entity_action" && packet && /start_elytra|^8$/.test(String(packet.actionId)))
                bot.__startSentAt = Date.now();
            else if (MOVE_PACKETS.has(name) && packet && (packet.onGround || (packet.flags && packet.flags.onGround)))
                bot.__groundSentAt = Date.now();
        }
        catch (e) { }
        if (name === 'position' || name === 'position_look') {
            bot.__moveSent = true;
            const ring = bot.__sentRing || (bot.__sentRing = []);
            ring.push({ t: Date.now(), x: packet.x, y: packet.y, z: packet.z, g: !!packet.onGround, p: name === 'position_look' ? Math.round(packet.pitch) : null });
            if (ring.length > 40)
                ring.shift();
        }
        if (MOVE_PACKETS.has(name) && packet && bot.entity) {
            const y = name === 'flying' ? bot.entity.position.y : packet.y;
            const v = bot.entity.velocity;
            drop = !bot.__eflyActive && v && v.y < -0.9 ? drop + 1 : 0;
            const flying = (bot.entity.elytraFlying && drop < 6) || (bot.__eflyActive && !bot.__eflyFalling);
            if (!bot.__noFallOn || packet.onGround || flying || !Number.isFinite(y))
                top = Number.isFinite(y) ? y : null;
            else {
                if (top == null || y > top)
                    top = y;
                if (top - y > NOFALL_AFTER && bot.entity.velocity && bot.entity.velocity.y < 0) {
                    if (!saved++ && log)
                        log(`nofall: falling ${(top - y).toFixed(1)} blocks - telling the server "on the ground"`);
                    top = y;
                    return write(name, { ...packet, onGround: true, flags: { ...(packet.flags || {}), onGround: true } });
                }
            }
            if (packet.onGround)
                saved = 0;
        }
        return write(name, packet);
    };
}
const EFLY_VERSION = 8;
module.exports = { portalNear, portalOnWay, claim, watchServerGlide, keepOwnGlide, installGlideGuard, setFence, outsideFence, Efly, airPath, passable, lineClear, boxClear, installNoFall, START_WAIT_MS, EFLY_VERSION };
