import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { STATE_DIR, PORT, LAN } from '../project.mjs';
import { send } from './http.mjs';

// ---------- phone access ----------
//
// The server listens on loopback only unless started with --lan. A request from another machine
// needs a session cookie, got by typing a 6-digit pairing code that the desktop IDE shows (valid
// five minutes, five wrong guesses lock pairing for ten). A session lasts 90 days. Handing out codes,
// signing phones out and deleting a flag stay on this machine whatever the cookie says.

const SESSIONS_FILE = path.join(STATE_DIR, 'phone-sessions.json');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const loadSessions = () => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); } catch { return {}; } };
const saveSessions = (s) => { fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true }); fs.writeFileSync(SESSIONS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); };
const SESSION_DAYS = 90;
let pairing = null; // { code, expires }
const pairFails = [];

// "This machine" means: a loopback connection, addressed to a local host name, that no proxy forwarded.
// A tunnel (ngrok) also connects from loopback, but sends its own Host and X-Forwarded-* headers, so
// tunnelled requests are treated like any other device: pairing first, and never the LOCAL_ONLY calls.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const PROXIED = /^(x-forwarded-|x-original-|x-real-ip$|forwarded$|via$|cf-|ngrok-|fly-|tailscale-)/;
const isLoopback = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '')
  && LOCAL_HOST.test(String(req.headers.host || ''))
  && !Object.keys(req.headers).some((h) => PROXIED.test(h));
const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
function sessionOf(req) {
  const m = /(?:^|;\s*)mxm=([0-9a-f]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const all = loadSessions();
  const s = all[sha(m[1])];
  if (!s) return null;
  if (Date.now() - Date.parse(s.created || 0) > SESSION_DAYS * 86400000) { delete all[sha(m[1])]; saveSessions(all); return null; }
  if (Date.now() - Date.parse(s.lastSeen || 0) > 60000) { s.lastSeen = new Date().toISOString(); saveSessions(all); }
  return s;
}
function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}/m/`);
  return out;
}
// a public tunnel to this IDE, if ngrok is running one (its local API on :4040)
async function tunnelUrls() {
  try {
    const r = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(800) });
    const { tunnels = [] } = await r.json();
    return tunnels.filter((t) => String(t.config?.addr || '').endsWith(':' + PORT) && t.public_url?.startsWith('https:')).map((t) => t.public_url + '/m/');
  } catch { return []; }
}
async function newPairingCode() {
  pairing = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: Date.now() + 5 * 60000 };
  return { code: pairing.code, expiresAt: new Date(pairing.expires).toISOString(), lan: LAN, urls: [...(LAN ? lanUrls() : []), ...await tunnelUrls()], phones: Object.values(loadSessions()).map((s) => ({ name: s.name, created: s.created, lastSeen: s.lastSeen })) };
}
function pair(req, res, { code, name }) {
  const now = Date.now();
  while (pairFails.length && now - pairFails[0] > 10 * 60000) pairFails.shift();
  if (pairFails.length >= 5) return send(res, 429, { error: 'Too many wrong codes. Wait ten minutes, then get a new code on the desktop.' });
  if (!pairing || now > pairing.expires || String(code || '').trim() !== pairing.code) {
    pairFails.push(now);
    return send(res, 403, { error: 'That code is wrong or has expired. Get a new one on the desktop: Phone button in the IDE header.' });
  }
  pairing = null;
  const token = crypto.randomBytes(32).toString('hex');
  const all = loadSessions();
  const at = new Date().toISOString();
  all[sha(token)] = { name: String(name || 'Phone').slice(0, 60), created: at, lastSeen: at };
  saveSessions(all);
  res.setHeader('set-cookie', `mxm=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * SESSION_DAYS}${viaHttps(req) ? '; Secure' : ''}`);
  return send(res, 200, { paired: true });
}
// what a paired phone may not do: hand out pairing codes or sign phones out
const LOCAL_ONLY = new Set(['/api/m/code', '/api/m/signout-all']);

export { isLoopback, sessionOf, lanUrls, newPairingCode, pair, saveSessions, LOCAL_ONLY };
