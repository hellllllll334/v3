// VPS mode: the panel is reachable from anywhere, so it uses HTTPS (self-signed certificate)
// and a password. Sessions are kept in a cookie for 30 days.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const SESSION_DAYS = 30

class Auth {
  constructor (dataDir) {
    this.file = path.join(dataDir, 'vps-auth.json')
    this.certFile = path.join(dataDir, 'vps-cert.json')
    this.data = { hash: null, salt: null, sessions: {} }
    try { this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) } } catch (e) {}
    this.fails = new Map() // ip -> [times]
  }

  save () {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 })
  }

  hasPassword () { return !!this.data.hash }

  /** Make a new random password, save its hash, log everyone out. Returns the password. */
  newPassword () {
    const words = crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 12)
    this.setPassword(words)
    return words
  }

  setPassword (pw) {
    const salt = crypto.randomBytes(16).toString('hex')
    this.data.salt = salt
    this.data.hash = crypto.scryptSync(pw, salt, 32).toString('hex')
    this.data.sessions = {}
    this.save()
  }

  check (pw) {
    if (!this.data.hash) return false
    const h = crypto.scryptSync(String(pw), this.data.salt, 32)
    return crypto.timingSafeEqual(h, Buffer.from(this.data.hash, 'hex'))
  }

  /** Too many wrong passwords from this IP recently? */
  limited (ip) {
    const now = Date.now()
    const list = (this.fails.get(ip) || []).filter(t => now - t < 10 * 60000)
    this.fails.set(ip, list)
    return list.length >= 8
  }

  failed (ip) { (this.fails.get(ip) || this.fails.set(ip, []).get(ip)).push(Date.now()) }

  newSession () {
    const token = crypto.randomBytes(32).toString('hex')
    const id = crypto.createHash('sha256').update(token).digest('hex')
    this.data.sessions[id] = Date.now() + SESSION_DAYS * 86400000
    for (const [k, exp] of Object.entries(this.data.sessions)) if (exp < Date.now()) delete this.data.sessions[k]
    this.save()
    return token
  }

  endSession (token) {
    const id = crypto.createHash('sha256').update(String(token)).digest('hex')
    delete this.data.sessions[id]
    this.save()
  }

  tokenFrom (req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)skyp=([a-f0-9]{64})/)
    return m ? m[1] : null
  }

  loggedIn (req) {
    const t = this.tokenFrom(req)
    if (!t) return false
    const id = crypto.createHash('sha256').update(t).digest('hex')
    const exp = this.data.sessions[id]
    return !!exp && exp > Date.now()
  }

  cookie (token) {
    return `skyp=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`
  }

  /** Self-signed certificate, made once and kept. */
  cert () {
    try {
      const c = JSON.parse(fs.readFileSync(this.certFile, 'utf8'))
      if (c.private && c.cert) return c
    } catch (e) {}
    const selfsigned = require('selfsigned')
    const pems = selfsigned.generate([{ name: 'commonName', value: 'Sky Builder Panel' }], { days: 3650, keySize: 2048, algorithm: 'sha256' })
    const c = { private: pems.private, cert: pems.cert, fingerprint: pems.fingerprint }
    fs.writeFileSync(this.certFile, JSON.stringify(c), { mode: 0o600 })
    return c
  }
}

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Sky Builder Panel</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin:0; background:#0b0b0f; color:#ecebf3; font:15px/1.45 "Segoe UI", system-ui, sans-serif; display:grid; place-items:center; min-height:100vh }
  .box { background:#15151c; border:1px solid #2a2a36; border-radius:12px; padding:22px; width:min(340px, 90vw) }
  h1 { color:#ff5fae; font-size:20px; margin:0 0 4px } p { color:#8d8aa3; font-size:13px; margin:0 0 14px }
  input { width:100%; box-sizing:border-box; background:#1d1d27; color:#ecebf3; border:1px solid #2a2a36; border-radius:8px; padding:10px; font:inherit }
  button { width:100%; margin-top:10px; background:#ff5fae; color:#111; border:0; border-radius:8px; padding:10px; font:inherit; font-weight:600; cursor:pointer }
  #err { color:#ef5b67; font-size:13px; min-height:18px; margin-top:8px }
</style></head><body>
<form class="box" onsubmit="go(event)">
  <h1>Sky Builder Panel</h1><p>VPS mode. Enter the panel password.</p>
  <input type="password" id="pw" autofocus autocomplete="current-password" placeholder="Password">
  <button>Log in</button><div id="err"></div>
</form>
<script>
async function go (e) {
  e.preventDefault()
  const r = await fetch('/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sky-Panel': '1' }, body: JSON.stringify({ password: document.getElementById('pw').value }) })
  if (r.ok) location.href = '/'
  else document.getElementById('err').textContent = (await r.json().catch(() => ({}))).error || 'Wrong password'
}
</script></body></html>`

module.exports = { Auth, LOGIN_PAGE }
