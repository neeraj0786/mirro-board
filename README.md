# Mirro

A realtime collaborative whiteboard: infinite canvas, many editors at once without conflicts (Yjs CRDT), offline edits that merge, version history, comments with mentions, and an AI facilitator that clusters sticky notes, draws diagrams from text and summarises the board. Every AI result is a normal CRDT edit: it syncs to everyone and anyone with edit access can undo it.

Live: see the submission link. Sign up, create a board (blank, retro or user journey), share it with a role.

## Architecture
```
Browser: SVG canvas (pan, zoom, culling) + Y.Doc + y-indexeddb (offline) + y-websocket provider (sync and awareness: cursors, names)
   | websocket /ws/{board}?token=   (role checked on connect; writes from viewers and commenters are dropped by the server)
Sync server (server/rooms.js): one Y.Doc per board, every update stored, compaction to a snapshot every 300 updates
API (server/index.js): auth (scrypt, signed tokens), workspaces, boards, roles owner/editor/commenter/viewer, share links,
   REST objects (also the test hooks), versions (snapshot, restore as a new edit), comments with mentions, notifications
AI worker (server/ai.js): queued jobs with progress, GPT-OSS on Bedrock, result applied as one server-side transaction tagged with the job id
SQLite: users, workspaces, boards, members, share_links, updates, snapshots, comments, notifications, ai_jobs
```
How a conflict resolves: each object is a Y.Map, so two people changing different fields of one object both win; two people changing the same field converge on one value (Yjs orders concurrent writes by client id deterministically). Deletes win over concurrent moves. Undo is per user (Y.UndoManager tracks only local changes); AI changes are undone with the job's Undo button, which reverts exactly what the job created or moved.

## Numbers
- Test (`npm test`): 6 editors write 120 notes and fight over one object at once, a viewer tries to write, one editor goes offline and edits, compaction runs: all clients converge on the same 126 objects, the viewer's write is dropped, offline edits merge.
- 2,000 objects created in one bulk call in 68 ms; the board opens with viewport culling (see docs/perf.md).

## Test hooks (EVAL_MODE=true)
`POST /api/eval/session` returns a board and tokens for an owner, editor, commenter and viewer; open `/board/{id}?token=<token>` to use the board in a browser as that user. Objects: `GET/POST /api/boards/{id}/objects`, `PATCH/DELETE /api/boards/{id}/objects/{objectId}` with `Authorization: Bearer <token>`.

## Run
```
npm install && npm run build
AUTH_SECRET=<random> AWS_REGION=ap-south-1 npm start     # port 8080
npm test
```
