// 6b6t Builder Panel: run several builder accounts (cracked or premium) from one page.
// Open http://localhost:4050 in your browser.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');
// The app folder (settings, accounts, schematics live here). Installed updates run from <app folder>/code,
// and the start.bat launcher doesn't say where the app folder is, so step out of code/ ourselves.
const RUNNING_UPDATE = path.basename(__dirname) === 'code' && fs.existsSync(path.join(__dirname, '..', 'boot.js'));
const ROOT = process.env.PANEL_ROOT || (process.pkg ? path.dirname(process.execPath) : RUNNING_UPDATE ? path.dirname(__dirname) : __dirname);

// if anything goes wrong while starting, keep the window open and save crash.txt
let started = false;
function fatal (e) {
  const msg = (e && e.stack) || String(e);
  try { fs.writeFileSync(path.join(ROOT, 'crash.txt'), new Date().toISOString() + '\n' + msg + '\n'); } catch (_) {}
  console.error('\nThe panel could not start:\n' + msg + '\n\n(Saved to crash.txt next to the exe. Send that file for help.)');
  console.error('Press Enter to close this window.');
  try { process.stdin.resume(); process.stdin.once('data', () => process.exit(1)); } catch (_) { setTimeout(() => process.exit(1), 600000); }
}
process.on('uncaughtException', e => { if (!started) return fatal(e); console.log('crash avoided: ' + e.message); });
// prismarine-chat crashes on chat messages whose ids are 64-bit numbers (seen on 6b6t with premium accounts):
// "Cannot convert a BigInt value to a number" in uuidFromIntArray. Make that conversion safe.
{
  const orig = Buffer.prototype.writeInt32BE;
  Buffer.prototype.writeInt32BE = function (value, offset) {
    if (typeof value === 'bigint') value = Number(BigInt.asIntN(32, value));
    else if (Array.isArray(value)) value = Number(value[1] | 0); // [hi, lo] long pair
    return orig.call(this, value, offset);
  };
  try {
    const pchat = require('prismarine-chat');
    const origProcess = pchat.processNbtMessage;
    pchat.processNbtMessage = msg => { try { return origProcess(msg); } catch (e) { return JSON.stringify({ text: '' }); } };
  } catch (_) {}
}
const { Vec3 } = require('vec3');
const { readAny } = require('./litematica');
const { BotRunner } = require('./runner');
const { PAGE } = require('./ui');
const R = require('./rules');
const P = require('./placement');
const os = require('os');


const DATA = path.join(ROOT, 'panel.json');
const SCHEM_DIR = path.join(ROOT, 'schematics');
const PROFILES = path.join(ROOT, 'profiles');
fs.mkdirSync(SCHEM_DIR, { recursive: true });
fs.mkdirSync(PROFILES, { recursive: true });
const PORT = Number(process.env.BUILDER_PANEL_PORT || 4050);

// ---------- updates (from github.com/hellllllll334/v3, branch builder-panel) ----------
const UPDATE_BASE = process.env.PANEL_UPDATE_URL || 'https://raw.githubusercontent.com/hellllllll334/v3/builder-panel/builder-panel/';
const VERSION = global.__panelVersion || require('./version.json').version;
const SHELL = global.__panelShell || require('./version.json').shell || 1;
const CODE_DIR = path.join(ROOT, 'code');

// Panel 3.2 to 3.6 started with start.bat saved its data inside code/ after an update. Move it back.
if (!process.env.PANEL_ROOT && !process.pkg && RUNNING_UPDATE) {
  try {
    const stray = path.join(CODE_DIR, 'panel.json');
    if (fs.existsSync(stray) && (!fs.existsSync(DATA) || fs.statSync(stray).mtimeMs > fs.statSync(DATA).mtimeMs)) {
      if (fs.existsSync(DATA)) fs.copyFileSync(DATA, DATA + '.before-fix');
      fs.copyFileSync(stray, DATA);
    }
    if (fs.existsSync(stray)) fs.renameSync(stray, stray + '.moved');
    for (const sub of ['schematics', 'profiles']) {
      const from = path.join(CODE_DIR, sub), to = path.join(ROOT, sub);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(to, { recursive: true });
      for (const f of fs.readdirSync(from)) {
        const a = path.join(from, f), b = path.join(to, f);
        if (!fs.existsSync(b) || fs.statSync(a).mtimeMs > fs.statSync(b).mtimeMs) fs.cpSync(a, b, { recursive: true });
      }
      fs.rmSync(from, { recursive: true, force: true });
    }
  } catch (e) { console.log('could not move old data out of code/: ' + e.message); }
}
const newerThan = global.__panelNewer || ((a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; });
const update = { current: VERSION, latest: null, available: false, needsFull: false, notes: '', checkedAt: null, error: null, installing: false };

async function checkUpdate () {
  try {
    const r = await fetch(UPDATE_BASE + 'version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const m = await r.json();
    update.latest = m.version;
    update.notes = m.notes || '';
    update.available = newerThan(m.version, VERSION);
    update.needsFull = update.available && (m.shell || 1) > SHELL;
    update.manifest = m;
    update.error = null;
  } catch (e) { update.error = 'could not check for updates (' + e.message + ')'; }
  update.checkedAt = Date.now();
  return update;
}

async function installUpdate () {
  const m = update.manifest;
  if (!m || !update.available) throw new Error('no update to install');
  if (update.needsFull) throw new Error('this update needs a full download of the app');
  update.installing = true;
  const crypto = require('crypto');
  const tmp = CODE_DIR + '-new';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    for (const [file, sha] of Object.entries(m.files || {})) {
      if (!/^[\w.-]+$/.test(file)) throw new Error('bad file name in update: ' + file);
      const r = await fetch(UPDATE_BASE + file + '?v=' + m.version, { cache: 'no-store' });
      if (!r.ok) throw new Error(`download of ${file} failed (HTTP ${r.status})`);
      const buf = Buffer.from(await r.arrayBuffer());
      const got = crypto.createHash('sha256').update(buf).digest('hex');
      if (got !== sha) throw new Error(`${file} did not download correctly (checksum), try again`);
      fs.writeFileSync(path.join(tmp, file), buf);
    }
    fs.writeFileSync(path.join(tmp, 'version.json'), JSON.stringify({ version: m.version, shell: m.shell || 1 }));
    fs.rmSync(CODE_DIR, { recursive: true, force: true });
    fs.renameSync(tmp, CODE_DIR);
  } catch (e) {
    update.installing = false;
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  note(`update ${m.version} installed - restarting`);
  stopAll();
  setTimeout(restartPanel, 800);
}

function restartPanel () {
  if (typeof global.__panelRestart === 'function') return global.__panelRestart(); // desktop app
  const { spawn } = require('child_process');
  const args = process.pkg ? process.argv.slice(2) : process.argv.slice(1);
  spawn(process.execPath, args, { detached: true, stdio: 'ignore', cwd: process.cwd(), env: process.env }).unref();
  process.exit(0);
}

// build check for the exe: load everything, then exit
if (process.argv.includes('--selftest')) {
  const reg = require('prismarine-registry')('1.20.4');
  if (!reg.itemsByName.elytra || !reg.blocksByName.shulker_box) throw new Error('minecraft-data missing');
  require('mineflayer'); require('mineflayer-pathfinder'); require('prismarine-schematic');
  require('./refill'); require('./elytra');
  if (!PAGE.includes('6b6t Builder Panel')) throw new Error('page missing');
  console.log('selftest ok');
  process.exit(0);
}

const DEFAULT_SETTINGS = {
  host: 'alt.6b6t.org, alt3.6b6t.org, alt5.6b6t.org, alt6.6b6t.org, alt2.6b6t.org',
  port: 25565,
  version: '1.21.11',
  schematic: '',
  origin: { x: 0, y: 64, z: 0 },
  splitAxis: 'x',
  originMode: 'litematica', // the x y z typed is Litematica's "Placement origin"
  rotation: 'NONE',
  mirror: 'NONE',
  subRegions: {},
  litematicaDir: '',
  travelMode: 'control', // control | elytra | walk
  speed: 0.6,
  homeCommand: '',     // e.g. /home build - sent when a bot ends up far from the build (after dying)
  verticalSpeed: 0.4,
  climbSpeed: 0.3,
  minFlyDistance: 40,
  requireGlide: true,
  openVerifyLinks: true,
  showChat: false,
  autoEat: true,
  eatBelow: 14,
  autoTotem: true,
  autoDefend: true,
  defendRange: 4,
  discordWebhook: '',
  discordToken: '',
  discordChannel: '',
  discordEvents: { complete: true, done: true, verify: true, stopped: true, missing: true, chest: true, death: true, totem: true, nofood: true },
  refillEnabled: false,
  refillChest: { x: '', y: '', z: '' },
  dropMode: 'away',
  dropSpot: { x: '', y: '', z: '' },
  elytraRestockEnabled: false,
  elytraChest: { x: '', y: '', z: '' },
  elytraMinDurability: 40,
  wornElytraMode: 'chest',
  reach: 4.5,
  placeDelayMs: 80,
  staggerMs: 5000,
  joinWaitMs: 10000,
  portalWalks: 2,
  portalWalksPremium: 1,
  portalTimeoutSec: 30,
  reconnectSeconds: 20
};

let state = { settings: { ...DEFAULT_SETTINGS }, accounts: [] };
let settingsRev = 0;   // bumped when something other than the page changes settings (the Meteor addon)
let player = null;     // your position, sent by the Meteor addon: { name, x, y, z, dim, at }
let lastPlacementKey = '';
const dimName = d => String(d || '').replace(/^minecraft:/, '').replace(/^the_/, '');
try {
  const saved = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  state = { settings: { ...DEFAULT_SETTINGS, ...saved.settings }, accounts: saved.accounts || [] };
} catch (_) {}
if (Number(state.settings.speed) > 1) state.settings.speed = 1;
// the old 0.25 default was the hard cap; flight speed now adapts by itself, so start higher
if (!state.settings.speedAuto) { state.settings.speedAuto = true; if (Number(state.settings.speed) <= 0.29) state.settings.speed = 0.6; }
const save = () => fs.writeFileSync(DATA, JSON.stringify(state, null, 2));

const runners = new Map(); // account id -> BotRunner
const events = [];          // panel-wide log
let schemInfo = null;       // { file, size, blocks, counts }
let buildBlocks = [];       // every block of the current build, in world coords
let buildStartedAt = 0;   // for "took X" in the complete alert
let overall = null;         // full-build progress, worked out every 2s
const rateLog = [];         // [time, blocks placed by bots]

// how much of the WHOLE build is in place, using whatever any bot can currently see
const scan = { i: 0, done: 0, unseen: 0, last: null };
function computeOverall () {
  if (!buildBlocks.length || !runners.size) { overall = null; scan.i = 0; scan.last = null; return; }
  const eyes = [...runners.values()].map(r => r.bot).filter(b => b && b.entity);
  // check up to 100k blocks per tick; big builds finish a full pass over a few ticks
  const stop = Math.min(buildBlocks.length, scan.i + 100000);
  for (; scan.i < stop; scan.i++) {
    const b = buildBlocks[scan.i];
    let seen = false, ok = false;
    for (const bot of eyes) {
      if (!bot.world.getColumnAt(b.pos)) continue; // not loaded for this bot
      const id = bot.world.getBlockStateId(b.pos);
      seen = true;
      const st = bot.registry.blocksByStateId[id];
      if (st && st.name === b.name) { ok = true; break; }
    }
    if (ok) scan.done++; else if (!seen) scan.unseen++;
  }
  if (scan.i >= buildBlocks.length) {
    scan.last = { done: scan.done, unseen: scan.unseen };
    scan.i = 0; scan.done = 0; scan.unseen = 0;
  }
  if (!scan.last) return; // first pass not finished yet
  const { done, unseen } = scan.last;
  const byBots = [...runners.values()].reduce((n, r) => n + (r.placed || 0), 0);
  // speed over the last 5 minutes -> time left
  const now = Date.now();
  rateLog.push([now, byBots]);
  while (rateLog.length && now - rateLog[0][0] > 5 * 60000) rateLog.shift();
  let perMin = null, etaMin = null;
  if (rateLog.length > 5 && now - rateLog[0][0] > 30000) {
    perMin = (byBots - rateLog[0][1]) / ((now - rateLog[0][0]) / 60000);
    const left = buildBlocks.length - done;
    if (perMin > 0) etaMin = left / perMin;
  }
  overall = { done, total: buildBlocks.length, unseen, byBots, already: Math.max(0, done - byBots), perMin, etaMin };
}
setInterval(() => { try { computeOverall(); } catch (_) {} }, 2000);

function note (msg) {
  const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
  events.push(line);
  if (events.length > 300) events.shift();
  console.log(line);
}

function openUrl (url) {
  if (process.env.NO_BROWSER || !/^https?:\/\//.test(url)) return;
  const safe = url.replace(/["^&|<>%]/g, '');
  const cmd = process.platform === 'win32' ? `start "" "${safe}"` : process.platform === 'darwin' ? `open "${safe}"` : `xdg-open "${safe}"`;
  exec(cmd, () => {});
}

// ---------- Litematica placements (read from the game's config folder) ----------
function litematicaDirs () {
  const dirs = new Set();
  const add = d => { try { if (d && fs.statSync(d).isDirectory()) dirs.add(d); } catch (_) {} };
  const sub2 = (base, tail) => { try { for (const d of fs.readdirSync(base)) add(path.join(base, d, ...tail)); } catch (_) {} };
  if (state.settings.litematicaDir) add(state.settings.litematicaDir);
  const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const home = os.homedir();
  add(path.join(appdata, '.minecraft', 'config', 'litematica'));
  add(path.join(home, '.minecraft', 'config', 'litematica'));
  add(path.join(home, 'Library', 'Application Support', 'minecraft', 'config', 'litematica'));
  sub2(path.join(appdata, 'PrismLauncher', 'instances'), ['.minecraft', 'config', 'litematica']);
  sub2(path.join(appdata, 'PrismLauncher', 'instances'), ['minecraft', 'config', 'litematica']);
  sub2(path.join(appdata, 'ModrinthApp', 'profiles'), ['config', 'litematica']);
  sub2(path.join(appdata, 'com.modrinth.theseus', 'profiles'), ['config', 'litematica']);
  sub2(path.join(home, 'curseforge', 'minecraft', 'Instances'), ['config', 'litematica']);
  sub2(path.join(appdata, '.minecraft', 'versions'), ['config', 'litematica']);
  sub2(path.join(home, '.lunarclient', 'profiles', 'vanilla'), ['config', 'litematica']);
  sub2(path.join(appdata, 'MultiMC', 'instances'), ['.minecraft', 'config', 'litematica']);
  return [...dirs];
}

function readPlacements () {
  const out = [];
  for (const dir of litematicaDirs()) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /^litematica.*\.json$/i.test(f)); } catch (_) {}
    for (const f of files) {
      const file = path.join(dir, f);
      let j; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
      const list = Array.isArray(j.placements) ? j.placements : (j.placements && Array.isArray(j.placements.placements) ? j.placements.placements : []);
      list.forEach((pl, i) => {
        if (!pl || !Array.isArray(pl.origin)) return;
        const subRegions = {};
        for (const sp of pl.placements || []) {
          const q = sp.placement || {};
          if (sp.name && Array.isArray(q.pos)) subRegions[sp.name] = { pos: q.pos, rotation: q.rotation || 'NONE', mirror: q.mirror || 'NONE' };
        }
        let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch (_) {}
        out.push({
          id: Buffer.from(file + '#' + i).toString('base64url'),
          world: (f.replace(/^litematica_?/i, '').replace(/\.json$/i, '').replace(/_dim_(minecraft_)?/, ' · ').replace(/the_nether/, 'nether').replace(/the_end/, 'end')) || 'singleplayer',
          name: pl.name || path.basename(pl.schematic || ''),
          schematicPath: pl.schematic,
          schematicFound: !!(pl.schematic && fs.existsSync(pl.schematic)),
          origin: { x: pl.origin[0], y: pl.origin[1], z: pl.origin[2] },
          rotation: pl.rotation || 'NONE',
          mirror: pl.mirror || 'NONE',
          subRegions,
          enabled: pl.enabled !== false,
          mtime
        });
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

// ---------- Discord alerts ----------
const lastAlert = new Map();
let discordQueue = Promise.resolve();
// Alerts go through your Discord bot (token + channel ID), or a webhook link if that's what's set.
const DISCORD_API = process.env.PANEL_DISCORD_API || 'https://discord.com/api/v10';
function discordReady () {
  const st = state.settings;
  return !!((st.discordToken && st.discordChannel) || st.discordWebhook || process.env.PANEL_WEBHOOK_TEST);
}
function panelVersion () {
  if (global.__panelVersion) return global.__panelVersion;
  try { return require('./version.json').version; } catch (_) { return '?'; }
}
// how each kind of alert looks in Discord
const LOOK = {
  test: { color: 0x5865F2, icon: '✅', title: () => 'Connected' },
  // (name: what the Test message lists under "Alerts on")
  complete: { color: 0x2ECC71, icon: '🎄', name: 'build complete', title: () => 'Build complete!' },
  done: { color: 0x57F287, icon: '🏁', name: 'bot finished', title: w => `${w} finished its part` },
  verify: { color: 0xFEE75C, icon: '🔐', name: 'verify', title: w => `${w} needs verifying` },
  stopped: { color: 0xED4245, icon: '⛔', name: 'stopped', title: w => `${w} stopped` },
  missing: { color: 0xE67E22, icon: '📦', name: 'out of blocks', title: w => `${w} is out of blocks` },
  chest: { color: 0xE67E22, icon: '🧰', name: 'chests', title: (w, x) => `${x.reason || 'Chest'} problem` },
  death: { color: 0x992D22, icon: '💀', name: 'death', title: w => `${w} died` },
  totem: { color: 0xF1C40F, icon: '🛡️', name: 'totem', title: w => `${w} used a totem` },
  nofood: { color: 0xE67E22, icon: '🍖', name: 'no food', title: w => `${w} is hungry` }
};
const fmt = n => Number(n || 0).toLocaleString('en-GB');
const bar = (done, total) => {
  const p = total ? Math.max(0, Math.min(1, done / total)) : 0;
  const full = Math.floor(p * 12);
  return '`' + '█'.repeat(full) + '░'.repeat(12 - full) + '` ' + Math.floor(p * 100) + '%';
};
const ago = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

// kind + plain text + the bot's info -> a Discord embed message
function discordMessage (kind, text, who, extra = {}, info = null) {
  const look = LOOK[kind] || { color: 0x99AAB5, icon: '🔔', title: () => 'Alert' };
  const e = { color: look.color, title: `${look.icon}  ${look.title(who, extra)}`, fields: [], footer: { text: `6b6t Builder Panel v${panelVersion()}${state.settings.schematic ? ' • ' + state.settings.schematic : ''}` }, timestamp: new Date().toISOString() };
  const desc = [];
  if (extra.reason && kind === 'stopped') desc.push(`**${extra.reason}**`);
  if (extra.link) desc.push(`**[👉 Open the verification page](${extra.link})**`, 'The bot waits here until you\'ve verified, then press ▶ on it.');
  if (extra.detail) desc.push(extra.detail);
  if (extra.blocks && extra.blocks.length) {
    const list = extra.blocks.slice(0, 12).map(n => '• `' + n + '`').join('\n');
    desc.push(list + (extra.blocks.length > 12 ? `\n…and ${extra.blocks.length - 12} more` : ''));
  }
  if (!desc.length) desc.push(text);
  e.description = desc.join('\n').slice(0, 3900);
  if (info && kind !== 'complete') {
    if (info.pos) e.fields.push({ name: '📍 Position', value: '`' + info.pos.replace(/[()]/g, '') + '`', inline: true });
    if (info.health != null && kind !== 'done') e.fields.push({ name: '❤️ Health', value: `${info.health}/20`, inline: true });
    if (info.total && (info.done || !['verify', 'stopped'].includes(kind))) e.fields.push({ name: '🧱 Its part', value: `${bar(info.done, info.total)}\n${fmt(info.done)} / ${fmt(info.total)}`, inline: true });
  }
  if (overall && overall.total && kind !== 'test') {
    e.fields.push({ name: kind === 'complete' ? '🏗️ Blocks' : '🏗️ Whole build', value: `${bar(overall.done, overall.total)}\n${fmt(overall.done)} / ${fmt(overall.total)}`, inline: true });
  }
  if (kind === 'complete') {
    e.description = `**${fmt(extra.placed)}** blocks placed by **${extra.bots}** bot${extra.bots === 1 ? '' : 's'}.`;
    if (buildStartedAt) e.fields.push({ name: '⏱️ Took', value: ago(Date.now() - buildStartedAt), inline: true });
  }
  return { content: '', embeds: [e] };
}

async function sendDiscord (msg, force) {
  const st = state.settings;
  if (typeof msg === 'string') msg = { content: msg };
  const content = String(msg.content || '').slice(0, 1900);
  const embeds = msg.embeds || [];
  const token = String(st.discordToken || '').trim().replace(/^Bot\s+/i, '');
  const channel = String(st.discordChannel || '').trim();
  if (token && channel) {
    if (!/^\d{15,22}$/.test(channel)) throw new Error('the channel ID should be a long number (right-click the channel -> Copy Channel ID, with Developer Mode on)');
    const r = await fetch(`${DISCORD_API}/channels/${channel}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (6b6t-builder-panel, 3)' },
      body: JSON.stringify({ content, embeds, allowed_mentions: { parse: [] } })
    });
    if (r.status === 429) { // rate limited: wait and try once more
      const j = await r.json().catch(() => ({}));
      await new Promise(res => setTimeout(res, Math.min(10000, (j.retry_after || 2) * 1000)));
      return sendDiscord(msg, force);
    }
    if (!r.ok) {
      const why = r.status === 401 ? 'the bot token is wrong' : r.status === 403 ? 'the bot can\'t post in that channel (check it\'s in the server and has Send Messages there)' : r.status === 404 ? 'that channel wasn\'t found (check the channel ID)' : 'Discord said ' + r.status;
      throw new Error(why);
    }
    return;
  }
  const url = String(st.discordWebhook || '').trim();
  if (!/^https:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(url) && !process.env.PANEL_WEBHOOK_TEST) {
    if (force) throw new Error('enter your Discord bot token and a channel ID first');
    return;
  }
  const r = await fetch(process.env.PANEL_WEBHOOK_TEST || url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: '6b6t Builder', content, embeds, allowed_mentions: { parse: [] } }) });
  if (!r.ok && force) throw new Error('Discord said ' + r.status + ' - check the webhook link');
}
function alertDiscord (kind, text, who = 'panel', extra = {}, info = null) {
  const ev = state.settings.discordEvents || {};
  if (!discordReady()) return;
  if (ev[kind] === false) return;
  const key = kind + '|' + who + '|' + text.replace(who, '').replace(/\d+/g, '#');
  if (Date.now() - (lastAlert.get(key) || 0) < 10 * 60000) return; // no spam: same alert at most every 10 min
  lastAlert.set(key, Date.now());
  // one at a time, in order (a rate-limited message must not be overtaken)
  const msg = discordMessage(kind, text, who, extra, info);
  discordQueue = discordQueue.then(() => sendDiscord(msg)).catch(e => note('discord alert failed: ' + e.message));
}

function listSchematics () {
  return fs.readdirSync(SCHEM_DIR).filter(f => /\.(litematic|litematica|schem|schematic)$/i.test(f));
}

async function loadSchematic () {
  const s = state.settings;
  if (!s.schematic) throw new Error('pick a schematic first');
  const file = path.join(SCHEM_DIR, path.basename(s.schematic));
  const schem = await readAny(file, s.version);
  const counts = {};
  for (const b of schem.blocks) counts[b.name] = (counts[b.name] || 0) + 1;
  schemInfo = { file: s.schematic, size: schem.size.toString(), blocks: schem.blocks.length, counts };
  return schem;
}

// split blocks into n strips along x or z, each with about the same number of blocks
function splitBlocks (blocks, n, axis) {
  const sorted = [...blocks].sort((a, b) => a.pos[axis] - b.pos[axis]);
  const parts = Array.from({ length: n }, () => []);
  const per = Math.ceil(sorted.length / n);
  let part = 0;
  for (let i = 0; i < sorted.length; i++) {
    // keep a whole column together so strips don't share a coordinate
    if (parts[part].length >= per && part < n - 1 && sorted[i].pos[axis] !== sorted[i - 1].pos[axis]) part++;
    parts[part].push(sorted[i]);
  }
  return parts;
}

async function startAll () {
  stopAll();
  const accounts = state.accounts.filter(a => a.enabled !== false && a.username);
  buildStartedAt = Date.now();
  if (!accounts.length) throw new Error('add at least one account');
  if (accounts.length > 3) note(`warning: 6b6t allows 3 accounts per IP; ${accounts.length} are ticked, so some will be kicked with "connected account limit"`);
  const schem = await loadSchematic();
  const s = state.settings;
  // put every block where Litematica shows it (origin, rotation, mirror, sub-regions)
  // the upper half of doors, bed heads etc. appear on their own; water/lava/portals aren't placed
  const all = P.placeBlocks(schem, s);
  const world = all.filter(b => R.clickFor(b.name, b.props));
  if (world.length < all.length) note(`${all.length - world.length} blocks are placed automatically or skipped (door tops, bed heads, liquids, portals)`);
  const axis = s.splitAxis === 'z' ? 'z' : 'x';
  buildBlocks = world;
  scan.i = 0; scan.done = 0; scan.unseen = 0; scan.last = null; rateLog.length = 0;
  const parts = splitBlocks(world, accounts.length, axis);
  const settings = { ...s, profilesFolder: PROFILES };
  if (String(s.version).startsWith('1.20') && /6b6t/i.test(s.host)) note('note: 6b6t runs 1.21.11 - change Version in Server settings if bots get "wrong version"');
  note(`starting ${accounts.length} bot(s) on ${s.schematic}: ${world.length} blocks, split along ${axis}`);
  accounts.forEach((acc, i) => {
    const r = new BotRunner(acc, settings, { blocks: parts[i] });
    r.on('log', note);
    r.on('verify', url => { if (state.settings.openVerifyLinks) openUrl(url); });
    r.on('alert', (kind, text, who, extra) => {
      try { computeOverall(); } catch (_) {}
      alertDiscord(kind, text, who, extra, r.info());
      if (kind === 'done' && [...runners.values()].every(x => x.done)) {
        const placed = [...runners.values()].reduce((n, x) => n + x.placed, 0);
        alertDiscord('complete', `🎄 Build complete! ${placed} blocks placed by ${runners.size} bot(s).`, 'panel', { placed, bots: runners.size });
      }
    });
    runners.set(acc.id, r);
    setTimeout(() => { if (runners.get(acc.id) === r) r.start(); }, i * (Number(s.staggerMs) || 0));
  });
}

function stopAll () {
  for (const r of runners.values()) r.stop();
  if (runners.size) note('stopped all bots');
  runners.clear();
}

const intOk = v => Number.isInteger(v) && Math.abs(v) < 30000000;
async function clientMessage (m) {
  const s = state.settings;
  switch (m && m.type) {
    case 'hello':
      return { ok: true, version: panelVersion(), bots: runners.size };
    case 'pos': {
      if (![m.x, m.y, m.z].every(Number.isFinite)) return { error: 'bad position' };
      player = { name: String(m.name || 'you').slice(0, 16), x: Math.floor(m.x), y: Math.floor(m.y), z: Math.floor(m.z), dim: dimName(m.dim), at: Date.now() };
      return { ok: true };
    }
    case 'chest': {
      const which = m.which === 'elytra' ? 'elytra' : m.which === 'refill' ? 'refill' : m.which === 'drop' ? 'drop' : null;
      if (!which || ![m.x, m.y, m.z].every(intOk)) return { error: 'bad chest' };
      const at = { x: m.x, y: m.y, z: m.z };
      if (which === 'refill') Object.assign(s, { refillChest: at, refillEnabled: true });
      else if (which === 'elytra') Object.assign(s, { elytraChest: at, elytraRestockEnabled: true });
      else s.dropSpot = at;
      save(); settingsRev++;
      const label = which === 'drop' ? 'shulker drop spot' : which + ' chest';
      note(`${label} set to ${at.x} ${at.y} ${at.z} from Minecraft`);
      return { ok: true, message: `${label} set to ${at.x} ${at.y} ${at.z}` };
    }
    case 'placement': {
      const o = m.origin || {};
      const ROT = ['NONE', 'CLOCKWISE_90', 'CLOCKWISE_180', 'COUNTERCLOCKWISE_90'], MIR = ['NONE', 'LEFT_RIGHT', 'FRONT_BACK'];
      if (![o.x, o.y, o.z].every(intOk) || !ROT.includes(m.rotation) || !MIR.includes(m.mirror)) return { error: 'bad placement' };
      const file = String(m.file || '');
      if (!/\.(litematic|schem|schematic)$/i.test(file) || !fs.existsSync(file)) return { error: 'schematic file not found: ' + file };
      const subRegions = {};
      for (const [k, v] of Object.entries(m.subRegions || {})) {
        if (Array.isArray(v.pos) && v.pos.length === 3 && v.pos.every(intOk) && ROT.includes(v.rotation) && MIR.includes(v.mirror)) subRegions[String(k)] = { pos: v.pos, rotation: v.rotation, mirror: v.mirror };
      }
      let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch (_) {}
      const key = JSON.stringify([file, mtime, o, m.rotation, m.mirror, subRegions]);
      if (key === lastPlacementKey) return { ok: true, same: true };
      const name = path.basename(file);
      const sameAsNow = s.schematic === name && s.origin && +s.origin.x === o.x && +s.origin.y === o.y && +s.origin.z === o.z && s.rotation === m.rotation && s.mirror === m.mirror && JSON.stringify(s.subRegions || {}) === JSON.stringify(subRegions);
      lastPlacementKey = key;
      fs.copyFileSync(file, path.join(SCHEM_DIR, name));
      if (sameAsNow && schemInfo && schemInfo.file === name) return { ok: true, same: true };
      Object.assign(s, { schematic: name, origin: { x: o.x, y: o.y, z: o.z }, rotation: m.rotation, mirror: m.mirror, subRegions, originMode: 'litematica' });
      save(); settingsRev++;
      note(`Litematica placement "${String(m.name || name).slice(0, 60)}" from Minecraft: ${name} at ${o.x} ${o.y} ${o.z}, rotation ${m.rotation}, mirror ${m.mirror}`);
      await loadSchematic().catch(e => note('schematic problem: ' + e.message));
      if (runners.size) note('the bots are still building the old placement - press Stop then Start to use the new one');
      return { ok: true, message: `placement sent: ${name} at ${o.x} ${o.y} ${o.z}` };
    }
    default:
      return { error: 'unknown message' };
  }
}

function publicState () {
  return {
    settings: { ...state.settings, discordToken: state.settings.discordToken ? '••••••••' + String(state.settings.discordToken).slice(-4) : '' },
    accounts: state.accounts.map(a => ({ id: a.id, username: a.username, auth: a.auth, enabled: a.enabled !== false, hasPassword: !!a.password })),
    bots: Object.fromEntries([...runners].map(([id, r]) => [id, r.info()])),
    schematics: listSchematics(),
    schematic: schemInfo,
    overall,
    settingsRev,
    player: player && Date.now() - player.at < 15000 ? player : null,
    update: { current: update.current, latest: update.latest, available: update.available, needsFull: update.needsFull, notes: update.notes, error: update.error, installing: update.installing },
    events: events.slice(-120)
  };
}

function readBody (req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, publicState());
    if (req.method === 'GET' && url.pathname === '/api/export') {
      // everything needed to move to another copy of the panel: settings, accounts, premium logins
      const profiles = {};
      const walk = (dir, rel) => {
        for (const f of fs.readdirSync(dir)) {
          const full = path.join(dir, f), r = rel ? rel + '/' + f : f;
          if (fs.statSync(full).isDirectory()) walk(full, r);
          else profiles[r] = fs.readFileSync(full).toString('base64');
        }
      };
      try { walk(PROFILES, ''); } catch (_) {}
      const out = { kind: '6b6t-builder-settings', version: 1, exportedAt: new Date().toISOString(), settings: state.settings, accounts: state.accounts, profiles };
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="6b6t-builder-settings.json"' });
      note(`exported settings (${state.accounts.length} accounts, ${Object.keys(profiles).length} premium login files)`);
      return res.end(JSON.stringify(out, null, 2));
    }
    if (req.method === 'GET' && url.pathname === '/api/litematica') return send(res, 200, { dirs: litematicaDirs(), placements: readPlacements() });
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });

    if (url.pathname === '/api/import') {
      let j;
      try { j = JSON.parse((await readBody(req, 50 * 1024 * 1024)).toString('utf8')); } catch (_) { return send(res, 400, { error: 'that is not a settings file' }); }
      // accepts an export from this panel, or an old panel.json
      if (!j || (!j.settings && !j.accounts)) return send(res, 400, { error: 'that file has no settings or accounts in it' });
      stopAll();
      if (j.settings) state.settings = { ...DEFAULT_SETTINGS, ...j.settings };
      if (Number(state.settings.speed) > 1) state.settings.speed = 1;
      if (Array.isArray(j.accounts)) state.accounts = j.accounts.filter(a => a && (a.username || a.auth === 'microsoft'));
      let files = 0;
      for (const [rel, b64] of Object.entries(j.profiles || {})) {
        const target = path.join(PROFILES, ...String(rel).split('/').filter(x => x && x !== '..'));
        if (!target.startsWith(PROFILES)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(b64, 'base64'));
        files++;
      }
      save();
      note(`imported settings: ${state.accounts.length} accounts${files ? `, ${files} premium login files` : ''}`);
      if (state.settings.schematic && !fs.existsSync(path.join(SCHEM_DIR, path.basename(state.settings.schematic)))) {
        note(`the schematic "${state.settings.schematic}" isn't in this copy's schematics folder yet - upload it or use your Litematica placement`);
      } else await loadSchematic().catch(() => {});
      return send(res, 200, { ok: true, accounts: state.accounts.length, profiles: files });
    }

    if (url.pathname === '/api/upload') {
      const name = path.basename(url.searchParams.get('name') || '');
      if (!/\.(litematic|litematica|schem|schematic)$/i.test(name)) return send(res, 400, { error: 'use a .litematic or .schem file' });
      fs.writeFileSync(path.join(SCHEM_DIR, name), await readBody(req));
      state.settings.schematic = name; save();
      note('uploaded ' + name);
      await loadSchematic().catch(e => note('schematic problem: ' + e.message));
      return send(res, 200, { ok: true });
    }

    const body = JSON.parse((await readBody(req, 1024 * 1024)).toString() || '{}');
    switch (url.pathname) {
      case '/api/settings': {
        const s = state.settings;
        if (typeof body.discordToken === 'string' && body.discordToken.startsWith('••••')) delete body.discordToken; // unchanged
        for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in body) s[k] = body[k];
        if ('schematic' in body && !('subRegions' in body)) s.subRegions = {};
        save();
        if ('schematic' in body) await loadSchematic().catch(e => note('schematic problem: ' + e.message));
        return send(res, 200, { ok: true });
      }
      case '/api/account/add': {
        const username = String(body.username || '').trim();
        if (!username && body.auth !== 'microsoft') return send(res, 400, { error: 'enter a username' });
        state.accounts.push({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          username: username || 'premium' + (state.accounts.length + 1),
          password: body.auth === 'microsoft' ? '' : String(body.password || ''),
          auth: body.auth === 'microsoft' ? 'microsoft' : 'offline',
          enabled: true
        });
        save();
        return send(res, 200, { ok: true });
      }
      case '/api/account/remove': {
        const r = runners.get(body.id); if (r) { r.stop(); runners.delete(body.id); }
        state.accounts = state.accounts.filter(a => a.id !== body.id); save();
        return send(res, 200, { ok: true });
      }
      case '/api/account/toggle': {
        const a = state.accounts.find(a => a.id === body.id); if (a) { a.enabled = !!body.enabled; save(); }
        return send(res, 200, { ok: true });
      }
      case '/api/litematica/use': {
        const pl = readPlacements().find(x => x.id === body.id);
        if (!pl) return send(res, 400, { error: 'placement not found - save it in Litematica first' });
        if (!pl.schematicFound) return send(res, 400, { error: 'the schematic file for this placement is missing: ' + pl.schematicPath });
        const name = path.basename(pl.schematicPath);
        fs.copyFileSync(pl.schematicPath, path.join(SCHEM_DIR, name));
        Object.assign(state.settings, { schematic: name, origin: pl.origin, rotation: pl.rotation, mirror: pl.mirror, subRegions: pl.subRegions, originMode: 'litematica' });
        save();
        note(`using Litematica placement "${pl.name}": ${name} at ${pl.origin.x} ${pl.origin.y} ${pl.origin.z}, rotation ${pl.rotation}, mirror ${pl.mirror}`);
        await loadSchematic().catch(e => note('schematic problem: ' + e.message));
        return send(res, 200, { ok: true });
      }
      case '/api/client': {
        // messages from the Sky Builder Meteor addon (Panel Link module / .panel command)
        if (req.headers['x-panel-client'] !== 'sky-builder') return send(res, 403, { error: 'not allowed' });
        return send(res, 200, await clientMessage(body));
      }
      case '/api/come': {
        if (!player || Date.now() - player.at > 15000) return send(res, 400, { error: 'no position from the Meteor addon - turn on Panel Link in game' });
        let n = 0;
        for (const r of runners.values()) if (r.requestComeTo(player)) n++;
        note(`sending ${n} bot(s) to you at ${player.x} ${player.y} ${player.z}`);
        return send(res, 200, { ok: true, bots: n });
      }
      case '/api/discord/test': {
        const on = Object.entries(state.settings.discordEvents || {}).filter(([, v]) => v !== false).map(([k]) => LOOK[k] ? LOOK[k].icon + ' ' + LOOK[k].name : k);
        const m = discordMessage('test', '', 'panel', { detail: 'Alerts from your builder bots will show up in this channel.' });
        m.embeds[0].fields.push({ name: '🤖 Bots', value: String(state.accounts.length), inline: true }, { name: '🔔 Alerts on', value: on.join(' · ') || 'none', inline: false });
        await sendDiscord(m, true);
      } return send(res, 200, { ok: true });
      case '/api/update/check': await checkUpdate(); return send(res, 200, { ok: true, update });
      case '/api/update/install': await installUpdate(); return send(res, 200, { ok: true });
      case '/api/start': await startAll(); return send(res, 200, { ok: true });
      case '/api/stop': stopAll(); return send(res, 200, { ok: true });
      case '/api/bot/stop': { const r = runners.get(body.id); if (r) r.stop(); return send(res, 200, { ok: true }); }
      case '/api/bot/restock': { const r = runners.get(body.id); return send(res, 200, { ok: !!(r && r.requestRestock()) }); }
      case '/api/restock': { let n = 0; for (const r of runners.values()) if (r.requestRestock()) n++; note(`restock requested for ${n} bot(s)`); return send(res, 200, { ok: true, bots: n }); }
      case '/api/bot/chat': { const r = runners.get(body.id); return send(res, 200, { ok: !!(r && r.say(body.text)) }); }
      case '/api/bot/start': { const r = runners.get(body.id); if (r) r.start(); return send(res, 200, { ok: true }); }
      default: return send(res, 404, { error: 'not found' });
    }
  } catch (e) {
    note('error: ' + e.message);
    return send(res, 400, { error: e.message });
  }
});

let port = PORT;
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && port < PORT + 10) {
    console.log(`port ${port} is busy (is the panel already open?), trying ${port + 1}`);
    port++;
    setTimeout(() => server.listen(port, '127.0.0.1'), 200);
  } else if (!started) fatal(e);
});
server.listen(port, '127.0.0.1');
server.on('listening', () => {
  started = true;
  global.__panelPort = port;
  const url = `http://localhost:${port}`;
  note(`panel running at ${url} (keep this window open)`);
  if (state.settings.schematic) loadSchematic().catch(() => {});
  if (!process.env.PANEL_APP) openUrl(url);
  note(`version ${VERSION}${RUNNING_UPDATE ? ' (updated)' : ''}`);
  if (!process.env.PANEL_NO_UPDATE) {
    checkUpdate().then(u => { if (u.available) note(`update available: ${u.latest}${u.needsFull ? ' (needs a full download)' : ' - press Install in the banner'}`); });
    setInterval(checkUpdate, 30 * 60000);
  }
});


process.on('unhandledRejection', e => note('crash avoided: ' + (e && e.message)));
