// The panel's web page (served by panel.js on localhost only).
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Sky Builder Panel</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#0b0b0f; --card:#15151c; --card2:#1d1d27; --line:#2a2a36; --text:#ecebf3; --muted:#8d8aa3;
          --pink:#ff5fae; --pink2:#ff8cc6; --green:#3ecf8e; --red:#ef5b67; --yellow:#f2b84b; }
  * { box-sizing: border-box }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 "Segoe UI", system-ui, sans-serif }
  header { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; padding:14px 20px; border-bottom:1px solid var(--line) }
  header h1 { margin:0; font-size:19px; color:var(--pink); letter-spacing:.3px }
  header .sub { color:var(--muted); font-size:12px }
  main { display:grid; grid-template-columns: 330px 1fr; gap:16px; padding:16px 20px; height:calc(100vh - 62px) }
  .col { overflow:auto }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px; margin-bottom:10px }
  .bot { cursor:pointer }
  .bot.sel { border-color:var(--pink) }
  .row { display:flex; align-items:center; gap:8px }
  .grow { flex:1 }
  .name { font-weight:600 }
  .muted { color:var(--muted); font-size:12px }
  .pill { font-size:11px; padding:2px 8px; border-radius:99px; background:var(--card2); color:var(--muted); white-space:nowrap }
  .pill.on { color:var(--green) } .pill.warn { color:var(--yellow) } .pill.bad { color:var(--red) }
  .bar { height:6px; background:var(--card2); border-radius:9px; overflow:hidden; margin-top:8px }
  .bar > div { height:100%; background:linear-gradient(90deg,var(--pink),var(--pink2)) }
  button { background:var(--card2); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 12px; cursor:pointer; font:inherit }
  button:hover { border-color:var(--pink) }
  button.go { background:var(--pink); color:#111; border-color:var(--pink); font-weight:600 }
  button.stop { background:var(--red); border-color:var(--red); color:#fff; font-weight:600 }
  button.small { padding:4px 9px; font-size:12px }
  input, select { background:var(--card2); color:var(--text); border:1px solid var(--line); border-radius:7px; padding:6px 8px; font:inherit; width:100% }
  input:focus, select:focus { outline:none; border-color:var(--pink) }
  label { display:block; font-size:12px; color:var(--muted); margin:8px 0 3px }
  .grid3 { display:grid; grid-template-columns:repeat(3,1fr); gap:6px }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:10px }
  .check { display:flex; align-items:center; gap:6px; margin:6px 0; color:var(--text); font-size:13px }
  .check input { width:auto }
  details summary { cursor:pointer; color:var(--muted); margin-top:10px }
  #log { background:#07070a; border:1px solid var(--line); border-radius:8px; height:280px; overflow:auto; padding:8px 10px;
         font:12px/1.5 Consolas, "Cascadia Mono", monospace; white-space:pre-wrap }
  .verify { background:#2a1f05; border:1px solid var(--yellow); color:var(--yellow); padding:8px 10px; border-radius:8px; margin-bottom:10px }
  .verify a { color:var(--yellow) }
  h2 { font-size:15px; margin:0 0 6px }
  .empty { color:var(--muted); text-align:center; padding:40px 0 }
</style>
</head>
<body>
<header>
  <h1>Sky Builder Panel</h1>
  <span class="sub" id="subline">Builder bots for 6b6t</span>
  <span class="grow"></span>
  <span class="muted" id="countLine"></span>
  <button class="go" onclick="startAll()">Start all</button>
  <button class="stop" onclick="stopAll()">Stop all</button>
  <button onclick="exportBots()" title="Download your bots and schematics to copy them to another panel (like your VPS)">Export</button>
  <button onclick="importBots()" title="Load bots exported from another panel">Import</button>
  <button onclick="fillProxies()">Proxies…</button>
  <button id="logoutBtn" style="display:none" onclick="logout()">Log out</button>
  <button class="go" onclick="addBot()">+ Add bot</button>
</header>
<main>
  <div class="col" id="list"></div>
  <div class="col" id="detail"><div class="empty">Add a bot to get started.</div></div>
</main>
<script>
const H = { 'Content-Type': 'application/json', 'X-Sky-Panel': '1' }
let state = { bots: [], schematics: [], defaults: {} }
let sel = null, lastLine = 0, formFor = null

async function api (method, url, body, raw) {
  const r = await fetch(url, { method, headers: raw ? { 'X-Sky-Panel': '1' } : H, body: raw ? body : body ? JSON.stringify(body) : undefined })
  if (r.status === 401) { location.reload(); throw new Error('logged out') }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { alert(j.error || 'Something went wrong'); throw new Error(j.error) }
  return j
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function pillClass (s) {
  if (/building|online|finished/.test(s)) return 'on'
  if (/verify|refill|waiting|connecting|logging|reconnect|scanning|taking/.test(s)) return 'warn'
  if (/stopped/.test(s)) return ''
  return 'bad'
}

function renderList () {
  const el = document.getElementById('list')
  if (!state.bots.length) { el.innerHTML = '<div class="empty">No bots yet.</div>'; return }
  el.innerHTML = state.bots.map(b => \`
    <div class="card bot \${b.id === sel ? 'sel' : ''}" onclick="pick('\${b.id}')">
      <div class="row">
        <div class="grow"><div class="name">\${esc(b.name || 'New bot')}</div><div class="muted">\${esc(b.username)} \${b.pos ? '&middot; ' + esc(b.pos) : ''}</div></div>
        <span class="pill \${pillClass(b.status)}">\${esc(b.status)}</span>
      </div>
      <div class="bar"><div style="width:\${(b.progress * 100).toFixed(1)}%"></div></div>
      <div class="row" style="margin-top:8px">
        <span class="muted grow">\${b.placed.toLocaleString()} / \${b.total.toLocaleString()} (\${(b.progress * 100).toFixed(1)}%)</span>
        \${b.running ? \`<button class="stop small" onclick="event.stopPropagation(); act('\${b.id}','stop')">Stop</button>\`
                     : \`<button class="go small" onclick="event.stopPropagation(); act('\${b.id}','start')">Start</button>\`}
      </div>
    </div>\`).join('')
}

function posInputs (key, p) {
  p = p || { x: 0, y: 0, z: 0 }
  return '<div class="grid3">' + ['x', 'y', 'z'].map(a => \`<input type="number" data-pos="\${key}" data-axis="\${a}" value="\${p[a]}" placeholder="\${a}">\`).join('') + '</div>'
}
function num (key, v, lab) { return \`<label>\${lab}</label><input type="number" step="any" data-key="\${key}" value="\${esc(v)}">\` }
function chk (key, v, lab) { return \`<label class="check"><input type="checkbox" data-key="\${key}" \${v ? 'checked' : ''}> \${lab}</label>\` }

function renderDetail () {
  const el = document.getElementById('detail')
  const b = state.bots.find(x => x.id === sel)
  if (!b) { el.innerHTML = state.bots.length ? '<div class="empty">Pick a bot on the left.</div>' : '<div class="empty">Add a bot to get started.</div>'; formFor = null; return }
  const verify = b.verifyUrl ? \`<div class="verify">6b6t wants this account verified: <a href="\${esc(b.verifyUrl)}" target="_blank">\${esc(b.verifyUrl)}</a><br>Fill it in yourself; the bot reconnects on its own.</div>\` : ''
  if (formFor === sel) { document.getElementById('verifyBox').innerHTML = verify; return } // don't wipe what you're typing
  formFor = sel; lastLine = 0
  const c = b.cfg
  const schemOpts = ['<option value="">(pick one)</option>'].concat(state.schematics.map(f => \`<option \${f === c.schematic ? 'selected' : ''}>\${esc(f)}</option>\`)).join('')
  el.innerHTML = \`
  <div id="verifyBox">\${verify}</div>
  <div class="grid2">
    <div class="card">
      <h2>Account</h2>
      <label>Bot name (just for you)</label><input data-key="name" value="\${esc(c.name)}" placeholder="Builder 1">
      <label>Minecraft username (cracked)</label><input data-key="username" value="\${esc(c.username)}">
      <label>Password for /login</label><input type="password" data-key="password" value="\${esc(c.password)}">
      <label>Server</label><input data-key="host" value="\${esc(c.host)}">
      <label>Proxy (empty = this machine's IP)</label>
      <div class="row"><input data-key="proxy" class="grow" value="\${esc(c.proxy)}" placeholder="socks5://user:pass@host:port"><button class="small" onclick="testProxy()">Test</button></div>
      <div class="muted" id="proxyNote">Also works: http://host:port or host:port:user:pass</div>
      <h2 style="margin-top:14px">Build</h2>
      <label>Schematic (.schem / .schm / .litematic / .nbt)</label>
      <div class="row"><select data-key="schematic" class="grow">\${schemOpts}</select>
        <button class="small" onclick="upload()">Upload…</button></div>
      <label>Replace blocks (optional)</label><input data-key="replaceBlocks" value="\${esc(c.replaceBlocks)}" placeholder="light_gray_concrete=obsidian">
      <label>Origin (Litematica placement origin)</label>\${posInputs('origin', c.origin)}
      <label>Refill from</label><select data-key="refillMode">
        \${[['chest', 'One supply chest of shulkers'], ['stash', 'Auto stash: search every chest / barrel / shulker nearby']].map(([v, t]) => \`<option value="\${v}" \${(c.refillMode || 'chest') === v ? 'selected' : ''}>\${t}</option>\`).join('')}
      </select>
      <label>Supply chest (shulkers) &middot; used in supply chest mode</label>\${posInputs('supplyChest', c.supplyChest)}
      <label>Stash center &middot; used in auto stash mode</label>\${posInputs('stashCenter', c.stashCenter)}
      \${num('stashRadius', c.stashRadius, 'Stash radius (blocks, max 64)')}
      <label>XP bottle chest (0,0,0 = use the supply chest)</label>\${posInputs('xpChest', c.xpChest)}
      \${num('maxDistance', c.maxDistance, 'Skip blocks further than (blocks)')}
    </div>
    <div class="card">
      <h2>Behaviour</h2>
      <label>Travel</label><select data-key="travelMode">
        \${[['auto', 'Auto: elytra fly (walks to get an elytra if it has none)'], ['hover', 'Elytra fly only'], ['walk', 'Walk']].map(([v, t]) => \`<option value="\${v}" \${(c.travelMode || 'auto') === v ? 'selected' : ''}>\${t}</option>\`).join('')}
      </select>
      \${chk('startAtChest', c.startAtChest, 'Fetch blocks before starting')}
      \${chk('takeEverything', c.takeEverything, 'Take everything out of each shulker')}
      \${chk('airPlace', c.airPlace, 'Air place (for floating builds)')}
      \${chk('openVerifyLinkInBrowser', c.openVerifyLinkInBrowser, 'Open 6b6t verify links in my browser')}
      \${num('flySpeed', c.flySpeed, 'Elytra fly speed on long trips (blocks/tick, 2 = 40 blocks/s)')}
      \${num('hoverSpeed', c.hoverSpeed, 'Hover speed while building (blocks/tick)')}
      \${num('placeDelayMs', c.placeDelayMs, 'Delay between placements (ms)')}
      \${num('stuckSeconds', c.stuckSeconds, 'Skip a block after being stuck this long (s)')}
      <details><summary>More settings</summary>
        \${num('hoverVerticalSpeed', c.hoverVerticalSpeed, 'Hover up/down speed')}
        \${num('flyHeight', c.flyHeight, 'Elytra fly height above the destination')}
        \${num('cruiseFrom', c.cruiseFrom, 'Use fly speed when further than (blocks)')}
        \${num('viewDistance', c.viewDistance, 'View distance in chunks (lower = less RAM per bot)')}
        \${num('stripWidth', c.stripWidth, 'Strip width when bots share a build')}
        \${num('reach', c.reach, 'Reach')}
        \${num('keepFreeSlots', c.keepFreeSlots, 'Keep free inventory slots')}
        \${num('xpReserve', c.xpReserve, 'XP bottles to carry')}
        \${num('xpRefillBelow', c.xpRefillBelow, 'Fetch XP when below')}
        \${num('mendBelow', c.mendBelow, 'Mend elytra below durability')}
        \${num('foodReserve', c.foodReserve, 'Food to carry')}
        \${num('spareElytras', c.spareElytras, 'Spare elytras')}
        \${num('stashRescanMinutes', c.stashRescanMinutes, 'Rescan the stash for new containers every (min)')}
        \${num('stashMaxStops', c.stashMaxStops, 'Max containers to visit per refill')}
        \${num('stashClickDelayMs', c.stashClickDelayMs, 'Delay between stash clicks (ms)')}
        \${num('skipStuckMinutes', c.skipStuckMinutes, 'Retry skipped blocks after (min)')}
        \${num('reconnectSeconds', c.reconnectSeconds, 'Reconnect after (s)')}
        \${num('portalWalks', c.portalWalks, 'Spawn portals to walk through')}
        \${num('portalWalkSeconds', c.portalWalkSeconds, 'Seconds to walk per portal')}
        \${num('rotation', c.rotation, 'Rotation (0/90/180/270)')}
        \${chk('strictStates', c.strictStates, 'Strict block states')}
      </details>
      <div class="row" style="margin-top:14px">
        <button class="go" onclick="saveBot()">Save settings</button>
        <span class="muted" id="savedNote"></span>
        <span class="grow"></span>
        <button onclick="delBot()">Delete bot</button>
      </div>
    </div>
  </div>
  <div class="card">
    <div class="row"><h2 class="grow">Log</h2><span class="muted">Live</span></div>
    <div id="log"></div>
    <div class="row" style="margin-top:8px"><input id="sayBox" placeholder="Say something as the bot (Enter to send)" class="grow"
      onkeydown="if(event.key==='Enter'){sayIt()}"><button onclick="sayIt()">Send</button></div>
  </div>\`
}

function readForm () {
  const out = {}
  document.querySelectorAll('#detail [data-key]').forEach(i => { out[i.dataset.key] = i.type === 'checkbox' ? i.checked : i.value })
  document.querySelectorAll('#detail [data-pos]').forEach(i => { (out[i.dataset.pos] ||= {})[i.dataset.axis] = Number(i.value) || 0 })
  return out
}

async function saveBot () { await api('PUT', '/api/bots/' + sel, readForm()); formFor = null; await refresh() }

// Settings save by themselves a moment after you change anything
let autoTimer = null
document.addEventListener('input', (e) => {
  if (!e.target.closest('#detail') || e.target.id === 'sayBox' || !sel) return
  const forBot = sel
  clearTimeout(autoTimer)
  const note = document.getElementById('savedNote'); if (note) note.textContent = 'Saving…'
  autoTimer = setTimeout(async () => {
    if (forBot !== sel || formFor !== sel) return
    try {
      await api('PUT', '/api/bots/' + sel, readForm())
      const n = document.getElementById('savedNote'); if (n) n.textContent = 'Saved ✓'
    } catch (err) {
      const n = document.getElementById('savedNote'); if (n) n.textContent = 'Not saved: ' + err.message
    }
  }, 800)
})
document.addEventListener('change', (e) => { if (e.target.closest('#detail') && e.target.type !== 'text') e.target.dispatchEvent(new Event('input', { bubbles: true })) })
async function startAll () {
  if (sel && formFor === sel) await api('PUT', '/api/bots/' + sel, readForm())
  const j = await api('POST', '/api/startall')
  alert('Starting ' + j.starting + ' bots, 10 seconds apart (about ' + Math.ceil(j.seconds / 60) + ' min until they are all in).')
  await refresh()
}
async function stopAll () { if (confirm('Stop every bot?')) { await api('POST', '/api/stopall'); await refresh() } }
async function exportBots () {
  if (!confirm('The file has your bot logins in it. Keep it private. Download it?')) return
  const r = await fetch('/api/export', { headers: H })
  const blob = await r.blob()
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sky-builder-bots.json'; a.click()
}
function importBots () {
  const f = document.createElement('input'); f.type = 'file'; f.accept = '.json'
  f.onchange = async () => {
    const file = f.files[0]; if (!file) return
    const j = await api('POST', '/api/import', await file.arrayBuffer(), true)
    formFor = null; await refresh()
    alert('Imported ' + j.bots + ' bots and ' + j.schematics + ' schematics.')
  }
  f.click()
}
async function logout () { await api('POST', '/logout'); location.reload() }
async function testProxy () {
  await api('PUT', '/api/bots/' + sel, readForm())
  const n = document.getElementById('proxyNote'); n.textContent = 'Testing…'
  const j = await api('POST', '/api/bots/' + sel + '/testproxy')
  n.textContent = 'Proxy ' + j.msg; n.style.color = j.ok ? 'var(--green)' : 'var(--red)'
}
async function fillProxies () {
  const text = prompt('Paste your proxies (one per line or separated by spaces). Bots with no proxy get one each, in order.')
  if (!text) return
  const list = text.split(/[\\s,]+/).filter(Boolean)
  let k = 0
  for (const b of state.bots) {
    if (b.cfg.proxy || k >= list.length) continue
    await api('PUT', '/api/bots/' + b.id, { proxy: list[k++] })
  }
  formFor = null; await refresh()
  alert('Gave ' + k + ' bots a proxy.' + (k < list.length ? ' ' + (list.length - k) + ' proxies left over.' : ''))
}
async function delBot () {
  if (!confirm('Delete this bot? (its settings are removed, the account is not touched)')) return
  await api('DELETE', '/api/bots/' + sel); sel = null; formFor = null; await refresh()
}
async function addBot () {
  const j = await api('POST', '/api/bots', { name: 'Builder ' + (state.bots.length + 1) })
  sel = j.id; formFor = null; await refresh()
}
async function act (id, what) {
  if (what === 'start' && id === sel && formFor === sel) await api('PUT', '/api/bots/' + sel, readForm()) // save first
  await api('POST', '/api/bots/' + id + '/' + what); await refresh()
}
function pick (id) { sel = id; formFor = null; renderList(); renderDetail() }
async function sayIt () {
  const box = document.getElementById('sayBox'); if (!box.value) return
  await api('POST', '/api/bots/' + sel + '/say', { text: box.value }); box.value = ''
}
function upload () {
  const f = document.createElement('input'); f.type = 'file'; f.accept = '.schem,.schm,.litematic,.nbt'
  f.onchange = async () => {
    const file = f.files[0]; if (!file) return
    await api('POST', '/api/schematics?name=' + encodeURIComponent(file.name), await file.arrayBuffer(), true)
    await refresh()
    const s = document.querySelector('#detail [data-key=schematic]')
    if (s) { s.innerHTML = state.schematics.map(x => '<option>' + esc(x) + '</option>').join(''); s.value = file.name }
  }
  f.click()
}

let pulling = false
async function pullLog () {
  if (!sel || formFor !== sel || pulling) return
  pulling = true
  try {
    const forBot = sel
    const j = await fetch('/api/bots/' + sel + '/logs?since=' + lastLine).then(r => r.json()).catch(() => null)
    if (!j || forBot !== sel || formFor !== sel) return
    const fresh = j.lines.filter(l => l.n > lastLine) // never show a line twice
    if (!fresh.length) return
    const el = document.getElementById('log'); if (!el) return
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 20
    el.textContent += fresh.map(l => l.line).join('\\n') + '\\n'
    lastLine = fresh[fresh.length - 1].n
    if (atEnd) el.scrollTop = el.scrollHeight
  } finally { pulling = false }
}

async function refresh () {
  const r = await fetch('/api/state').catch(() => null)
  if (!r) return
  if (r.status === 401) { location.reload(); return }
  const j = await r.json().catch(() => null)
  if (!j || !Array.isArray(j.bots)) return
  state = j
  document.getElementById('logoutBtn').style.display = state.vps ? '' : 'none'
  const on = state.bots.filter(b => b.running).length
  document.getElementById('countLine').textContent = on + ' / ' + state.bots.length + ' bots running'
  if (!sel && state.bots.length) sel = state.bots[0].id
  renderList(); renderDetail(); pullLog()
}
refresh(); setInterval(refresh, 1500)
</script>
</body>
</html>`

module.exports = { PAGE }
