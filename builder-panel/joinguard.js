// 6b6t kick / verification handling, adapted from your friend's join.js.
// Reads a kick message, works out what it means, and says whether to stop or how long to wait.

function simplifyNbt (n) {
  if (n == null || typeof n !== 'object') return n;
  if (Array.isArray(n)) return n.map(simplifyNbt);
  if ('type' in n && 'value' in n && Object.keys(n).length <= 3) {
    const v = n.value;
    if (n.type === 'compound') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, simplifyNbt(x)]));
    if (n.type === 'list') return (v.value || []).map(x => simplifyNbt(typeof x === 'object' && x && !('type' in x) && v.type ? { type: v.type, value: x } : x));
    return simplifyNbt(v);
  }
  return Object.fromEntries(Object.entries(n).map(([k, x]) => [k, simplifyNbt(x)]));
}

function flatten (c) {
  if (c == null) return '';
  if (typeof c === 'string' || typeof c === 'number') return String(c);
  if (Array.isArray(c)) return c.map(flatten).join('');
  let s = '';
  if (c.text != null) s += String(c.text);
  else if (c[''] != null) s += String(c['']);
  else if (c.translate != null) s += String(c.translate);
  if (Array.isArray(c.extra)) s += c.extra.map(flatten).join('');
  if (Array.isArray(c.with)) s += ' ' + c.with.map(flatten).join(' ');
  return s;
}

const cleanText = s => String(s == null ? '' : s)
  .replace(/§[0-9a-fk-orx]/gi, '')
  .replace(/[\uE000-\uF8FF\uFFFD]|[\u{F0000}-\u{10FFFF}]/gu, '');

function kickText (reason) {
  let raw = '';
  try { raw = typeof reason === 'string' ? reason : JSON.stringify(reason, (k, v) => (typeof v === 'bigint' ? String(v) : v)); } catch (e) { raw = String(reason); }
  let comp = reason;
  if (typeof reason === 'string') { try { comp = JSON.parse(reason); } catch (e) { comp = reason; } }
  let text = '';
  try { text = flatten(simplifyNbt(comp)); } catch (e) {}
  text = cleanText(text).trim();
  return { text: text || raw, raw };
}

const VERIFY_LINK = /https?:\/\/(?:verify\.6b6t\.org\/[A-Za-z0-9]{4,12}|verify\.enderdash\.com\/c\/[A-Za-z0-9]{4,12})/i;
const ANY_VERIFY_LINK = /https?:\/\/[^\s"'\\<>]*verif[^\s"'\\<>]*/i;

function classifyKick ({ text, raw }) {
  const h = text + '\n' + raw;
  const link = (VERIFY_LINK.exec(text) || VERIFY_LINK.exec(raw) || ANY_VERIFY_LINK.exec(text) || [])[0] || null;
  if (link || /anti bot protection|prove you'?re a human|flagged for further verification|vpn\/proxy\/unregistered/i.test(h)) {
    return { kind: 'vpn-verification', link: link && link.replace(/[.,;)]+$/, '') };
  }
  if (/verification link expired/i.test(h)) {
    const w = /wait\s+(\d+)\s+(minute|second)s?/i.exec(h);
    return { kind: 'verification-expired', waitMs: w ? Number(w[1]) * (/min/i.test(w[2]) ? 60000 : 1000) : null, wait: w ? `${w[1]} ${w[2]}${w[1] === '1' ? '' : 's'}` : null };
  }
  if (/own the mojang account|choose another username/i.test(h)) return { kind: 'premium-name' };
  if (/connected account limit/i.test(h)) return { kind: 'account-limit' };
  if (/wrong password|incorrect password|invalid password/i.test(h)) return { kind: 'wrong-password' };
  if (/unsupported minecraft version|outdated (client|server)|outdated_(client|server)|incompatible client/i.test(h)) return { kind: 'version-mismatch' };
  if (/unable to connect to [\w.-]+:|internal server connection error/i.test(h)) return { kind: 'backend-unreachable' };
  if (/ddos protection|connection blocked/i.test(h)) {
    const w = /wait\s+(\d+)\s*s\b/i.exec(h);
    return { kind: 'ddos-blocked', waitMs: w ? Number(w[1]) * 1000 : 30000, prefer: String(text || '').match(/[a-z0-9-]+\.6b6t\.org/gi) || [] };
  }
  if (/arvor.is|couldn'?t verify your connection/i.test(h)) return { kind: 'gateway-reject' };
  if (/logging in too fast|too fast/i.test(h)) return { kind: 'too-fast' };
  if (/already online|already connected|logged in from another location/i.test(h)) return { kind: 'already-online' };
  if (/internal error occurred|encountered a problem/i.test(h)) return { kind: 'connection-error' };
  // a plain "wait N minutes" with no other context is a join cooldown
  const w = /wait\s+(\d+)\s+(minute|second)s?/i.exec(h);
  if (w) return { kind: 'cooldown', waitMs: Number(w[1]) * (/min/i.test(w[2]) ? 60000 : 1000), wait: `${w[1]} ${w[2]}s` };
  return { kind: 'other' };
}

const MAX_FAILURES = 8;
const backoff = (base, failures) => Math.min(60000, base * 2 ** Math.min(failures, 3));

// What to do after a disconnect. Returns { stop: true, status, lines, link } or { waitMs, why, rotate, prefer }.
function decide (kick, info) {
  const { failures, everSpawned, heldMs, silentHolds, errorCode } = info;
  const k = kick ? kick.kind : null;
  if (k === 'vpn-verification') {
    return {
      stop: true, status: 'needs verification', link: kick.link,
      lines: [
        '6b6t wants this connection verified (VPN / anti-bot check).',
        kick.link ? `Verify here: ${kick.link}` : 'The verify link is in the kick message above.',
        'Open it on the SAME computer or network the panel runs on, complete it, then press Start on this bot.'
      ]
    };
  }
  if (k === 'verification-expired') {
    return {
      stop: !kick.waitMs, waitMs: kick.waitMs ? kick.waitMs + 30000 : null, status: `verify link expired, waiting ${kick.wait || ''}`.trim(),
      why: `verification link expired; 6b6t says wait ${kick.wait || 'a while'} (reconnecting sooner makes the wait longer, up to 120 minutes)`
    };
  }
  if (k === 'cooldown') return { waitMs: kick.waitMs + 15000, why: `6b6t says wait ${kick.wait}`, status: `cooldown ${kick.wait}` };
  if (k === 'premium-name') return { stop: true, status: 'name is premium', lines: ['This username belongs to a paid Minecraft account, so it can\'t join cracked. Add it as Premium, or use another name.'] };
  if (k === 'account-limit') return { stop: true, status: 'too many accounts on this IP', lines: ['6b6t allows 3 accounts per IP and yours already has that many connected. Disconnect one, then press Start.'] };
  if (k === 'wrong-password') return { stop: true, status: 'wrong password', lines: ['6b6t says the /login password is wrong. Fix it on the account, then press Start.'] };
  if (k === 'version-mismatch') return { stop: true, status: 'wrong version', lines: ['6b6t rejected this Minecraft version. Change Version in Server settings (6b6t uses 1.21.11).'] };
  if (k === 'gateway-reject') return { waitMs: 15000, why: '6b6t\'s gateway turned the connection away on this address', rotate: true };
  if (k === 'too-fast') return { waitMs: 5000, why: 'logging in too fast for 6b6t', rotate: false };
  if (k === 'already-online') return { waitMs: 60000, why: 'this name is still online from an earlier session', rotate: false };
  if (k === 'ddos-blocked') return { waitMs: kick.waitMs, why: 'blocked by this address\'s DDoS protection', rotate: true, prefer: kick.prefer };
  if (k === 'backend-unreachable') return { waitMs: 60000, why: '6b6t couldn\'t reach its own server' };
  if (k === 'connection-error') return { waitMs: 10000, why: 'connection error on 6b6t' };
  if (k) return { waitMs: backoff(10000, failures), why: 'kicked' };
  if (!everSpawned) {
    if (heldMs >= 25000) {
      if (silentHolds >= 2) {
        return {
          stop: true, status: 'IP in verification cooldown?',
          lines: [`6b6t held the connection for ${Math.round(heldMs / 1000)}s without letting the bot in, twice in a row.`,
            'This usually means your IP is in a verification cooldown. Wait 10-30 minutes, then press Start.']
        };
      }
      return { waitMs: 60000, why: `6b6t held the connection for ${Math.round(heldMs / 1000)}s without letting the bot in`, rotate: true, silentHold: true };
    }
    if (/^(ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN)$/.test(errorCode || '')) {
      return { waitMs: failures < 3 ? 3000 : backoff(10000, failures), why: `could not connect (${errorCode})`, rotate: true };
    }
    return { waitMs: backoff(10000, failures), why: errorCode ? `could not connect (${errorCode})` : 'the connection closed before login' };
  }
  return { waitMs: backoff(10000, failures), why: 'disconnected' };
}

const LOGGED_IN = /you are now logged in|successfully logged in|logged in successfully|successfully registered|registered successfully/i;
const JOIN_COOLDOWN = /there (?:is|are) (\d+) seconds? join cooldown/i;

module.exports = { kickText, classifyKick, decide, MAX_FAILURES, LOGGED_IN, JOIN_COOLDOWN, VERIFY_LINK, ANY_VERIFY_LINK };
