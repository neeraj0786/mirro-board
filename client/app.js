import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { IndexeddbPersistence } from 'y-indexeddb';
const $ = (s) => document.querySelector(s);
const api = async (p, o = {}) => { const r = await fetch('/api' + p, { ...o, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (localStorage.getItem('tok') || ''), ...(o.headers || {}) }, body: o.body ? JSON.stringify(o.body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COLORS = ['#fde68a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#ddd6fe', '#fed7aa'];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
// ---------- auth and board list ----------
async function boot() {
  const qt = new URLSearchParams(location.search).get('token'); if (qt) { localStorage.setItem('tok', qt); history.replaceState(null, '', location.pathname); }
  const m = location.pathname.match(/^\/(board|join)\/([\w-]+)/);
  if (!localStorage.getItem('tok')) return authView();
  try { await api('/me'); } catch { localStorage.removeItem('tok'); return authView(); }
  if (m && m[1] === 'join') { const r = await api(`/share/${m[2]}/accept`, { method: 'POST' }); history.replaceState(null, '', `/board/${r.board}`); return board(r.board); }
  if (m) return board(m[2]);
  listView();
}
function authView() {
  document.body.innerHTML = `<main class="auth"><h1>Mirro</h1><p>Whiteboards your whole team edits at once.</p><form id="f"><input name="name" placeholder="Name (for sign up)"><input name="email" type="email" placeholder="Email" required><input name="password" type="password" placeholder="Password, 8+ characters" required><div class="row"><button name="a" value="login">Log in</button><button name="a" value="signup" class="ghost">Sign up</button></div><p id="err" class="err"></p></form></main>`;
  $('#f').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target); try { const r = await api('/auth/' + e.submitter.value, { method: 'POST', body: Object.fromEntries(fd) }); localStorage.setItem('tok', r.token); boot(); } catch (x) { $('#err').textContent = x.message; } };
}
async function listView() {
  const { boards } = await api('/boards');
  document.body.innerHTML = `<main class="list"><header><h1>Your boards</h1><button id="out" class="ghost">Log out</button></header><form id="nb" class="row"><input name="title" placeholder="Board name" required><select name="template"><option value="">Blank</option><option value="retro">Retro</option><option value="journey">User journey</option></select><button>Create board</button></form><ul>${boards.map((b) => `<li><a href="/board/${b.id}">${esc(b.title)}</a> <span class="muted">${b.role}</span></li>`).join('') || '<li class="muted">No boards yet. Create one above.</li>'}</ul></main>`;
  $('#nb').onsubmit = async (e) => { e.preventDefault(); const r = await api('/boards', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); location.href = '/board/' + r.id; };
  $('#out').onclick = () => { localStorage.removeItem('tok'); boot(); };
}
// ---------- board ----------
async function board(id) {
  const info = await api('/boards/' + id); const me = await api('/me'); const canEdit = ['owner', 'editor'].includes(info.role); const canComment = canEdit || info.role === 'commenter';
  document.body.innerHTML = `<div class="top"><a href="/" class="logo">Mirro</a><b>${esc(info.title)}</b><span class="muted">${info.role}</span><span id="net" class="pill">connecting</span><span id="people"></span><span class="sp"></span>
  ${canEdit ? '<button data-p="ai">AI facilitator</button>' : ''}<button data-p="comments">Comments</button><button data-p="history">History</button>${info.role === 'owner' ? '<button data-p="share">Share</button>' : ''}<button data-p="export">Export</button><button id="bell" class="ghost" aria-label="Notifications">Inbox</button></div>
  <div class="tools" ${canEdit ? '' : 'hidden'}>${[['select', 'Select (V)'], ['sticky', 'Sticky (S)'], ['rect', 'Rectangle (R)'], ['ellipse', 'Ellipse (O)'], ['text', 'Text (T)'], ['connector', 'Connector (C)'], ['frame', 'Frame (F)']].map(([t, l]) => `<button data-tool="${t}" title="${l}">${l.split(' ')[0]}</button>`).join('')}<button id="undo" title="Undo (Ctrl+Z)">Undo</button><button id="redo" title="Redo (Ctrl+Shift+Z)">Redo</button></div>
  <svg id="cv" tabindex="0" aria-label="Whiteboard canvas"><defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#475569"/></marker></defs><g id="world"><g id="objs"></g><g id="sel"></g><g id="cur"></g></g><rect id="marq" fill="rgba(37,99,235,.08)" stroke="#2563eb" stroke-dasharray="4" display="none"/></svg>
  <aside id="panel" hidden></aside><div id="zoom" class="muted"></div>`;
  const doc = new Y.Doc(); const objs = doc.getMap('objects');
  const idb = new IndexeddbPersistence('mirro-' + id, doc);
  const provider = new WebsocketProvider(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, id, doc, { params: { token: localStorage.getItem('tok') }, disableBc: true });
  const color = COLORS[Math.abs([...me.id].reduce((a, c) => a + c.charCodeAt(0), 0)) % COLORS.length].replace('#', '#');
  provider.awareness.setLocalStateField('user', { name: me.name, color: ['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#dc2626'][me.id.charCodeAt(3) % 6] });
  const setNet = () => { $('#net').textContent = provider.wsconnected ? (provider.synced ? 'live' : 'syncing') : 'offline: edits are saved and will merge'; $('#net').className = 'pill ' + (provider.wsconnected ? 'ok' : 'off'); };
  provider.on('status', setNet); provider.on('sync', setNet); setInterval(setNet, 2000);
  const LOCAL = 'local'; const undo = new Y.UndoManager(objs, { trackedOrigins: new Set([LOCAL]), captureTimeout: 400 });
  const tx = (fn) => canEdit && doc.transact(fn, LOCAL);
  // view transform
  let view = { x: 0, y: 0, k: 1 }; const svg = $('#cv'), world = $('#world');
  const applyView = () => { world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`); $('#zoom').textContent = Math.round(view.k * 100) + '%'; scheduleRender(); };
  const toWorld = (e) => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k }; };
  svg.addEventListener('wheel', (e) => { e.preventDefault(); const r = svg.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
    if (e.ctrlKey || e.metaKey || !e.shiftKey && Math.abs(e.deltaY) > 0 && e.deltaMode === 0 && e.ctrlKey) {} 
    if (e.ctrlKey || e.metaKey) { const k = Math.min(4, Math.max(0.05, view.k * Math.exp(-e.deltaY * 0.0015))); view.x = mx - (mx - view.x) * (k / view.k); view.y = my - (my - view.y) * (k / view.k); view.k = k; } else { view.x -= e.deltaX; view.y -= e.deltaY; } applyView(); }, { passive: false });
  // rendering with culling and keyed elements
  const els = new Map(); let pending = false; let selected = new Set(); let tool = 'select';
  const scheduleRender = () => { if (!pending) { pending = true; requestAnimationFrame(render); } };
  const NS = 'http://www.w3.org/2000/svg'; const mk = (t, a = {}) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e; };
  const get = (oid) => { const o = objs.get(oid); return o ? o.toJSON() : null; };
  const center = (o) => ({ x: o.x + (o.w || 0) / 2, y: o.y + (o.h || 0) / 2 });
  function draw(oid, o) {
    let g = els.get(oid); if (!g) { g = mk('g', { 'data-id': oid, role: 'img' }); els.set(oid, g); $('#objs').appendChild(g); }
    g.setAttribute('aria-label', `${o.type}${o.text ? ': ' + String(o.text).slice(0, 80) : ''}`);
    const key = JSON.stringify(o) + (o.type === 'connector' ? JSON.stringify([get(o.from), get(o.to)]) : ''); if (g._k === key) return; g._k = key; g.innerHTML = '';
    if (o.type === 'connector') { const a = get(o.from), b = get(o.to); if (!a || !b) return; const p = center(a), q = center(b);
      g.appendChild(mk('line', { x1: p.x, y1: p.y, x2: q.x, y2: q.y, stroke: '#475569', 'stroke-width': 2, 'marker-end': 'url(#ar)' }));
      if (o.text) { const t = mk('text', { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 - 6, 'text-anchor': 'middle', class: 'lbl' }); t.textContent = o.text; g.appendChild(t); } return; }
    const w = o.w || 200, h = o.h || 120;
    const shape = o.type === 'ellipse' ? mk('ellipse', { cx: o.x + w / 2, cy: o.y + h / 2, rx: w / 2, ry: h / 2 }) : mk('rect', { x: o.x, y: o.y, width: w, height: h, rx: o.type === 'sticky' ? 4 : o.type === 'frame' ? 10 : 6 });
    shape.setAttribute('fill', o.type === 'text' ? (o.color || 'transparent') : o.color || (o.type === 'frame' ? '#f8fafc' : o.type === 'sticky' ? '#fde68a' : '#ffffff'));
    shape.setAttribute('stroke', o.type === 'frame' ? '#94a3b8' : o.type === 'text' ? 'none' : '#334155'); shape.setAttribute('stroke-width', o.type === 'sticky' ? 0 : 1.5); if (o.type === 'sticky') shape.setAttribute('filter', 'drop-shadow(0 2px 2px rgba(0,0,0,.15))');
    g.appendChild(shape);
    const fo = mk('foreignObject', { x: o.x + 8, y: o.y + (o.type === 'frame' ? -34 : 8), width: Math.max(10, w - 16), height: o.type === 'frame' ? 30 : Math.max(10, h - 16) });
    const div = document.createElement('div'); div.className = 'txt ' + o.type; div.textContent = o.text || ''; fo.appendChild(div); g.appendChild(fo);
  }
  function render() {
    pending = false; const r = svg.getBoundingClientRect(); const vx = -view.x / view.k, vy = -view.y / view.k, vw = r.width / view.k, vh = r.height / view.k; const seen = new Set();
    const list = [...objs.entries()].map(([k, v]) => [k, v.toJSON()]).sort((a, b) => (a[1].z ?? 1) - (b[1].z ?? 1) || (a[1].type === 'frame' ? -1 : 0));
    for (const [oid, o] of list) {
      const vis = o.type === 'connector' || (o.x + (o.w || 200) > vx - 200 && o.x < vx + vw + 200 && o.y + (o.h || 120) > vy - 200 && o.y < vy + vh + 200);
      if (vis) { draw(oid, o); seen.add(oid); }
    }
    for (const [oid, g] of els) if (!seen.has(oid)) { g.remove(); els.delete(oid); }
    let order = 0; for (const [oid] of list) { const g = els.get(oid); if (g) { if ($('#objs').children[order] !== g) $('#objs').insertBefore(g, $('#objs').children[order] || null); order++; } }
    drawSelection();
  }
  objs.observeDeep(scheduleRender); idb.on('synced', scheduleRender);
  function drawSelection() { const s = $('#sel'); s.innerHTML = ''; for (const oid of selected) { const o = get(oid); if (!o || o.type === 'connector') continue; s.appendChild(mk('rect', { x: o.x - 4, y: o.y - 4, width: (o.w || 200) + 8, height: (o.h || 120) + 8, fill: 'none', stroke: '#2563eb', 'stroke-width': 2 / view.k, 'stroke-dasharray': '6 4' })); if (selected.size === 1 && canEdit) s.appendChild(mk('rect', { x: o.x + (o.w || 200) - 6, y: o.y + (o.h || 120) - 6, width: 12, height: 12, fill: '#2563eb', 'data-handle': oid, style: 'cursor:nwse-resize' })); } }
  // presence
  const cur = $('#cur'); svg.addEventListener('pointermove', (e) => provider.awareness.setLocalStateField('cursor', toWorld(e)));
  provider.awareness.on('change', () => { cur.innerHTML = ''; const ppl = [];
    provider.awareness.getStates().forEach((st, cid) => { if (!st.user) return; ppl.push(st.user); if (cid === doc.clientID || !st.cursor) return; const g = mk('g', { transform: `translate(${st.cursor.x} ${st.cursor.y}) scale(${1 / view.k})` }); g.appendChild(mk('path', { d: 'M0 0L0 16L5 12L9 20L12 18L8 11L14 11Z', fill: st.user.color })); const t = mk('text', { x: 14, y: 26, fill: st.user.color, class: 'curname' }); t.textContent = st.user.name; g.appendChild(t); cur.appendChild(g); });
    $('#people').innerHTML = `<span class="muted">Here now: ${ppl.map((u) => `<span class="dot" style="background:${u.color}" aria-hidden="true">${esc(u.name[0] || '?').toUpperCase()}</span> ${esc(u.name)}`).join(', ')}</span>`; });
  // interaction
  let drag = null;
  document.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => { tool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('on', x === b)); connectFrom = null; }));
  document.querySelector('[data-tool=select]')?.classList.add('on'); let connectFrom = null;
  svg.addEventListener('pointerdown', (e) => {
    svg.focus(); const p = toWorld(e); const g = e.target.closest('[data-id]'); const oid = g?.dataset.id; const handle = e.target.dataset?.handle;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey) || (!oid && tool === 'select' && e.shiftKey === false && e.target === svg && e.metaKey)) { drag = { pan: true, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; return; }
    if (handle && canEdit) { const o = get(handle); drag = { resize: handle, p, w: o.w || 200, h: o.h || 120 }; svg.setPointerCapture(e.pointerId); return; }
    if (tool === 'connector' && canEdit) { if (!oid) return; if (!connectFrom) { connectFrom = oid; selected = new Set([oid]); drawSelection(); return; } if (oid !== connectFrom) tx(() => setO(uid(), { type: 'connector', from: connectFrom, to: oid, z: 1 })); connectFrom = null; return; }
    if (tool !== 'select' && canEdit) { const nid = uid(); const sz = { sticky: [200, 200], rect: [220, 120], ellipse: [200, 120], text: [260, 60], frame: [600, 400] }[tool];
      tx(() => setO(nid, { type: tool, x: Math.round(p.x - sz[0] / 2), y: Math.round(p.y - sz[1] / 2), w: sz[0], h: sz[1], text: tool === 'frame' ? 'Frame' : '', color: tool === 'sticky' ? COLORS[Math.floor(Math.random() * 4)] : undefined, z: tool === 'frame' ? 0 : 2 }));
      selected = new Set([nid]); scheduleRender(); if (tool !== 'frame') setTimeout(() => editText(nid), 30); return; }
    if (oid) { if (e.shiftKey) selected.has(oid) ? selected.delete(oid) : selected.add(oid); else if (!selected.has(oid)) selected = new Set([oid]);
      if (canEdit) { const start = {}; for (const s of selected) { const o = get(s); if (o) start[s] = { x: o.x, y: o.y }; } drag = { move: true, p, start }; svg.setPointerCapture(e.pointerId); } drawSelection(); showComments(); return; }
    if (!e.shiftKey) selected = new Set(); drag = { marq: true, p }; drawSelection(); showComments();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return; const p = toWorld(e);
    if (drag.pan) { view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; applyView(); return; }
    if (drag.move) { const dx = p.x - drag.p.x, dy = p.y - drag.p.y; tx(() => { for (const [s, st] of Object.entries(drag.start)) setO(s, { x: Math.round(st.x + dx), y: Math.round(st.y + dy) }); }); return; }
    if (drag.resize) { tx(() => setO(drag.resize, { w: Math.max(40, Math.round(drag.w + p.x - drag.p.x)), h: Math.max(30, Math.round(drag.h + p.y - drag.p.y)) })); return; }
    if (drag.marq) { const m = $('#marq'); const r = svg.getBoundingClientRect(); const a = { x: drag.p.x * view.k + view.x, y: drag.p.y * view.k + view.y }, b = { x: e.clientX - r.left, y: e.clientY - r.top };
      Object.entries({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y), display: 'block' }).forEach(([k, v]) => m.setAttribute(k, v)); drag.q = p; }
  });
  svg.addEventListener('pointerup', () => {
    if (drag?.marq && drag.q) { const x1 = Math.min(drag.p.x, drag.q.x), x2 = Math.max(drag.p.x, drag.q.x), y1 = Math.min(drag.p.y, drag.q.y), y2 = Math.max(drag.p.y, drag.q.y);
      for (const [oid, v] of objs.entries()) { const o = v.toJSON(); if (o.type !== 'connector' && o.x >= x1 && o.y >= y1 && o.x + (o.w || 0) <= x2 && o.y + (o.h || 0) <= y2) selected.add(oid); } drawSelection(); }
    $('#marq').setAttribute('display', 'none'); drag = null; undo.stopCapturing();
  });
  svg.addEventListener('dblclick', (e) => { const g = e.target.closest('[data-id]'); if (g && canEdit) editText(g.dataset.id); });
  svg.addEventListener('contextmenu', (e) => e.preventDefault());
  function setO(oid, f) { let o = objs.get(oid); if (!o) { o = new Y.Map(); objs.set(oid, o); } for (const [k, v] of Object.entries(f)) if (v !== undefined) o.set(k, v); }
  function editText(oid) { const o = get(oid); if (!o || o.type === 'connector') return; const r = svg.getBoundingClientRect(); const ta = document.createElement('textarea'); ta.className = 'edit'; ta.value = o.text || '';
    Object.assign(ta.style, { left: r.left + o.x * view.k + view.x + 'px', top: r.top + (o.type === 'frame' ? o.y - 34 : o.y) * view.k + view.y + 'px', width: (o.w || 200) * view.k + 'px', height: (o.type === 'frame' ? 30 : o.h || 120) * view.k + 'px', fontSize: 15 * view.k + 'px' });
    document.body.appendChild(ta); ta.focus(); const done = () => { tx(() => setO(oid, { text: ta.value.slice(0, 4000) })); ta.remove(); undo.stopCapturing(); }; ta.onblur = done; ta.onkeydown = (e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) ta.blur(); }; }
  const keys = { v: 'select', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', c: 'connector', f: 'frame' };
  svg.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit) { tx(() => { for (const s of selected) { objs.delete(s); for (const [k, v] of objs.entries()) if (v.get('type') === 'connector' && (v.get('from') === s || v.get('to') === s)) objs.delete(k); } }); selected.clear(); drawSelection(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? undo.redo() : undo.undo(); }
    else if (!e.metaKey && !e.ctrlKey && keys[e.key]) document.querySelector(`[data-tool=${keys[e.key]}]`)?.click();
  });
  $('#undo') && ($('#undo').onclick = () => undo.undo()); $('#redo') && ($('#redo').onclick = () => undo.redo());
  // panels
  const panel = $('#panel'); let open = null;
  document.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { open = open === b.dataset.p ? null : b.dataset.p; panel.hidden = !open; if (open) PANELS[open](); }));
  const PANELS = {
    async comments() { const { comments } = await api(`/boards/${id}/comments`); const target = selected.size === 1 ? [...selected][0] : null; const list = comments.filter((c) => !target || c.object === target);
      panel.innerHTML = `<h2>Comments ${target ? 'on this object' : 'on the board'}</h2>${list.map((c) => `<div class="cm ${c.resolved ? 'res' : ''}"><b>${esc(c.author_name)}</b> <span class="muted">${new Date(c.at).toLocaleString()}</span><p>${esc(c.body)}</p>${canComment && !c.resolved ? `<button data-res="${c.id}" class="ghost">Resolve</button> <button data-rep="${c.id}" class="ghost">Reply</button>` : ''}</div>`).join('') || '<p class="muted">No comments yet.</p>'}
      ${!canComment ? '<p class="muted">You can read comments. Ask the board owner for commenter access to post.</p>' : ''}${canComment ? `<form id="cf"><textarea name="body" aria-label="Comment" placeholder="Comment. Use @name to mention someone." required></textarea><input type="hidden" name="parent"><button>Post</button></form>` : ''}`;
      panel.querySelectorAll('[data-res]').forEach((b) => (b.onclick = async () => { await api(`/boards/${id}/comments/${b.dataset.res}/resolve`, { method: 'POST' }); PANELS.comments(); }));
      panel.querySelectorAll('[data-rep]').forEach((b) => (b.onclick = () => { $('#cf').parent.value = b.dataset.rep; $('#cf').body.focus(); }));
      $('#cf') && ($('#cf').onsubmit = async (e) => { e.preventDefault(); const fd = Object.fromEntries(new FormData(e.target)); await api(`/boards/${id}/comments`, { method: 'POST', body: { ...fd, object: target, parent: fd.parent || null } }); PANELS.comments(); }); },
    async history() { const { versions } = await api(`/boards/${id}/versions`);
      panel.innerHTML = `<h2>Version history</h2>${canEdit ? '<form id="vf" class="row"><input name="label" placeholder="Name this version"><button>Save version</button></form>' : ''}<ul>${versions.map((v) => `<li>${esc(v.label)} <span class="muted">${new Date(v.at).toLocaleString()}, ${v.objects} objects${v.by_name ? ', ' + esc(v.by_name) : ''}</span> ${canEdit ? `<button data-v="${v.id}" class="ghost">Restore</button>` : ''}</li>`).join('') || '<li class="muted">No saved versions.</li>'}</ul>`;
      $('#vf') && ($('#vf').onsubmit = async (e) => { e.preventDefault(); await api(`/boards/${id}/versions`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); PANELS.history(); });
      panel.querySelectorAll('[data-v]').forEach((b) => (b.onclick = async () => { await api(`/boards/${id}/versions/${b.dataset.v}/restore`, { method: 'POST' }); PANELS.history(); })); },
    async ai() { const { jobs } = await api(`/boards/${id}/ai`);
      panel.innerHTML = `<h2>AI facilitator</h2><p><button id="ac">Cluster sticky notes</button> <span class="muted">Uses the selected notes, or every note on the board when none are selected.</span></p><form id="ad"><textarea name="prompt" aria-label="Diagram description" placeholder="Describe a diagram, e.g. the architecture of a URL shortener" required></textarea><button>Draw diagram</button></form><p><button id="as">Summarise the board</button></p>
      <h3>Recent</h3><ul>${jobs.map((j) => `<li><b>${j.kind}</b> ${j.status}: ${esc(typeof j.progress === 'string' ? j.progress : '')} ${j.status === 'done' ? `<button data-u="${j.id}" class="ghost">Undo</button>` : ''}</li>`).join('')}</ul><p class="muted">AI changes appear for everyone and can be undone by anyone with edit access.</p>`;
      const go = async (kind, body) => { await api(`/boards/${id}/ai/${kind}`, { method: 'POST', body }); PANELS.ai(); poll(); };
      $('#ac').onclick = () => { const notes = [...objs.entries()].filter(([, v]) => v.get('type') === 'sticky').map(([k]) => k); const sel = [...selected].filter((k) => notes.includes(k)); go('cluster', { ids: sel.length >= 2 ? sel : notes }); }; $('#as').onclick = () => go('summary', {});
      $('#ad').onsubmit = (e) => { e.preventDefault(); const r = svg.getBoundingClientRect(); go('diagram', { prompt: new FormData(e.target).get('prompt'), x: Math.round((r.width / 2 - view.x) / view.k - 400), y: Math.round((r.height / 2 - view.y) / view.k) }); };
      panel.querySelectorAll('[data-u]').forEach((b) => (b.onclick = async () => { await api(`/boards/${id}/ai/jobs/${b.dataset.u}/undo`, { method: 'POST' }); PANELS.ai(); })); },
    async share() { panel.innerHTML = `<h2>Share</h2><form id="sf" class="row"><select name="role"><option>editor</option><option>commenter</option><option>viewer</option></select><button>Create link</button></form><p id="sl"></p><h3>Add a person</h3><form id="mf" class="row"><input name="email" placeholder="Email"><select name="role"><option>editor</option><option>commenter</option><option>viewer</option></select><button>Add</button></form><p id="mm" class="muted"></p><ul>${info.members.map((m) => `<li>${esc(m.name)} <span class="muted">${m.role}</span></li>`).join('')}</ul>`;
      $('#sf').onsubmit = async (e) => { e.preventDefault(); const r = await api(`/boards/${id}/share`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); $('#sl').innerHTML = `<input readonly value="${location.origin + r.url}" style="width:100%">`; };
      $('#mf').onsubmit = async (e) => { e.preventDefault(); try { await api(`/boards/${id}/members`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); $('#mm').textContent = 'Added'; } catch (x) { $('#mm').textContent = x.message; } }; },
    export() { panel.innerHTML = `<h2>Export</h2><button id="es">SVG</button> <button id="ep">PNG</button> <button id="ef">PDF (print)</button>`;
      const svgText = () => { const all = [...objs.values()].map((v) => v.toJSON()).filter((o) => o.type !== 'connector'); const x = Math.min(...all.map((o) => o.x)) - 40, y = Math.min(...all.map((o) => o.y)) - 60, w = Math.max(...all.map((o) => o.x + (o.w || 0))) - x + 40, h = Math.max(...all.map((o) => o.y + (o.h || 0))) - y + 40;
        const saved = { ...view }; view = { x: 0, y: 0, k: 1 }; for (const [k, v] of objs.entries()) draw(k, v.toJSON()); const s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}"><style>.txt{font:15px sans-serif;white-space:pre-wrap}</style>${svg.querySelector('defs').outerHTML}<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fff"/>${$('#objs').innerHTML}</svg>`; view = saved; applyView(); return { s, w, h }; };
      const dl = (href, n) => { const a = document.createElement('a'); a.href = href; a.download = n; a.click(); };
      $('#es').onclick = () => dl(URL.createObjectURL(new Blob([svgText().s], { type: 'image/svg+xml' })), 'mirro.svg');
      $('#ep').onclick = () => { const { s, w, h } = svgText(); const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = Math.min(w, 8000); c.height = Math.min(h, 8000); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); dl(c.toDataURL('image/png'), 'mirro.png'); }; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s); };
      $('#ef').onclick = () => { const wnd = window.open(''); wnd.document.write(svgText().s); wnd.document.close(); wnd.print(); }; },
  };
  function showComments() { if (open === 'comments') PANELS.comments(); }
  let pollT; const poll = () => { clearTimeout(pollT); pollT = setTimeout(async () => { if (open === 'ai') { await PANELS.ai(); const { jobs } = await api(`/boards/${id}/ai`); if (jobs.some((j) => ['queued', 'running'].includes(j.status))) poll(); } }, 1500); };
  $('#bell').onclick = async () => { const { notifications } = await api('/notifications'); open = 'inbox'; panel.hidden = false; panel.innerHTML = `<h2>Inbox</h2><ul>${notifications.map((n) => `<li class="${n.read ? 'muted' : ''}"><a href="/board/${n.board}">${esc(n.body)}</a></li>`).join('') || '<li class="muted">Nothing new.</li>'}</ul>`; api('/notifications/read', { method: 'POST' }); };
  setInterval(async () => { try { const { notifications } = await api('/notifications'); const n = notifications.filter((x) => !x.read).length; $('#bell').textContent = n ? `Inbox (${n})` : 'Inbox'; } catch {} }, 15000);
  const r0 = svg.getBoundingClientRect(); view = { x: r0.width / 2 - 300, y: 120, k: 0.8 }; applyView();
  window.__mirro = { doc, provider, objs };
}
boot();
