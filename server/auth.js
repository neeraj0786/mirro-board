// Passwords with scrypt; tokens are HMAC-signed (user id, expiry). Roles are checked on every request and on every sync message.
const crypto = require('node:crypto');
const db = require('./db');
const SECRET = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const checkPw = (pw, h) => { const [s, k] = String(h).split(':'); return crypto.timingSafeEqual(Buffer.from(k, 'hex'), crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32)); };
const sign = (uid, days = 7) => { const exp = Date.now() + days * 864e5; const p = `${uid}.${exp}`; return `${p}.${crypto.createHmac('sha256', SECRET).update(p).digest('base64url')}`; };
const verify = (tok) => { const [uid, exp, sig] = String(tok || '').split('.'); if (!uid || !sig || Number(exp) < Date.now()) return null; const ok = crypto.createHmac('sha256', SECRET).update(`${uid}.${exp}`).digest('base64url'); return sig.length === ok.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(ok)) ? uid : null; };
const RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
const roleOf = (board, uid) => db.prepare('SELECT role FROM members WHERE board = ? AND user = ?').get(board, uid)?.role || null;
const can = (role, need) => !!role && RANK[role] >= RANK[need];
module.exports = { hashPw, checkPw, sign, verify, roleOf, can, RANK };
