// End-to-end: 6 Yjs clients edit one board at once over the real websocket server; a viewer's edits are dropped;
// an offline client's edits merge on reconnect; compaction keeps the state; the REST view matches.
process.env.DATA_DIR = require('node:fs').mkdtempSync(require('node:os').tmpdir() + '/mirro-'); process.env.EVAL_MODE = 'true'; process.env.PORT = '0'; process.env.COMPACT_AFTER = '50';
const test = require('node:test'); const assert = require('node:assert');
const Y = require('yjs'); const { WebsocketProvider } = require('y-websocket'); const WS = require('ws');
const http = require('node:http');
let base; const origListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (port, cb) { return origListen.call(this, 0, () => { base = `127.0.0.1:${this.address().port}`; cb && cb(); }); };
require('../server/index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, tok, o = {}) => { const r = await fetch(`http://${base}/api${p}`, { ...o, headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: o.body ? JSON.stringify(o.body) : undefined }); return { s: r.status, j: await r.json() }; };
const client = (board, tok) => { const doc = new Y.Doc(); const p = new WebsocketProvider(`ws://${base}/ws`, board, doc, { params: { token: tok }, WebSocketPolyfill: WS, disableBc: true }); return { doc, p, objs: doc.getMap('objects') }; };
const synced = (c) => new Promise((r) => (c.p.synced ? r() : c.p.once('sync', r)));
test('six editors, viewer blocked, offline merge, compaction', async () => {
  await sleep(200); const s = (await (await fetch(`http://${base}/api/eval/session`, { method: 'POST' })).json());
  const eds = Array.from({ length: 6 }, () => client(s.board_id, s.editor_token)); const viewer = client(s.board_id, s.viewer_token);
  await Promise.all([...eds, viewer].map(synced));
  eds[0].doc.transact(() => { const m = new Y.Map(); eds[0].objs.set('shared', m); m.set('type', 'sticky'); m.set('x', 0); m.set('y', 0); m.set('text', 'shared'); });
  await sleep(300);
  await Promise.all(eds.map(async (c, i) => { for (let n = 0; n < 20; n++) { c.doc.transact(() => { const m = new Y.Map(); c.objs.set(`c${i}-${n}`, m); m.set('type', 'sticky'); m.set('x', n * 10); m.set('y', i * 10); m.set('text', `note ${i}.${n}`); }); c.objs.get('shared')?.set('x', i * 100 + n); await sleep(5); } }));
  viewer.doc.transact(() => { const m = new Y.Map(); viewer.objs.set('from-viewer', m); m.set('type', 'sticky'); });
  eds[5].p.disconnect(); for (let n = 0; n < 5; n++) { const m = new Y.Map(); eds[5].objs.set(`offline-${n}`, m); m.set('type', 'sticky'); m.set('text', 'written offline'); }
  eds[0].objs.get('shared').set('text', 'edited while 5 was offline');
  await sleep(500); eds[5].p.connect(); await sleep(1500);
  const rest = (await api(`/boards/${s.board_id}/objects`, s.viewer_token)).j.objects;
  const states = eds.map((c) => JSON.stringify([...c.objs.keys()].sort()));
  assert.ok(states.every((x) => x === states[0]), 'all editors converge');
  console.log('KEYS', [...eds[0].objs.keys()].filter((k) => !k.startsWith('c')).join(','));
  assert.strictEqual(eds[0].objs.size, 1 + 120 + 5); assert.strictEqual(rest.length, 126); assert.ok(!rest.some((o) => o.id === 'from-viewer'), 'viewer edit dropped');
  assert.strictEqual(eds[3].objs.get('shared').get('text'), 'edited while 5 was offline');
  assert.strictEqual(new Set(eds.map((c) => c.objs.get('shared').get('x'))).size, 1, 'one winner for concurrent moves');
  assert.strictEqual((await api(`/boards/${s.board_id}/objects`, s.viewer_token, { method: 'POST', body: { type: 'sticky' } })).s, 403);
  assert.strictEqual((await api(`/boards/${s.board_id}/objects`, s.commenter_token, { method: 'POST', body: { type: 'sticky' } })).s, 403);
  assert.strictEqual((await api(`/boards/${s.board_id}/objects`, 'bad', {})).s, 401);
  const late = client(s.board_id, s.editor_token); await synced(late); assert.strictEqual(late.objs.size, 126, 'state survives compaction');
  for (const c of [...eds, viewer, late]) c.p.destroy();
  process.exit(0);
});
