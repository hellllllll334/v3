// Connect a bot through a proxy. Accepts:
//   socks5://host:port   socks5://user:pass@host:port   socks4://host:port
//   http://host:port     http://user:pass@host:port
//   host:port            host:port:user:pass   (treated as SOCKS5, the usual proxy-list format)
const net = require('net')
const dns = require('dns').promises
const { SocksClient } = require('socks')

function parseProxy (text) {
  const s = String(text || '').trim()
  if (!s) return null
  let m = s.match(/^(socks5h?|socks4a?|https?):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/]+):(\d+)\/?$/i)
  if (m) {
    const scheme = m[1].toLowerCase()
    return {
      type: scheme.startsWith('socks4') ? 4 : scheme.startsWith('socks') ? 5 : 'http',
      user: m[2] ? decodeURIComponent(m[2]) : '',
      pass: m[3] ? decodeURIComponent(m[3]) : '',
      host: m[4],
      port: Number(m[5])
    }
  }
  m = s.match(/^([^:\s]+):(\d+)(?::([^:\s]+):(\S+))?$/)
  if (m) return { type: 5, host: m[1], port: Number(m[2]), user: m[3] || '', pass: m[4] || '' }
  throw new Error(`can't read proxy "${s}" (use socks5://user:pass@host:port, http://host:port or host:port:user:pass)`)
}

/** The server's real address: follows the _minecraft._tcp SRV record like the game does. */
async function resolveServer (host, port) {
  if (port === 25565 && !net.isIP(host)) {
    try {
      const srv = await dns.resolveSrv(`_minecraft._tcp.${host}`)
      if (srv.length) return { host: srv[0].name, port: srv[0].port }
    } catch (e) {}
  }
  return { host, port }
}

function httpTunnel (p, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(p.port, p.host)
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('proxy timed out')) }, timeoutMs)
    sock.once('error', (e) => { clearTimeout(timer); reject(e) })
    sock.once('connect', () => {
      let req = `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n`
      if (p.user) req += `Proxy-Authorization: Basic ${Buffer.from(`${p.user}:${p.pass}`).toString('base64')}\r\n`
      sock.write(req + '\r\n')
    })
    let buf = Buffer.alloc(0)
    const onData = (d) => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) { if (buf.length > 8192) { sock.destroy(); reject(new Error('bad proxy reply')) } return }
      sock.removeListener('data', onData)
      clearTimeout(timer)
      const status = buf.slice(0, buf.indexOf('\r\n')).toString()
      if (!/^HTTP\/1\.[01] 200/.test(status)) { sock.destroy(); return reject(new Error(`proxy said: ${status}`)) }
      const rest = buf.slice(end + 4)
      if (rest.length) sock.unshift(rest)
      resolve(sock)
    }
    sock.on('data', onData)
  })
}

async function openTunnel (p, host, port, timeoutMs = 15000) {
  const dest = await resolveServer(host, port)
  if (p.type === 'http') return httpTunnel(p, dest.host, dest.port, timeoutMs)
  const { socket } = await SocksClient.createConnection({
    proxy: { host: p.host, port: p.port, type: p.type, userId: p.user || undefined, password: p.pass || undefined },
    command: 'connect',
    destination: { host: dest.host, port: dest.port },
    timeout: timeoutMs
  })
  return socket
}

/** Options to merge into mineflayer.createBot so it connects through the proxy. */
function proxyOptions (text, host, port) {
  const p = parseProxy(text)
  if (!p) return {}
  return {
    connect: (client) => {
      openTunnel(p, host, port).then((socket) => {
        client.setSocket(socket)
        client.emit('connect')
      }).catch((e) => client.emit('error', new Error(`proxy ${p.host}:${p.port}: ${e.message}`)))
    }
  }
}

/** For the panel's Test button: connect through the proxy and close again. */
async function testProxy (text, host, port) {
  const p = parseProxy(text)
  if (!p) return 'no proxy set (the bot uses this machine\'s own IP)'
  const t = Date.now()
  const s = await openTunnel(p, host, port, 10000)
  s.destroy()
  return `works: reached ${host} through ${p.host}:${p.port} in ${Date.now() - t} ms`
}

module.exports = { parseProxy, proxyOptions, testProxy }
