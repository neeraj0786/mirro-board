// AI facilitator worker: jobs run in the background with progress; results land as one server-side CRDT transaction,
// tagged with the job id so anyone on the board can undo the whole AI change.
const crypto = require('node:crypto');
const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const db = require('./db');
const rooms = require('./rooms');
const br = new BedrockRuntimeClient({ region: process.env.AWS_REGION || 'ap-south-1' });
const MODEL = process.env.AI_MODEL || 'openai.gpt-oss-120b-1:0';
const queue = []; let busy = false;
const set = (id, f) => { const k = Object.keys(f); db.prepare(`UPDATE ai_jobs SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map((x) => (typeof f[x] === 'string' ? f[x] : JSON.stringify(f[x]))), id); };
async function llm(system, user) {
  const r = await br.send(new ConverseCommand({ modelId: MODEL, system: [{ text: system }], messages: [{ role: 'user', content: [{ text: user }] }], inferenceConfig: { maxTokens: 3000, temperature: 0.2 } }));
  const t = r.output.message.content.map((c) => c.text || '').join('').replace(/<reasoning>[\s\S]*?<\/reasoning>/g, '');
  return JSON.parse(t.match(/\{[\s\S]*\}/)[0]);
}
function enqueue(board, kind, input, user) { const id = `ai_${crypto.randomBytes(5).toString('hex')}`; db.prepare('INSERT INTO ai_jobs (id, board, kind, input, status, progress, by_user, at) VALUES (?,?,?,?,?,?,?,?)').run(id, board, kind, JSON.stringify(input), 'queued', 'Waiting', user, Date.now()); queue.push(id); pump(); return id; }
async function pump() {
  if (busy || !queue.length) return; busy = true; const id = queue.shift();
  const job = db.prepare('SELECT * FROM ai_jobs WHERE id = ?').get(id); const input = JSON.parse(job.input);
  try { set(id, { status: 'running', progress: 'Reading the board' }); const r = await RUN[job.kind](job, input); set(id, { status: 'done', progress: 'Done', result: r.result, undo: r.undo }); }
  catch (e) { set(id, { status: 'failed', progress: String(e.message).slice(0, 200) }); }
  busy = false; pump();
}
const nid = () => crypto.randomBytes(6).toString('hex');
const RUN = {
  async cluster(job, { ids }) {
    const objs = rooms.objects(job.board).filter((o) => ids.includes(o.id) && o.type === 'sticky' && o.text);
    if (objs.length < 2) throw new Error('Select at least two sticky notes with text');
    set(job.id, { progress: `Grouping ${objs.length} notes` });
    const r = await llm('Group sticky notes from a team session into 2 to 6 themes. Return JSON {"themes":[{"label":"short theme name","ids":["note id",...]}]}. Every note in exactly one theme.', JSON.stringify(objs.map((o) => ({ id: o.id, text: o.text }))));
    const minX = Math.min(...objs.map((o) => o.x)), minY = Math.min(...objs.map((o) => o.y));
    const prev = Object.fromEntries(objs.map((o) => [o.id, { x: o.x, y: o.y }])); const created = [];
    set(job.id, { progress: 'Placing themes on the board' });
    rooms.edit(job.board, `ai:${job.id}`, (map) => {
      let col = 0;
      for (const th of r.themes || []) {
        const members = (th.ids || []).filter((i) => prev[i]); if (!members.length) continue;
        const fx = minX + col * 520, fy = minY, rows = Math.ceil(members.length / 2);
        const fid = nid(); created.push(fid); rooms.setObject(map, fid, { type: 'frame', x: fx - 20, y: fy - 70, w: 480, h: rows * 200 + 90, text: th.label, color: '#eef2f7', aiJob: job.id, z: 0 });
        members.forEach((m, i) => rooms.setObject(map, m, { x: fx + (i % 2) * 230, y: fy + Math.floor(i / 2) * 200 }));
        col++;
      }
    });
    return { result: { themes: (r.themes || []).map((t) => ({ label: t.label, notes: (t.ids || []).length })) }, undo: { created, moved: prev } };
  },
  async diagram(job, { prompt, x = 0, y = 0 }) {
    set(job.id, { progress: 'Designing the diagram' });
    const r = await llm('Turn the request into a box-and-arrow diagram. Return JSON {"nodes":[{"id":"n1","label":"...","kind":"service|database|queue|client|external"}],"edges":[{"from":"n1","to":"n2","label":"..."}],"layers":[["n1"],["n2","n3"]]} with 4 to 14 nodes, layers from left to right.', String(prompt).slice(0, 1000));
    const created = []; const pos = {};
    (r.layers || [r.nodes.map((n) => n.id)]).forEach((layer, li) => layer.forEach((id, i) => { pos[id] = { x: x + li * 300, y: y + i * 160 - ((layer.length - 1) * 80) }; }));
    set(job.id, { progress: 'Drawing shapes and connectors' });
    rooms.edit(job.board, `ai:${job.id}`, (map) => {
      const idmap = {};
      for (const n of r.nodes || []) { const p = pos[n.id] || { x: x + Object.keys(idmap).length * 60, y: y + 400 }; const oid = nid(); idmap[n.id] = oid; created.push(oid);
        rooms.setObject(map, oid, { type: n.kind === 'database' ? 'ellipse' : 'rect', x: p.x, y: p.y, w: 200, h: 90, text: n.label, color: { database: '#fde68a', queue: '#fbcfe8', client: '#bfdbfe', external: '#e5e7eb' }[n.kind] || '#d1fae5', aiJob: job.id, z: 2 }); }
      for (const e of r.edges || []) { if (!idmap[e.from] || !idmap[e.to]) continue; const oid = nid(); created.push(oid); rooms.setObject(map, oid, { type: 'connector', from: idmap[e.from], to: idmap[e.to], text: e.label || '', aiJob: job.id, z: 1 }); }
    });
    return { result: { nodes: (r.nodes || []).length, edges: (r.edges || []).length }, undo: { created, moved: {} } };
  },
  async summary(job) {
    const objs = rooms.objects(job.board).filter((o) => o.text);
    if (!objs.length) throw new Error('The board has no text yet');
    set(job.id, { progress: `Reading ${objs.length} objects` });
    const r = await llm('Summarise a whiteboard session. Return JSON {"summary":"3 to 5 sentences","decisions":["..."],"action_items":[{"owner":"name or unassigned","item":"..."}]}. Use only what is on the board. Plain sentences, no em dashes.', JSON.stringify(objs.slice(0, 600).map((o) => ({ type: o.type, text: o.text, group: o.type === 'frame' ? 'frame' : undefined }))));
    const xs = objs.map((o) => o.x || 0); const id = nid();
    const text = `Summary\n${r.summary}\n\nDecisions\n${(r.decisions || []).map((d) => '- ' + d).join('\n')}\n\nAction items\n${(r.action_items || []).map((a) => `- ${a.item} (${a.owner})`).join('\n')}`;
    rooms.edit(job.board, `ai:${job.id}`, (map) => rooms.setObject(map, id, { type: 'text', x: Math.max(...xs) + 400, y: Math.min(...objs.map((o) => o.y || 0)), w: 420, h: 360, text, color: '#fff7d6', aiJob: job.id, z: 3 }));
    return { result: r, undo: { created: [id], moved: {} } };
  },
};
function undo(board, jobId, user) {
  const j = db.prepare('SELECT * FROM ai_jobs WHERE id = ? AND board = ?').get(jobId, board); if (!j || j.status !== 'done') return false;
  const u = JSON.parse(j.undo);
  rooms.edit(board, `ai-undo:${jobId}:${user}`, (map) => { for (const id of u.created) map.delete(id); for (const [id, p] of Object.entries(u.moved)) if (map.get(id)) rooms.setObject(map, id, p); });
  set(jobId, { status: 'undone' }); return true;
}
module.exports = { enqueue, undo };
