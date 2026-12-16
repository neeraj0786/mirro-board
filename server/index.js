// Mirro API and sync server: auth, workspaces, boards, roles, share links, REST objects, versions, comments,
// notifications, AI jobs, and the CRDT websocket at /ws/{board}.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const db = require('./db');
const A = require('./auth');
const rooms = require('./rooms');
const ai = require('./ai');
const PUB = path.join(__dirname, '..', 'public');
const id = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
class E extends Error { constructor(s, m) { super(m); this.s = s; } }
const json = (res, s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
const userOf = (req) => { const u = A.verify(String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')); if (!u) throw new E(401, 'Sign in first'); return u; };
const need = (board, uid, role) => { const r = A.roleOf(board, uid); if (!A.can(r, role)) throw new E(r ? 403 : 404, r ? `Needs ${role} access` : 'Board not found'); return r; };
const TYPES = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
const clean = (b) => { const o = {}; for (const k of ['type', 'x', 'y', 'w', 'h', 'text', 'color', 'from', 'to', 'z']) if (b[k] !== undefined) o[k] = ['x', 'y', 'w', 'h', 'z'].includes(k) ? Number(b[k]) : String(b[k]).slice(0, 4000); if (o.type && !TYPES.has(o.type)) throw new E(422, 'Unknown object type'); return o; };
function signup(email, name, pw) {
  if (!/^\S+@\S+\.\S+$/.test(email || '') || String(pw || '').length < 8) throw new E(422, 'A valid email and a password of 8+ characters are needed');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.toLowerCase())) throw new E(409, 'Email already registered');
  const uid = id('u'); db.prepare('INSERT INTO users VALUES (?,?,?,?,?)').run(uid, email.toLowerCase(), String(name || email.split('@')[0]).slice(0, 60), A.hashPw(pw), Date.now());
  const ws = id('w'); db.prepare('INSERT INTO workspaces VALUES (?,?,?,?)').run(ws, `${String(name || 'My').slice(0, 40)}'s workspace`, uid, Date.now());
  return { uid, ws };
}
function newBoard(ws, uid, title) { const b = id('b'); db.prepare('INSERT INTO boards VALUES (?,?,?,?,?)').run(b, ws, String(title || 'Untitled board').slice(0, 120), uid, Date.now()); db.prepare('INSERT INTO members VALUES (?,?,?)').run(b, uid, 'owner'); return b; }
const notify = (user, board, kind, body) => db.prepare('INSERT INTO notifications (user, board, kind, body, at) VALUES (?,?,?,?,?)').run(user, board, kind, body, Date.now());
const routes = [];
const r = (m, p, fn) => routes.push([m, new RegExp(`^${p.replace(/:(\w+)/g, '(?<$1>[\\w-]+)')}$`), fn]);
r('POST', '/api/auth/signup', ({ b }) => { const { uid } = signup(b.email, b.name, b.password); return { token: A.sign(uid), user: { id: uid, email: b.email } }; });
r('POST', '/api/auth/login', ({ b }) => { const u = db.prepare('SELECT * FROM users WHERE email = ?').get(String(b.email || '').toLowerCase()); if (!u || !A.checkPw(String(b.password || ''), u.pass)) throw new E(401, 'Wrong email or password'); return { token: A.sign(u.id), user: { id: u.id, email: u.email, name: u.name } }; });
r('GET', '/api/me', ({ req }) => { const u = db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(userOf(req)); return { ...u, workspaces: db.prepare('SELECT * FROM workspaces WHERE owner = ?').all(u.id) }; });
r('GET', '/api/boards', ({ req }) => ({ boards: db.prepare('SELECT b.*, m.role FROM boards b JOIN members m ON m.board = b.id WHERE m.user = ? ORDER BY b.created_at DESC').all(userOf(req)) }));
r('POST', '/api/boards', ({ req, b }) => { const uid = userOf(req); const ws = db.prepare('SELECT id FROM workspaces WHERE owner = ?').get(uid).id; const bid = newBoard(ws, uid, b.title); if (b.template && TEMPLATES[b.template]) rooms.edit(bid, 'template', (map) => TEMPLATES[b.template].forEach((o) => rooms.setObject(map, id('o'), o))); return { id: bid }; });
r('GET', '/api/boards/:id', ({ req, p }) => { const uid = userOf(req); const role = need(p.id, uid, 'viewer'); return { ...db.prepare('SELECT * FROM boards WHERE id = ?').get(p.id), role, members: db.prepare('SELECT u.id, u.name, u.email, m.role FROM members m JOIN users u ON u.id = m.user WHERE m.board = ?').all(p.id) }; });
r('POST', '/api/boards/:id/members', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'owner'); const u = db.prepare('SELECT id FROM users WHERE email = ?').get(String(b.email || '').toLowerCase()); if (!u) throw new E(404, 'No user with that email'); if (!A.RANK[b.role] || b.role === 'owner') throw new E(422, 'Role must be editor, commenter or viewer'); db.prepare('INSERT INTO members VALUES (?,?,?) ON CONFLICT DO UPDATE SET role = excluded.role').run(p.id, u.id, b.role); notify(u.id, p.id, 'shared', `You were added as ${b.role}`); return { ok: true }; });
r('POST', '/api/boards/:id/share', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'owner'); const role = ['editor', 'commenter', 'viewer'].includes(b.role) ? b.role : 'viewer'; const t = crypto.randomBytes(16).toString('base64url'); db.prepare('INSERT INTO share_links VALUES (?,?,?,?,?)').run(t, p.id, role, uid, Date.now()); return { url: `/join/${t}`, role }; });
r('POST', '/api/share/:token/accept', ({ req, p }) => { const uid = userOf(req); const l = db.prepare('SELECT * FROM share_links WHERE token = ?').get(p.token); if (!l) throw new E(404, 'Link not found'); const cur = A.roleOf(l.board, uid); if (!cur || A.RANK[cur] < A.RANK[l.role]) db.prepare('INSERT INTO members VALUES (?,?,?) ON CONFLICT DO UPDATE SET role = excluded.role').run(l.board, uid, l.role); return { board: l.board, role: A.roleOf(l.board, uid) }; });
r('GET', '/api/boards/:id/objects', ({ req, p }) => { need(p.id, userOf(req), 'viewer'); return { objects: rooms.objects(p.id) }; });
r('POST', '/api/boards/:id/objects', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'editor'); const o = clean(b); if (!o.type) throw new E(422, 'type is required'); const oid = b.id ? String(b.id).slice(0, 40) : id('o'); rooms.edit(p.id, `rest:${uid}`, (map) => rooms.setObject(map, oid, { ...o, createdBy: uid })); return { id: oid }; });
r('POST', '/api/boards/:id/objects/bulk', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'editor'); const list = (b.objects || []).slice(0, 5000).map(clean); rooms.edit(p.id, `rest:${uid}`, (map) => list.forEach((o) => rooms.setObject(map, id('o'), { ...o, createdBy: uid }))); return { created: list.length }; });
r('PATCH', '/api/boards/:id/objects/:oid', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'editor'); rooms.edit(p.id, `rest:${uid}`, (map) => { if (!map.get(p.oid)) throw new E(404, 'No such object'); rooms.setObject(map, p.oid, clean(b)); }); return { id: p.oid }; });
r('DELETE', '/api/boards/:id/objects/:oid', ({ req, p }) => { const uid = userOf(req); need(p.id, uid, 'editor'); rooms.edit(p.id, `rest:${uid}`, (map) => map.delete(p.oid)); return { deleted: true }; });
r('GET', '/api/boards/:id/versions', ({ req, p }) => { need(p.id, userOf(req), 'viewer'); return { versions: db.prepare("SELECT s.id, s.label, s.objects, s.at, u.name by_name FROM snapshots s LEFT JOIN users u ON u.id = s.created_by WHERE board = ? AND kind = 'version' ORDER BY s.id DESC LIMIT 100").all(p.id) }; });
r('POST', '/api/boards/:id/versions', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'editor'); rooms.snapshot(p.id, String(b.label || 'Saved version').slice(0, 80), uid); return { ok: true }; });
r('POST', '/api/boards/:id/versions/:vid/restore', ({ req, p }) => { const uid = userOf(req); need(p.id, uid, 'editor'); if (!rooms.restore(p.id, Number(p.vid), uid)) throw new E(404, 'No such version'); return { restored: true }; });
r('GET', '/api/boards/:id/comments', ({ req, p }) => { need(p.id, userOf(req), 'viewer'); return { comments: db.prepare('SELECT c.*, u.name author_name FROM comments c JOIN users u ON u.id = c.author WHERE board = ? ORDER BY at').all(p.id) }; });
r('POST', '/api/boards/:id/comments', ({ req, p, b }) => {
  const uid = userOf(req); need(p.id, uid, 'commenter'); const body = String(b.body || '').trim().slice(0, 2000); if (!body) throw new E(422, 'Empty comment');
  const cid = id('c'); db.prepare('INSERT INTO comments (id, board, object, parent, author, body, at) VALUES (?,?,?,?,?,?,?)').run(cid, p.id, b.object || null, b.parent || null, uid, body, Date.now());
  const me = db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name;
  for (const m of db.prepare('SELECT u.id, u.name, u.email FROM members m JOIN users u ON u.id = m.user WHERE m.board = ?').all(p.id)) {
    if (m.id === uid) continue;
    if (body.toLowerCase().includes('@' + m.name.toLowerCase()) || body.toLowerCase().includes('@' + m.email)) notify(m.id, p.id, 'mention', `${me} mentioned you: ${body.slice(0, 140)}`);
    else if (b.parent && db.prepare('SELECT author FROM comments WHERE id = ?').get(b.parent)?.author === m.id) notify(m.id, p.id, 'reply', `${me} replied: ${body.slice(0, 140)}`);
  }
  return { id: cid };
});
r('POST', '/api/boards/:id/comments/:cid/resolve', ({ req, p }) => { need(p.id, userOf(req), 'commenter'); db.prepare('UPDATE comments SET resolved = 1 WHERE id = ? AND board = ?').run(p.cid, p.id); return { ok: true }; });
r('GET', '/api/notifications', ({ req }) => ({ notifications: db.prepare('SELECT * FROM notifications WHERE user = ? ORDER BY id DESC LIMIT 50').all(userOf(req)) }));
r('POST', '/api/notifications/read', ({ req }) => { db.prepare('UPDATE notifications SET read = 1 WHERE user = ?').run(userOf(req)); return { ok: true }; });
r('POST', '/api/boards/:id/ai/:kind', ({ req, p, b }) => { const uid = userOf(req); need(p.id, uid, 'editor'); if (!['cluster', 'diagram', 'summary'].includes(p.kind)) throw new E(404, 'Unknown AI action'); return { job: ai.enqueue(p.id, p.kind, b, uid) }; });
r('GET', '/api/boards/:id/ai', ({ req, p }) => { need(p.id, userOf(req), 'viewer'); return { jobs: db.prepare('SELECT id, kind, status, progress, result, at FROM ai_jobs WHERE board = ? ORDER BY at DESC LIMIT 20').all(p.id).map((j) => ({ ...j, progress: j.progress, result: (() => { try { return JSON.parse(j.result || 'null'); } catch { return j.result; } })() })) }; });
r('POST', '/api/boards/:id/ai/jobs/:job/undo', ({ req, p }) => { const uid = userOf(req); need(p.id, uid, 'editor'); if (!ai.undo(p.id, p.job, uid)) throw new E(409, 'Nothing to undo'); return { undone: true }; });
// Test hooks: a board with one owner, one editor and one viewer.
r('POST', '/api/eval/session', () => {
  if (process.env.EVAL_MODE !== 'true') throw new E(404, 'Not found');
  const s = crypto.randomBytes(4).toString('hex'); const mk = (r) => signup(`${r}-${s}@eval.mirro.test`, `${r}-${s}`, crypto.randomBytes(12).toString('hex'));
  const o = mk('owner'), e = mk('editor'), v = mk('viewer'), c = mk('commenter'); const b = newBoard(o.ws, o.uid, `Eval ${s}`);
  for (const [u, role] of [[e, 'editor'], [v, 'viewer'], [c, 'commenter']]) db.prepare('INSERT INTO members VALUES (?,?,?)').run(b, u.uid, role);
  return { board_id: b, board_url: `/board/${b}`, owner_token: A.sign(o.uid, 1), editor_token: A.sign(e.uid, 1), viewer_token: A.sign(v.uid, 1), commenter_token: A.sign(c.uid, 1) };
});
const TEMPLATES = { retro: [{ type: 'frame', x: 0, y: 0, w: 420, h: 600, text: 'Went well', color: '#dcfce7', z: 0 }, { type: 'frame', x: 460, y: 0, w: 420, h: 600, text: 'To improve', color: '#fee2e2', z: 0 }, { type: 'frame', x: 920, y: 0, w: 420, h: 600, text: 'Action items', color: '#dbeafe', z: 0 }],
  journey: ['Discover', 'Sign up', 'First use', 'Pay', 'Come back'].map((t, i) => ({ type: 'frame', x: i * 340, y: 0, w: 320, h: 500, text: t, color: '#f3f4f6', z: 0 })) };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e6) break; }
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) {
      let b = {}; try { b = raw ? JSON.parse(raw) : {}; } catch { throw new E(400, 'Body is not JSON'); }
      for (const [m, re, fn] of routes) { const mm = url.pathname.match(re); if (m === req.method && mm) return json(res, 200, await fn({ req, b, p: mm.groups || {}, q: url.searchParams })); }
      throw new E(404, 'No such route');
    }
    const f = /^\/(board|join)\//.test(url.pathname) || url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const fp = path.join(PUB, path.normalize(f).replace(/^(\.\.[/\\])+/, ''));
    if (!fp.startsWith(PUB) || !fs.existsSync(fp)) throw new E(404, 'Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream', 'cache-control': f === 'index.html' ? 'no-cache' : 'public, max-age=300' }); return res.end(fs.readFileSync(fp));
  } catch (e) { if (!(e instanceof E)) console.error(e); return json(res, e.s || 500, { error: e.s ? e.message : 'Something went wrong' }); }
});
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x'); const m = url.pathname.match(/^\/ws\/([\w-]+)$/); const uid = A.verify(url.searchParams.get('token'));
  const role = m && uid && A.roleOf(m[1], uid);
  if (!role) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, (ws) => rooms.connect(ws, m[1], uid, role));
});
server.listen(Number(process.env.PORT || 8080), () => console.log(JSON.stringify({ msg: 'mirro up' })));
