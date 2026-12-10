// The panel's web page (served by panel.js on localhost only).
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>6b6t Builder Panel</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#0b0b0f; --card:#15151c; --card2:#1d1d27; --line:#2a2a36; --text:#ecebf3; --muted:#8d8aa3;
          --pink:#ff5fae; --pink2:#ff8cc6; --green:#3ecf8e; --red:#ef5b67; --yellow:#f2b84b; --blue:#6aa7ff; }
  * { box-sizing:border-box }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 "Segoe UI", system-ui, sans-serif }
  header { display:flex; align-items:center; gap:12px; padding:14px 20px; border-bottom:1px solid var(--line) }
  header h1 { margin:0; font-size:19px; color:var(--pink) }
  header .sub { color:var(--muted); font-size:12px }
  main { display:grid; grid-template-columns:360px 1fr; gap:16px; padding:16px 20px; height:calc(100vh - 60px) }
  .col { overflow:auto }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px; margin-bottom:10px }
  h2 { font-size:13px; text-transform:uppercase; letter-spacing:.6px; color:var(--muted); margin:0 0 8px }
  .row { display:flex; align-items:center; gap:8px }
  .grow { flex:1 }
  .muted { color:var(--muted); font-size:12px }
  .pill { font-size:11px; padding:2px 8px; border-radius:99px; background:var(--card2); color:var(--muted); white-space:nowrap }
  .pill.on { color:var(--green) } .pill.warn { color:var(--yellow) } .pill.bad { color:var(--red) }
  .pill.cracked { color:var(--pink2) } .pill.premium { color:var(--blue) }
  .bar { height:6px; background:var(--card2); border-radius:9px; overflow:hidden; margin-top:8px }
  .bar > div { height:100%; background:linear-gradient(90deg,var(--pink),var(--pink2)); transition:width .4s }
  button { background:var(--card2); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 12px; cursor:pointer; font:inherit }
  button:hover { border-color:var(--pink) }
  button.go { background:var(--pink); color:#111; border-color:var(--pink); font-weight:600 }
  button.stop { background:var(--red); border-color:var(--red); color:#fff; font-weight:600 }
  button.small { padding:3px 9px; font-size:12px }
  input, select { background:var(--card2); color:var(--text); border:1px solid var(--line); border-radius:7px; padding:6px 8px; font:inherit; width:100% }
  input:focus, select:focus { outline:none; border-color:var(--pink) }
  label { display:block; font-size:12px; color:var(--muted); margin:8px 0 3px }
  .grid3 { display:grid; grid-template-columns:repeat(3,1fr); gap:6px }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:8px }
  .acc { display:flex; align-items:center; gap:8px; padding:7px 0; border-bottom:1px solid var(--line) }
  .acc:last-child { border-bottom:0 }
  .acc input[type=checkbox] { width:auto; accent-color:var(--pink) }
  .bots { display:grid; grid-template-columns:repeat(auto-fill,minmax(330px,1fr)); gap:10px }
  .log { background:#08080b; border:1px solid var(--line); border-radius:8px; padding:8px; height:150px; overflow:auto;
         font:12px/1.4 Consolas, monospace; color:#c9c6da; white-space:pre-wrap; margin-top:8px }
  .log.big { height:220px }
  .stat { font-size:12px; color:var(--muted) }
  .stat b { color:var(--text); font-weight:600 }
  .toast { position:fixed; bottom:16px; right:16px; background:var(--card2); border:1px solid var(--pink); padding:10px 14px; border-radius:9px; display:none }

  header { padding:12px 20px }
  main.simple { display:block; height:auto; max-width:920px; margin:0 auto; padding:18px 20px 40px }
  h2 { display:flex; align-items:center; gap:8px; font-size:14px; text-transform:none; letter-spacing:0; color:var(--text) }
  .num { display:inline-grid; place-items:center; width:22px; height:22px; border-radius:50%; background:var(--pink); color:#111; font-size:12px; font-weight:700 }
  .addrow { display:flex; gap:8px; margin-top:8px }
  .addrow > select { width:auto; min-width:110px }
  .addrow > button, .addrow > .btn { white-space:nowrap }
  .btn { display:inline-flex; align-items:center; background:var(--card2); border:1px solid var(--line); border-radius:8px; padding:7px 12px; cursor:pointer; color:var(--text); margin:0; font-size:14px }
  .btn:hover { border-color:var(--pink) }
  .btn input { display:none }
  .startrow { display:flex; align-items:stretch; gap:10px; margin:14px 0; height:auto }
  button.big { flex:1 1 auto; height:52px; padding:0 13px; font-size:16px; border-radius:10px }
  button.stop.big { flex:0 0 140px }
  button.ghost { background:transparent; border-color:transparent; color:var(--muted) }
  button.ghost:hover { color:var(--text); border-color:var(--line) }
  .bots { grid-template-columns:repeat(auto-fill,minmax(280px,1fr)) }
  details > summary { cursor:pointer; color:var(--muted); font-size:13px; list-style:none }
  details > summary::before { content:'▸ '; }
  details[open] > summary::before { content:'▾ '; }
  .check { display:flex; align-items:center; gap:8px; color:var(--text); font-size:13px; margin:4px 0 }
  .check input { width:auto; accent-color:var(--pink) }
  .pct { font-size:22px; font-weight:700; color:var(--pink2) }
  .pct.big { font-size:34px }
  .modal { position:fixed; inset:0; background:rgba(0,0,0,.6); z-index:20; overflow:auto }
  .pl { padding:10px; border:1px solid var(--line); border-radius:9px; margin-bottom:8px; cursor:pointer }
  .pl:hover { border-color:var(--pink) }
  .pl.bad { opacity:.5; cursor:default }
  .bar.thick { height:12px; margin-top:6px }
  #shade { position:fixed; inset:0; background:rgba(0,0,0,.5); display:none; z-index:9 }
  #shade.open { display:block }
  #settings { position:fixed; top:0; right:0; bottom:0; width:400px; max-width:100%; background:var(--bg); border-left:1px solid var(--line);
              transform:translateX(100%); transition:transform .2s; z-index:10; display:flex; flex-direction:column }
  #settings.open { transform:none }
  .drawerhead { display:flex; align-items:center; padding:12px 16px; border-bottom:1px solid var(--line) }
  .drawerhead h1 { margin:0; font-size:17px; color:var(--pink) }
  .drawerbody { flex:1; overflow:auto; padding:14px 16px }
  .drawerfoot { padding:12px 16px; border-top:1px solid var(--line) }
</style>
</head>
<body>
<header>
  <h1>6b6t Builder</h1>
  <span class="muted" id="verText" style="margin-left:6px"></span>
  <span class="grow"></span>
  <button class="ghost" onclick="toggleSettings(true)">⚙ Settings</button>
</header>
<main class="simple">
  <section class="card" id="updBanner" style="display:none;border-color:var(--pink)">
    <div class="row"><span class="grow" id="updText"></span><button class="go" id="updBtn" onclick="installUpdate()">Install &amp; restart</button></div>
  </section>
  <section class="card">
    <h2><span class="num">1</span> Accounts</h2>
    <div id="accounts"></div>
    <div class="addrow">
      <select id="a_auth" onchange="authChanged()">
        <option value="offline">Cracked</option>
        <option value="microsoft">Premium</option>
      </select>
      <input id="a_user" placeholder="Username">
      <input id="a_pass" type="password" placeholder="/login password (optional)">
      <button onclick="addAccount()">Add</button>
    </div>
    <div id="msnote" class="muted" style="display:none;margin-top:6px">Premium: type the account's email. On first start the bot's log shows a link and a code to sign in with. It's remembered after that.</div>
  </section>

  <section class="card">
    <h2><span class="num">2</span> What to build</h2>
    <div class="addrow">
      <select id="s_schematic" onchange="saveSettings({schematic:this.value})"></select>
      <label class="btn">Upload…<input type="file" id="upload" accept=".litematic,.litematica,.schem,.schematic" onchange="upload(this.files[0])"></label>
    </div>
    <div id="schemInfo" class="muted" style="margin-top:6px"></div>
    <button style="margin-top:10px;width:100%" onclick="openLitematica()">📐 Use my Litematica placement</button>
    <label>Litematica placement origin (M → Schematic Placements → Configure)</label>
    <div class="grid3"><input id="o_x" placeholder="x" onchange="saveOrigin()"><input id="o_y" placeholder="y" onchange="saveOrigin()"><input id="o_z" placeholder="z" onchange="saveOrigin()"></div>
    <div class="grid2" style="margin-top:6px">
      <div><label>Rotation</label><select id="s_rotation" onchange="saveSettings({rotation:this.value})">
        <option value="NONE">None</option><option value="CLOCKWISE_90">90° clockwise</option><option value="CLOCKWISE_180">180°</option><option value="COUNTERCLOCKWISE_90">90° counter-clockwise</option></select></div>
      <div><label>Mirror</label><select id="s_mirror" onchange="saveSettings({mirror:this.value})">
        <option value="NONE">None</option><option value="LEFT_RIGHT">Left-right</option><option value="FRONT_BACK">Front-back</option></select></div>
    </div>
    <div id="subNote" class="muted" style="margin-top:6px"></div>
  </section>

  <div id="litePick" class="modal" style="display:none">
    <div class="card" style="max-width:560px;margin:60px auto;max-height:80vh;overflow:auto">
      <div class="row"><h2 class="grow" style="margin:0">Your Litematica placements</h2><button class="ghost" onclick="$('litePick').style.display='none'">✕</button></div>
      <div class="muted" style="margin:6px 0 10px">Read from your Minecraft config. Newest first. Pick the one to build.</div>
      <div id="liteList"></div>
      <label>Not finding it? Your Litematica config folder (e.g. a Prism/Modrinth instance's config\\litematica)</label>
      <div class="addrow"><input id="s_litematicaDir" placeholder="leave empty to search the usual places"><button onclick="saveSettings({litematicaDir:$('s_litematicaDir').value}); openLitematica()">Search</button></div>
    </div>
  </div>

  <section class="startrow">
    <button class="go big" onclick="post('/api/start')">▶ Start building</button>
    <button class="big" style="flex:0 0 150px" onclick="post('/api/restock').then(j => j && j.bots != null && toast(j.bots ? 'restocking ' + j.bots + ' bot(s)' : 'no running bots to restock'))" title="Send every bot to the refill / elytra chests now">⟳ Restock all</button>
    <button class="stop big" onclick="post('/api/stop')">■ Stop</button>
  </section>

  <section class="card" id="you" style="display:none">
    <div class="row"><span class="grow" id="youText"></span>
    <button class="small" onclick="post('/api/come').then(j => j && j.bots != null && toast(j.bots ? 'sending ' + j.bots + ' bot(s) to you' : 'no bots are in game'))" title="Every bot in game flies or walks to where you are">📍 Bring bots to me</button></div>
  </section>

  <section class="card" id="overall" style="display:none">
    <div class="row"><b class="grow">Overall</b><span class="muted" id="ovText"></span></div>
    <div class="row" style="margin-top:4px"><span class="pct big" id="ovPct">0%</span></div>
    <div class="bar thick"><div id="ovBar"></div></div>
  </section>

  <div class="bots" id="bots"></div>

  <details class="card">
    <summary>Panel log</summary>
    <div class="log big" id="events"></div>
  </details>
</main>

<div id="shade" onclick="toggleSettings(false)"></div>
<aside id="settings">
  <div class="drawerhead"><h1>Settings</h1><span class="grow"></span><button class="ghost" onclick="toggleSettings(false)">✕</button></div>
  <div class="drawerbody">
    <div class="card">
      <h2>Discord alerts</h2>
      <label>Bot token (discord.com/developers → your app → Bot → Reset Token)</label>
      <input id="s_discordToken" type="password" placeholder="paste your bot token" autocomplete="off">
      <label>Channel ID (Discord settings → Advanced → Developer Mode on, then right-click the channel → Copy Channel ID)</label>
      <div class="addrow"><input id="s_discordChannel" placeholder="e.g. 1187654321098765432"><button onclick="testDiscord()">Test</button></div>
      <div class="muted" style="margin-top:6px">The bot must be in your server with permission to send messages in that channel. Or leave these empty and use a webhook link instead:</div>
      <input id="s_discordWebhook" placeholder="https://discord.com/api/webhooks/... (optional)" style="margin-top:6px">
      <div id="discordEvents" class="grid2" style="margin-top:8px"></div>
    </div>

    <div class="card">
      <h2>Staying alive</h2>
      <label class="check"><input type="checkbox" id="s_autoEat"> Eat when hungry</label>
      <div class="grid2"><div><label>Eat when hunger is below (of 20)</label><input id="s_eatBelow" type="number" min="1" max="19"></div></div>
      <label class="check"><input type="checkbox" id="s_autoTotem"> Keep a totem in the off-hand</label>
      <label class="check"><input type="checkbox" id="s_autoDefend"> Fight hostile mobs that come close</label>
      <div class="grid2"><div><label>Fight mobs within (blocks)</label><input id="s_defendRange" type="number" min="2" max="8" step="0.5"></div></div>
      <div class="muted">Uses the best sword/axe it has (give bots a sword). Leaves endermen, piglins and other neutral mobs alone. Never eats chorus fruit, rotten flesh, spider eyes, poisonous potatoes or pufferfish. Golden apples only when health is low.</div>
    </div>

    <div class="card">
      <h2>Move settings</h2>
      <div class="muted" style="margin-bottom:8px">Save everything (settings, accounts, /login passwords and premium logins) to one file, then import it in another copy of the panel. Old panel.json files work too. Keep the file private: it has your passwords in it.</div>
      <div class="grid2">
        <a class="btn" href="/api/export" download="6b6t-builder-settings.json" style="justify-content:center;text-decoration:none">⬇ Export settings</a>
        <label class="btn" style="justify-content:center">⬆ Import settings<input type="file" accept=".json" onchange="importSettings(this.files[0]); this.value=''"></label>
      </div>
    </div>

    <div class="card">
      <h2>Server</h2>
      <label>Host (separate several with commas)</label><input id="s_host">
      <div class="grid2">
        <div><label>Port</label><input id="s_port" type="number"></div>
        <div><label>Version</label><input id="s_version"></div>
      </div>
    </div>

    <div class="card">
      <h2>Joining</h2>
      <div class="grid2">
        <div><label>Wait after login (ms)</label><input id="s_joinWaitMs" type="number"></div>
        <div><label>Delay between bots (ms)</label><input id="s_staggerMs" type="number"></div>
        <div><label>Portals (cracked)</label><input id="s_portalWalks" type="number" min="0"></div>
        <div><label>Portals (premium)</label><input id="s_portalWalksPremium" type="number" min="0"></div>
        <div><label>Give up on a portal after (s)</label><input id="s_portalTimeoutSec" type="number"></div>
        <div><label>/home command (after dying)</label><input id="s_homeCommand" placeholder="/home build" title="If a bot dies and respawns at spawn, it sends this to get back. Set a home at the build site with each bot first."></div>
      </div>
    </div>

    <div class="card">
      <h2>Travel</h2>
      <select id="s_travelMode">
        <option value="control">Elytra fly (Control, no rockets)</option>
        <option value="elytra">Elytra + rockets</option>
        <option value="walk">Walk only</option>
      </select>
      <div class="grid2">
        <div><label>Fly speed (0.6 = 12 blocks/s, max 1)</label><input id="s_speed" type="number" step="0.05" min="0.1" max="1" title="Top speed. If 6b6t pulls a bot back it slows down by itself, then speeds up again when the flight is smooth."></div>
        <div><label>Down speed</label><input id="s_verticalSpeed" type="number" step="0.05"></div>
        <div><label>Climb speed (0.3 = 6 blocks/s)</label><input id="s_climbSpeed" type="number" step="0.05" min="0.06" max="0.6" title="How fast bots fly upward. Slows down by itself if 6b6t pulls a bot back."></div>
        <div><label>Fly if further than</label><input id="s_minFlyDistance" type="number"></div>
      </div>
    </div>

    <div class="card">
      <h2>Building</h2>
      <div class="grid2">
        <div><label>Split work along</label><select id="s_splitAxis"><option value="x">X strips</option><option value="z">Z strips</option></select></div>
        <div><label>Place delay (ms)</label><input id="s_placeDelayMs" type="number"></div>
      </div>
    </div>

    <div class="card">
      <h2>Refill chest</h2>
      <label class="check"><input type="checkbox" id="s_refillEnabled"> Refill blocks from a chest of shulkers</label>
      <label>Chest x y z</label>
      <div class="grid3"><input id="r_x" placeholder="x"><input id="r_y" placeholder="y"><input id="r_z" placeholder="z"></div>
      <label>Used shulkers</label>
      <select id="s_dropMode"><option value="away">Throw away from the chest</option><option value="spot">Drop at a spot</option></select>
      <div class="grid3" style="margin-top:6px"><input id="d_x" placeholder="x"><input id="d_y" placeholder="y"><input id="d_z" placeholder="z"></div>
    </div>

    <div class="card">
      <h2>Elytra chest</h2>
      <label class="check"><input type="checkbox" id="s_elytraRestockEnabled"> Get new elytras from a chest</label>
      <label>Chest x y z</label>
      <div class="grid3"><input id="e_x" placeholder="x"><input id="e_y" placeholder="y"><input id="e_z" placeholder="z"></div>
      <div class="grid2">
        <div><label>Swap below (of 432)</label><input id="s_elytraMinDurability" type="number" min="1" max="431"></div>
        <div><label>Worn elytra</label><select id="s_wornElytraMode"><option value="chest">Back in chest</option><option value="drop">Drop it</option><option value="keep">Keep it</option></select></div>
      </div>
    </div>
  </div>
  <div class="drawerfoot"><button class="go" style="width:100%" onclick="saveForm(); toggleSettings(false)">Save</button></div>
</aside>
<div class="toast" id="toast"></div>

<script>
let S = null, formLoaded = false, lastRev = 0;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

function toast (msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', 3500); }

async function post (url, body) {
  const r = await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (j.error) toast(j.error);
  refresh();
  return j;
}

async function installUpdate () {
  $('updBtn').disabled = true; $('updBtn').textContent = 'Installing…';
  const j = await post('/api/update/install');
  if (j.error) { $('updBtn').disabled = false; $('updBtn').textContent = 'Install & restart'; return; }
  $('updText').textContent = 'Restarting with the new version…';
  setTimeout(() => location.reload(), 6000);
}

function toggleSettings (open) {
  $('settings').classList.toggle('open', open); $('shade').classList.toggle('open', open);
  if (open) { formLoaded = false; refresh(); }
}

const EVENTS = { complete: 'Whole build complete', done: 'A bot finished its part', verify: 'Needs verifying (with link)', stopped: 'Bot stopped (kick, password…)', missing: 'Out of blocks', chest: 'A chest is empty', death: 'Bot died', totem: 'Totem used', nofood: 'Hungry, no food' };
async function testDiscord () {
  await post('/api/settings', { discordWebhook: $('s_discordWebhook').value.trim(), discordToken: $('s_discordToken').value.trim(), discordChannel: $('s_discordChannel').value.trim() });
  const j = await post('/api/discord/test');
  if (!j.error) toast('sent a test message to Discord');
}

async function importSettings (file) {
  if (!file) return;
  if (!confirm('Replace the settings and accounts here with the ones in ' + file.name + '? Running bots will stop.')) return;
  const r = await fetch('/api/import', { method: 'POST', body: file });
  const j = await r.json().catch(() => ({}));
  if (j.error) toast(j.error); else toast('imported ' + j.accounts + ' accounts' + (j.profiles ? ' and premium logins' : ''));
  formLoaded = false; refresh();
}

async function openLitematica () {
  $('litePick').style.display = 'block';
  $('liteList').innerHTML = '<div class="muted">Looking…</div>';
  const j = await (await fetch('/api/litematica')).json();
  if (!j.placements.length) {
    $('liteList').innerHTML = '<div class="muted">No saved placements found' + (j.dirs.length ? ' in ' + j.dirs.map(esc).join(', ') : '') +
      '. In Minecraft, create the placement, then leave the world/server once so Litematica saves it.</div>';
    return;
  }
  const rotName = { NONE: '', CLOCKWISE_90: ' · rotated 90°', CLOCKWISE_180: ' · rotated 180°', COUNTERCLOCKWISE_90: ' · rotated -90°' };
  $('liteList').innerHTML = j.placements.map(p =>
    '<div class="pl' + (p.schematicFound ? '' : ' bad') + '" ' + (p.schematicFound ? 'onclick="useLite(\\'' + p.id + '\\')"' : '') + '>' +
    '<div class="row"><b class="grow">' + esc(p.name) + '</b><span class="pill">' + esc(p.world) + '</span></div>' +
    '<div class="muted">' + p.origin.x + ' ' + p.origin.y + ' ' + p.origin.z + (rotName[p.rotation] || '') + (p.mirror !== 'NONE' ? ' · mirrored' : '') +
    (p.schematicFound ? '' : ' · <span style="color:var(--red)">schematic file missing</span>') + '</div></div>').join('');
}

async function useLite (id) {
  const j = await post('/api/litematica/use', { id });
  if (!j.error) { $('litePick').style.display = 'none'; formLoaded = false; toast('placement loaded'); refresh(); }
}

function saveOrigin () {
  post('/api/settings', { origin: { x: Number($('o_x').value), y: Number($('o_y').value), z: Number($('o_z').value) } });
}

function authChanged () {
  const prem = $('a_auth').value === 'microsoft';
  $('a_pass').style.display = prem ? 'none' : '';
  $('msnote').style.display = prem ? '' : 'none';
  $('a_user').placeholder = prem ? 'Email' : 'Username';
}

async function addAccount () {
  const j = await post('/api/account/add', { auth: $('a_auth').value, username: $('a_user').value, password: $('a_pass').value });
  if (!j.error) { $('a_user').value = ''; $('a_pass').value = ''; }
}

async function upload (file) {
  if (!file) return;
  toast('uploading ' + file.name + '...');
  const r = await fetch('/api/upload?name=' + encodeURIComponent(file.name), { method:'POST', body: file });
  const j = await r.json(); if (j.error) toast(j.error); else toast('uploaded');
  $('upload').value = ''; formLoaded = false; refresh();
}

function saveSettings (obj) { post('/api/settings', obj).then(() => { formLoaded = false; }); }

function saveForm () {
  const num = id => Number($(id).value);
  saveSettings({
    host: $('s_host').value, port: num('s_port'), version: $('s_version').value, staggerMs: num('s_staggerMs'),
    joinWaitMs: num('s_joinWaitMs'), portalWalks: num('s_portalWalks'), portalWalksPremium: num('s_portalWalksPremium'), portalTimeoutSec: num('s_portalTimeoutSec'), homeCommand: $('s_homeCommand').value.trim(),
    origin: { x: num('o_x'), y: num('o_y'), z: num('o_z') }, splitAxis: $('s_splitAxis').value,
    travelMode: $('s_travelMode').value, speed: num('s_speed'), verticalSpeed: num('s_verticalSpeed'), climbSpeed: num('s_climbSpeed'),
    minFlyDistance: num('s_minFlyDistance'), placeDelayMs: num('s_placeDelayMs'),
    discordWebhook: $('s_discordWebhook').value.trim(),
    discordToken: $('s_discordToken').value.trim(), discordChannel: $('s_discordChannel').value.trim(),
    discordEvents: Object.fromEntries([...document.querySelectorAll('[data-ev]')].map(x => [x.dataset.ev, x.checked])),
    autoEat: $('s_autoEat').checked, eatBelow: num('s_eatBelow'), autoTotem: $('s_autoTotem').checked, autoDefend: $('s_autoDefend').checked, defendRange: num('s_defendRange'),
    elytraRestockEnabled: $('s_elytraRestockEnabled').checked, elytraMinDurability: num('s_elytraMinDurability'), wornElytraMode: $('s_wornElytraMode').value,
    elytraChest: { x: $('e_x').value, y: $('e_y').value, z: $('e_z').value },
    refillEnabled: $('s_refillEnabled').checked, dropMode: $('s_dropMode').value,
    refillChest: { x: $('r_x').value, y: $('r_y').value, z: $('r_z').value },
    dropSpot: { x: $('d_x').value, y: $('d_y').value, z: $('d_z').value }
  });
  toast('saved');
}

function fillForm () {
  const s = S.settings;
  for (const k of ['host','port','version','staggerMs','joinWaitMs','portalWalks','portalWalksPremium','portalTimeoutSec','homeCommand','splitAxis','travelMode','speed','verticalSpeed','climbSpeed','minFlyDistance','placeDelayMs'])
    if ($('s_' + k)) $('s_' + k).value = s[k];
  $('o_x').value = s.origin.x; $('o_y').value = s.origin.y; $('o_z').value = s.origin.z;
  $('s_rotation').value = s.rotation || 'NONE'; $('s_mirror').value = s.mirror || 'NONE'; $('s_litematicaDir').value = s.litematicaDir || '';
  const subs = Object.entries(s.subRegions || {}).filter(([, v]) => v.rotation !== 'NONE' || v.mirror !== 'NONE');
  $('subNote').textContent = Object.keys(s.subRegions || {}).length ? 'Using the sub-region positions from your Litematica placement' + (subs.length ? ' (some sub-regions rotated)' : '') + '.' : '';
  $('s_discordWebhook').value = s.discordWebhook || '';
  $('s_discordToken').value = s.discordToken || ''; $('s_discordChannel').value = s.discordChannel || '';
  $('discordEvents').innerHTML = Object.entries(EVENTS).map(([k, label]) => '<label class="check"><input type="checkbox" data-ev="' + k + '"' + ((s.discordEvents || {})[k] !== false ? ' checked' : '') + '> ' + label + '</label>').join('');
  $('s_autoEat').checked = s.autoEat !== false; $('s_eatBelow').value = s.eatBelow || 14; $('s_autoTotem').checked = s.autoTotem !== false;
  $('s_autoDefend').checked = s.autoDefend !== false; $('s_defendRange').value = s.defendRange || 4;
  $('s_elytraRestockEnabled').checked = !!s.elytraRestockEnabled; $('s_elytraMinDurability').value = s.elytraMinDurability; $('s_wornElytraMode').value = s.wornElytraMode || 'chest';
  $('e_x').value = s.elytraChest.x; $('e_y').value = s.elytraChest.y; $('e_z').value = s.elytraChest.z;
  $('s_refillEnabled').checked = !!s.refillEnabled; $('s_dropMode').value = s.dropMode || 'away';
  $('r_x').value = s.refillChest.x; $('r_y').value = s.refillChest.y; $('r_z').value = s.refillChest.z;
  $('d_x').value = s.dropSpot.x; $('d_y').value = s.dropSpot.y; $('d_z').value = s.dropSpot.z;
  $('s_schematic').innerHTML = '<option value="">— pick or upload —</option>' +
    S.schematics.map(f => '<option' + (f === s.schematic ? ' selected' : '') + '>' + esc(f) + '</option>').join('');
  formLoaded = true;
}

function pillFor (st) {
  if (/building/.test(st)) return 'on';
  if (/done/.test(st)) return 'on';
  if (/needs verification|wrong|gave up|premium|too many|IP in|expired/.test(st)) return 'bad';
  if (/missing|reconnect|connecting|travel|waiting|portal|refill|restock|cooldown|logging/.test(st)) return 'warn';
  if (/stopped/.test(st)) return '';
  return 'bad';
}

function render () {
  if ((!formLoaded || S.settingsRev !== lastRev) && !$('settings').contains(document.activeElement)) { lastRev = S.settingsRev; fillForm(); }
  const me = S.player;
  $('you').style.display = me ? '' : 'none';
  if (me) $('youText').innerHTML = '<b>' + esc(me.name) + '</b> <span class="muted">(you, from Meteor)</span> · ' + me.x + ' ' + me.y + ' ' + me.z + ' · ' + esc(me.dim || '?');
  const sc = S.schematic;
  $('schemInfo').innerHTML = sc ? '<b>' + esc(sc.file) + '</b> · ' + sc.blocks + ' blocks · size ' + esc(sc.size) +
    '<br>' + Object.entries(sc.counts).sort((a,b) => b[1]-a[1]).slice(0, 8).map(([n,c]) => esc(n) + ' ×' + c).join(', ') : 'no schematic loaded';

  $('accounts').innerHTML = S.accounts.length ? S.accounts.map(a =>
    '<div class="acc"><input type="checkbox" ' + (a.enabled ? 'checked' : '') + ' onchange="post(\\'/api/account/toggle\\',{id:\\'' + a.id + '\\',enabled:this.checked})">' +
    '<span class="grow">' + esc(a.username) + '</span>' +
    '<span class="pill ' + (a.auth === 'microsoft' ? 'premium">premium' : 'cracked">cracked' + (a.hasPassword ? ' · /login' : '')) + '</span>' +
    '<button class="small" onclick="if(confirm(\\'Remove ' + esc(a.username) + '?\\'))post(\\'/api/account/remove\\',{id:\\'' + a.id + '\\'})">✕</button></div>'
  ).join('') : '<div class="muted">No accounts yet. Add cracked or premium accounts below — every ticked account builds its own strip.</div>';

  const ids = Object.keys(S.bots);
  // overall progress across every bot
  const u = S.update || {};
  $('verText').textContent = u.current ? 'v' + u.current : '';
  $('updBanner').style.display = u.available ? '' : 'none';
  if (u.available && !u.installing) {
    $('updText').innerHTML = '<b style="color:var(--pink2)">Update ' + esc(u.latest) + '</b> available (you have ' + esc(u.current) + ')' + (u.notes ? ' — ' + esc(u.notes) : '');
    $('updBtn').style.display = u.needsFull ? 'none' : '';
    if (u.needsFull) $('updText').innerHTML += '<br><span class="muted">This one needs a full download of the app.</span>';
  }
  const ov = S.overall;
  $('overall').style.display = ov && ov.total ? '' : 'none';
  if (ov && ov.total) {
    const p = Math.floor(100 * ov.done / ov.total);
    $('ovPct').textContent = p + '%';
    $('ovBar').style.width = p + '%';
    const eta = m => m < 60 ? Math.ceil(m) + ' min' : (m / 60).toFixed(1) + ' h';
    $('ovText').innerHTML = '<b style="color:var(--text)">' + ov.done + ' / ' + ov.total + '</b> blocks in place · ' + ov.already + ' were already there · ' + ov.byBots + ' placed by bots' +
      (ov.perMin ? ' · ' + Math.round(ov.perMin) + ' blocks/min' + (ov.etaMin != null ? ' · <b style="color:var(--pink2)">about ' + eta(ov.etaMin) + ' left</b>' : '') : '') +
      (ov.unseen ? ' · <span style="color:var(--yellow)">' + ov.unseen + ' not checked yet</span>' : '');
  }
  const bots = $('bots');
  if (!ids.length) { bots.innerHTML = '<div class="card muted">Add accounts and a schematic, then press <b>Start building</b>. Each ticked account builds its own part.</div>'; }
  else {
    for (const id of ids) {
      const b = S.bots[id];
      let el = $('bot_' + id);
      if (!el) {
        el = document.createElement('div'); el.className = 'card'; el.id = 'bot_' + id;
        el.innerHTML = '<div class="row"><b class="grow name"></b><span class="pill st"></span></div>' +
          '<div class="row" style="margin-top:8px"><span class="pct">0%</span><span class="grow"></span>' +
          '<button class="small" data-a="restock" title="Go to the refill / elytra chests now">⟳</button><button class="small" data-a="start" title="Start this bot">▶</button><button class="small" data-a="stop" title="Stop this bot">■</button></div>' +
          '<div class="bar"><div></div></div><div class="stat" style="margin-top:6px"></div>' +
          '<div class="verify" style="display:none;margin-top:8px;padding:8px;border:1px solid var(--yellow);border-radius:8px;color:var(--yellow);font-size:12px">' +
          'Verification needed. Open this on this PC, complete it, then press ▶: <a target="_blank" rel="noopener" style="color:var(--pink2);word-break:break-all"></a></div>' +
          '<details style="margin-top:8px"><summary>Log &amp; chat</summary><div class="log"></div>' +
          '<div class="row" style="margin-top:6px"><input class="say" placeholder="Say in chat (e.g. a code it asks for)">' +
          '<button class="small" data-a="say">Send</button></div></details>';
        const sayBox = el.querySelector('.say');
        const sendSay = () => { if (sayBox.value.trim()) { post('/api/bot/chat', { id, text: sayBox.value }); sayBox.value = ''; } };
        el.querySelector('[data-a=say]').onclick = sendSay;
        sayBox.onkeydown = e => { if (e.key === 'Enter') sendSay(); };
        el.querySelector('[data-a=start]').onclick = () => post('/api/bot/start', { id });
        el.querySelector('[data-a=stop]').onclick = () => post('/api/bot/stop', { id });
        el.querySelector('[data-a=restock]').onclick = () => post('/api/bot/restock', { id });
        bots.appendChild(el);
      }
      el.querySelector('.name').textContent = b.username;
      const st = el.querySelector('.st'); st.textContent = b.status; st.className = 'pill st ' + pillFor(b.status);
      const pct = b.total ? Math.round(100 * (b.done || 0) / b.total) : 0;
      el.querySelector('.bar > div').style.width = pct + '%';
      el.querySelector('.pct').textContent = pct + '%';
      el.querySelector('.stat').innerHTML = '<b>' + (b.done || 0) + '</b>/' + b.total + ' done' + ((b.done || 0) > b.placed ? ' (' + b.placed + ' by this bot)' : '') + (b.skipped ? ' · ' + b.skipped + ' skipped' : '') + (b.wrongWay ? ' · <span style="color:var(--yellow)">' + b.wrongWay + ' wrong way</span>' : '') +
        (b.health != null ? ' · ♥ ' + b.health : '') + (b.pos ? ' · ' + esc(b.pos) : '') + (b.flying ? ' · <span style="color:var(--pink2)">flying</span>' : '');
      const vb = el.querySelector('.verify'), va = vb.querySelector('a');
      if (b.verifyUrl) { vb.style.display = ''; if (va.getAttribute('href') !== b.verifyUrl) { va.setAttribute('href', b.verifyUrl); va.textContent = b.verifyUrl; } } else vb.style.display = 'none';
      const log = el.querySelector('.log'); const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
      log.textContent = b.lines.join('\\n'); if (atEnd) log.scrollTop = log.scrollHeight;
    }
    for (const el of [...bots.children]) if (el.id && !S.bots[el.id.slice(4)]) el.remove();
  }
  const ev = $('events'); const atEnd = ev.scrollTop + ev.clientHeight >= ev.scrollHeight - 10;
  ev.textContent = S.events.join('\\n'); if (atEnd) ev.scrollTop = ev.scrollHeight;
}

async function refresh () {
  try { S = await (await fetch('/api/state')).json(); render(); } catch (e) {}
}
refresh(); setInterval(refresh, 1000);
</script>
</body>
</html>`;

module.exports = { PAGE };
