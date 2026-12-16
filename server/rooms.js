// One Y.Doc per board in memory. Sync speaks the y-websocket protocol (sync + awareness). Every update is stored;
// after 300 stored updates the board is compacted into one snapshot. Viewers and commenters receive updates but
// their writes are dropped by the server.
const Y = require('yjs');
const sync = require('y-protocols/sync');
const awarenessProtocol = require('y-protocols/awareness');
const encoding = require('lib0/encoding');
const decoding = require('lib0/decoding');
const db = require('./db');
const { can } = require('./auth');
const rooms = new Map();
const COMPACT_AFTER = Number(process.env.COMPACT_AFTER || 300);
function load(board) {
  if (rooms.has(board)) return rooms.get(board);
  const doc = new Y.Doc(); doc.gc = true;
  const snap = db.prepare("SELECT id, data FROM snapshots WHERE board = ? AND kind = 'compaction' ORDER BY id DESC LIMIT 1").get(board);
  if (snap) Y.applyUpdate(doc, new Uint8Array(snap.data), 'load');
  for (const u of db.prepare('SELECT data FROM updates WHERE board = ? ORDER BY id').all(board)) Y.applyUpdate(doc, new Uint8Array(u.data), 'load');
  const room = { board, doc, conns: new Map(), awareness: new awarenessProtocol.Awareness(doc), pending: 0 };
  room.awareness.setLocalState(null);
  doc.on('update', (update, origin) => {
    if (origin === 'load') return;
    db.prepare('INSERT INTO updates (board, data, at) VALUES (?,?,?)').run(board, Buffer.from(update), Date.now());
    if (++room.pending >= COMPACT_AFTER) compact(room);
    const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 0); sync.writeUpdate(enc, update); const msg = encoding.toUint8Array(enc);
    for (const ws of room.conns.keys()) if (ws !== origin) send(ws, msg);
  });
  room.awareness.on('update', ({ added, updated, removed }, origin) => {
    const changed = added.concat(updated, removed);
    if (origin && room.conns.has(origin)) { const ids = room.conns.get(origin).clients; added.forEach((c) => ids.add(c)); removed.forEach((c) => ids.delete(c)); }
    const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 1); encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(room.awareness, changed)); const msg = encoding.toUint8Array(enc);
    for (const ws of room.conns.keys()) send(ws, msg);
  });
  rooms.set(board, room); return room;
}
function compact(room) {
  const data = Buffer.from(Y.encodeStateAsUpdate(room.doc)); const last = db.prepare('SELECT max(id) m FROM updates WHERE board = ?').get(room.board).m;
  db.exec('BEGIN'); db.prepare("INSERT INTO snapshots (board, kind, label, data, objects, at) VALUES (?,?,?,?,?,?)").run(room.board, 'compaction', 'compaction', data, room.doc.getMap('objects').size, Date.now());
  db.prepare('DELETE FROM updates WHERE board = ? AND id <= ?').run(room.board, last);
  db.prepare("DELETE FROM snapshots WHERE board = ? AND kind = 'compaction' AND id < (SELECT max(id) FROM snapshots WHERE board = ? AND kind = 'compaction')").run(room.board, room.board);
  db.exec('COMMIT'); room.pending = 0;
}
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(msg, (e) => e && ws.close()); };
function connect(ws, board, user, role) {
  const room = load(board); room.conns.set(ws, { user, role, clients: new Set() });
  ws.binaryType = 'arraybuffer';
  ws.on('message', (data) => {
    try {
      const dec = decoding.createDecoder(new Uint8Array(data)); const type = decoding.readVarUint(dec);
      if (type === 0) {
        const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 0);
        const sub = decoding.peekVarUint(dec);
        if (sub !== 0 && !can(role, 'editor')) { decoding.readVarUint(dec); return; }   // drop writes from viewers and commenters
        sync.readSyncMessage(dec, enc, room.doc, ws);
        if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
      } else if (type === 1) awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), ws);
    } catch (e) { console.error('ws message', e.message); }
  });
  ws.on('close', () => { const c = room.conns.get(ws); room.conns.delete(ws); if (c) awarenessProtocol.removeAwarenessStates(room.awareness, [...c.clients], null); });
  const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 0); sync.writeSyncStep1(enc, room.doc); send(ws, encoding.toUint8Array(enc));
  const st = room.awareness.getStates(); if (st.size) { const e2 = encoding.createEncoder(); encoding.writeVarUint(e2, 1); encoding.writeVarUint8Array(e2, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...st.keys()])); send(ws, encoding.toUint8Array(e2)); }
}
// Server-side edits (REST hooks, AI worker, restores) go through the same doc, so they sync to everyone.
function edit(board, origin, fn) { const room = load(board); room.doc.transact(() => fn(room.doc.getMap('objects'), room.doc), origin); return room; }
const plain = (ymap) => { const o = {}; for (const [k, v] of ymap.entries()) o[k] = v instanceof Y.Map ? plain(v) : v; return o; };
function objects(board) { const m = load(board).doc.getMap('objects'); return [...m.entries()].map(([id, v]) => ({ id, ...plain(v) })); }
function setObject(map, id, fields) { let o = map.get(id); if (!o) { o = new Y.Map(); map.set(id, o); } for (const [k, v] of Object.entries(fields)) if (v !== undefined) o.set(k, v); return o; }
function snapshot(board, label, by) { const room = load(board); db.prepare("INSERT INTO snapshots (board, kind, label, data, objects, created_by, at) VALUES (?,?,?,?,?,?,?)").run(board, 'version', label, Buffer.from(Y.encodeStateAsUpdate(room.doc)), room.doc.getMap('objects').size, by, Date.now()); }
function restore(board, snapId, by) {
  const s = db.prepare("SELECT data FROM snapshots WHERE id = ? AND board = ? AND kind = 'version'").get(snapId, board); if (!s) return false;
  const old = new Y.Doc(); Y.applyUpdate(old, new Uint8Array(s.data)); const want = new Map([...old.getMap('objects').entries()].map(([k, v]) => [k, plain(v)]));
  snapshot(board, 'Before restore', by);
  edit(board, `restore:${by}`, (map) => { for (const k of [...map.keys()]) if (!want.has(k)) map.delete(k); for (const [k, v] of want) { const cur = map.get(k); if (cur) for (const f of [...cur.keys()]) if (!(f in v)) cur.delete(f); setObject(map, k, v); } });
  return true;
}
module.exports = { connect, edit, objects, setObject, snapshot, restore, load, compact, rooms, plain };
