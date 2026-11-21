'use strict';

// End-to-end test of the server-authoritative version: HTTP, matchmaking, the
// server-run simulation (start -> ball drops -> shoot), and disconnect/reconnect
// with resume + leave. Uses Node's built-in WebSocket client.
//
// Run: node test-server.js   (exits 0 on success, 1 on failure)

const { spawn } = require('child_process');
const http = require('http');
const RoomsModule = require('./rooms');
const VERSION = RoomsModule.VERSION;

const PORT = 39217;
const BASE = 'http://127.0.0.1:' + PORT;
const WS = 'ws://127.0.0.1:' + PORT + '/ws';

let passed = 0, failed = 0;
function ok(n) { passed++; console.log('  \u2713 ' + n); }
function bad(n, d) { failed++; console.log('  \u2717 ' + n + (d ? ' -- ' + d : '')); }
function assert(c, n, d) { c ? ok(n) : bad(n, d); }

function httpGet(path) {
  return new Promise((res, rej) => {
    http.get(BASE + path, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', rej);
  });
}

class Client {
  constructor() {
    this.ws = new WebSocket(WS);
    this.queue = []; this.waiters = [];
    this.ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { m = { raw: ev.data }; }
      const i = this.waiters.findIndex((w) => w.pred(m));
      if (i >= 0) { const w = this.waiters.splice(i, 1)[0]; clearTimeout(w.timer); w.resolve(m); }
      else this.queue.push(m);
    });
  }
  open() { return new Promise((res, rej) => { this.ws.addEventListener('open', () => res()); this.ws.addEventListener('error', () => rej(new Error('ws error'))); }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  waitFor(pred, ms = 2000) {
    const i = this.queue.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0]);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { const k = this.waiters.findIndex((w) => w.timer === timer); if (k >= 0) this.waiters.splice(k, 1); rej(new Error('timeout')); }, ms);
      this.waiters.push({ pred, resolve: res, timer });
    });
  }
  gotNothing(ms = 300) { return new Promise((res) => setTimeout(() => res(this.queue.length === 0), ms)); }
  close() { try { this.ws.close(); } catch (e) {} }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Unit-level checks for the 4-player rules: seat order, turn rotation, hoop
// assignment, and per-player score arrays.
function matchRules() {
  console.log('Match rules (4 players):');
  const { Match } = require('./game');
  const sent = [];
  const M = new Match({ mode: 'duel' }, { 1: 'A', 2: 'B', 3: 'C', 4: 'D' }, (x) => sent.push(x), () => {});
  M.start();
  assert(M.n === 4 && M.order.join(',') === '1,2,3,4', 'four seated players keep seat order');
  const turns = [M.currentPlayer];
  for (let i = 0; i < 4; i++) { M.switchTurn(); turns.push(M.currentPlayer); }
  assert(turns.join('>') === '1>2>3>4>1', 'duel turns rotate 1 > 2 > 3 > 4 > 1');
  assert([1, 2, 3, 4].map((p) => M.targetHoop(p)).join(',') === 'right,left,right,left', 'players alternate target hoops');
  const st = M.stateObj();
  assert(st.n === 4 && st.s.length === 5 && st.h.length === 5 && st.o.length === 5, 'state carries per-player arrays');
  M.destroy();
  const F = new Match({ mode: 'frenzy', balls: 4 }, [ 'A', 'B', 'C' ], (x) => sent.push(x), () => {});
  assert(F.n === 3 && F.order.join(',') === '1,2,3', 'frenzy supports three seated players');
  assert(F.held[1] === -1 && F.held[2] === -1 && F.held[3] === -1, 'frenzy tracks held balls per player');
  F.destroy();
}

// Regression (the "same code re-enters the finished game" bug): once a match ends,
// the room must close so reusing the code opens a fresh game the other player can join.
function roomCloseRegression() {
  console.log('Room close on game over (regression):');
  const Rooms = require('./rooms');
  const mk = () => ({ alive: true, roomCode: null, role: 0, sent: [], send(s) { this.sent.push(s); } });
  const R = new Rooms({ graceMs: 50, log: () => {} });
  const a = mk(), b = mk();
  R._join(a, { type: 'join', v: VERSION, code: 'RC', name: 'A' });
  R._join(b, { type: 'join', v: VERSION, code: 'RC', name: 'B' });
  R._handleMessage(a, JSON.stringify({ t: 'ready' }));
  const room = R.rooms.get('RC');
  R._handleMessage(a, JSON.stringify({ t: 'start' }));
  assert(!room.match, 'host cannot start before everyone is ready');
  R._handleMessage(b, JSON.stringify({ t: 'start' }));
  assert(!room.match, 'non-host cannot start');
  R._handleMessage(b, JSON.stringify({ t: 'ready' }));
  assert(!room.match, 'readying up does not auto-start the match');
  R._handleMessage(b, JSON.stringify({ t: 'start' }));
  assert(!room.match, 'non-host start ignored even when all ready');
  R._handleMessage(a, JSON.stringify({ t: 'start' }));
  assert(!!room.match, 'host start begins the match once everyone is ready');
  R._finishRoom(room);   // simulate the match reaching game over
  assert(!R.rooms.has('RC'), 'room is closed at game over');
  assert(a.roomCode === null && b.roomCode === null, 'both sockets detached from the closed room');
  const c = mk(), d = mk();
  R._join(c, { type: 'join', v: VERSION, code: 'RC', name: 'A2' });
  R._join(d, { type: 'join', v: VERSION, code: 'RC', name: 'B2' });
  const room2 = R.rooms.get('RC');
  assert(!!(room2 && room2 !== room), 'reusing the code creates a brand-new room');
  const full = d.sent.map((x) => JSON.parse(x)).some((m) => m.type === 'room-full');
  assert(!full && !!(room2.seats[0] && room2.seats[1]), 'the other player can join the fresh room (no room-full)');
}

// A tab loaded before manual-start has no Start button. Such a legacy host must
// still get a match via the old auto-start contract, or the room would hang.
function legacyStartCompatibility() {
  console.log('Legacy client compatibility:');
  const mk = () => ({ alive: true, roomCode: null, role: 0, sent: [], send(s) { this.sent.push(s); } });
  const R = new RoomsModule({ graceMs: 50, log: () => {} });
  const oldHost = mk(), newGuest = mk();
  R._join(oldHost, { type: 'join', code: 'LEG', name: 'OldHost' });   // no version -> legacy
  R._join(newGuest, { type: 'join', v: VERSION, code: 'LEG', name: 'NewGuest' });
  R._handleMessage(oldHost, JSON.stringify({ t: 'ready' }));
  const room = R.rooms.get('LEG');
  R._handleMessage(newGuest, JSON.stringify({ t: 'ready' }));
  assert(!!(room && room.match), 'legacy host auto-starts once everyone is ready');
  if (room && room.match) R._finishRoom(room);

  const R2 = new RoomsModule({ graceMs: 50, log: () => {} });
  const a = mk(), b = mk();
  R2._join(a, { type: 'join', v: VERSION, code: 'CUR', name: 'A' });
  R2._join(b, { type: 'join', v: VERSION, code: 'CUR', name: 'B' });
  R2._handleMessage(a, JSON.stringify({ t: 'ready' }));
  R2._handleMessage(b, JSON.stringify({ t: 'ready' }));
  const cur = R2.rooms.get('CUR');
  assert(!(cur && cur.match), 'current host still waits for Start');
  R2._handleMessage(a, JSON.stringify({ t: 'start' }));
  assert(!!(cur && cur.match), 'current host starts manually');
  if (cur && cur.match) R2._finishRoom(cur);
}

async function run() {
  matchRules();
  roomCloseRegression();
  legacyStartCompatibility();

  console.log('HTTP:');
  const root = await httpGet('/');
  assert(root.status === 200 && /text\/html/.test(root.headers['content-type'] || ''), 'GET / serves html');
  const health = await httpGet('/health');
  let hj = {}; try { hj = JSON.parse(health.body); } catch (e) {}
  assert(health.status === 200 && hj.ok === true, 'GET /health ok');
  const man = await httpGet('/manifest.webmanifest');
  assert(man.status === 200, 'manifest served');

  console.log('Matchmaking:');
  const a = new Client(); await a.open();
  a.send({ type: 'join', v: VERSION, code: 'test', name: 'Alice' });
  const aj = await a.waitFor((m) => m.type === 'joined');
  assert(aj.role === 1 && aj.roomCode === 'TEST', 'first joiner is role 1, code normalized');
  const aToken = aj.token;
  // Host publishes settings up front (as the real client does on entering the lobby).
  a.send({ t: 'setup', o: { speed: 1.2, shotClock: 10, halfLength: 60, bounce: 0.7 } });

  const b = new Client(); await b.open();
  b.send({ type: 'join', v: VERSION, code: 'TEST', name: 'Bob' });
  const bj = await b.waitFor((m) => m.type === 'joined');
  assert(bj.role === 2 && bj.opponent === 'Alice', 'second joiner is role 2, sees opponent');
  const bToken = bj.token;
  const apj = await a.waitFor((m) => m.type === 'peer-joined');
  assert(apj.name === 'Bob', 'host told opponent joined');

  console.log('Ready gate:');
  // Both seats are filled but nobody readied — the match must NOT start yet.
  let early = false; try { await a.waitFor((m) => m.t === 'start', 600); early = true; } catch (e) {}
  assert(!early, 'match does not start until both players ready');
  a.send({ t: 'ready' });
  const lob1 = await a.waitFor((m) => m.type === 'lobby' && m.p && m.p[0] && m.p[0].ready === true, 2000);
  assert(lob1.p[0].ready === true && lob1.p[1].ready === false, 'lobby shows P1 ready, P2 not');
  let onlyOne = false; try { await a.waitFor((m) => m.t === 'start', 600); onlyOne = true; } catch (e) {}
  assert(!onlyOne, 'still no start with only one player ready');
  a.send({ t: 'start' });
  let earlyStart = false; try { await a.waitFor((m) => m.t === 'start', 500); earlyStart = true; } catch (e) {}
  assert(!earlyStart, 'host start is rejected while someone is not ready');
  b.send({ t: 'ready' });
  await a.waitFor((m) => m.type === 'lobby' && m.p && m.p[1] && m.p[1].ready === true, 2000);

  console.log('Start after both ready:');
  let autoStart = false; try { await a.waitFor((m) => m.t === 'start', 600); autoStart = true; } catch (e) {}
  assert(!autoStart, 'readying everyone does not auto-start');
  b.send({ t: 'start' });
  let nonHostStart = false; try { await a.waitFor((m) => m.t === 'start', 500); nonHostStart = true; } catch (e) {}
  assert(!nonHostStart, 'non-host start is ignored');
  a.send({ t: 'start' });
  const aStart = await a.waitFor((m) => m.t === 'start', 3000);
  const bStart = await b.waitFor((m) => m.t === 'start', 3000);
  assert(aStart.names[1] === 'Alice' && aStart.names[2] === 'Bob' && aStart.n === 2, 'both receive start with names');
  assert(bStart.o && bStart.o.shotClock === 10, "host's options were used, not defaults");
  const ball1 = await b.waitFor((m) => m.t === 'ball', 3000);
  assert(typeof ball1.x === 'number' && typeof ball1.y === 'number', 'server streams ball position');

  // Ball drops and settles; then it's player 1's turn (grounded, not waiting).
  const grounded = await a.waitFor((m) => m.t === 'state' && m.gr === 1 && m.cp === 1 && m.wn === 0, 10000);
  assert(!!grounded, 'ball settles and it is P1 turn');

  // P1 shoots; server registers it (shot event + shots incremented).
  a.send({ t: 'shot', vx: 22, vy: -34 });
  const shotEvt = await a.waitFor((m) => m.t === 'evt' && m.k === 'shot', 2000);
  assert(!!shotEvt, 'server accepts the shot and broadcasts it');
  const afterShot = await a.waitFor((m) => m.t === 'state' && m.h[1] >= 1, 2000);
  assert(afterShot.h[1] >= 1, 'shot count incremented server-side');
  // Joiner cannot shoot on P1 turn (server ignores it) -> no shot count for P2.
  b.send({ t: 'shot', vx: 10, vy: -10 });
  await wait(200);
  const st2 = await a.waitFor((m) => m.t === 'state', 2000);
  assert(st2.h[2] === 0, 'out-of-turn shot from joiner is ignored');

  console.log('Live rooms are locked:');
  const c = new Client(); await c.open();
  c.send({ type: 'join', v: VERSION, code: 'TEST', name: 'Carol' });
  const full = await c.waitFor((m) => m.type === 'room-full');
  assert(full.type === 'room-full', 'a new player cannot join a live match'); c.close();
  console.log('Bad code:');
  const d = new Client(); await d.open();
  d.send({ type: 'join', v: VERSION, code: '  ', name: 'Dan' });
  const err = await d.waitFor((m) => m.type === 'error');
  assert(/code/i.test(err.reason || ''), 'empty code errors'); d.close();

  console.log('Four-player room:');
  const q = [];
  for (let i = 0; i < 4; i++) {
    const cl = new Client(); await cl.open(); q.push(cl);
    cl.send({ type: 'join', v: VERSION, code: 'FOUR', name: 'P' + (i + 1) });
    const j = await cl.waitFor((m) => m.type === 'joined');
    assert(j.role === i + 1, 'seat ' + (i + 1) + ' assigned');
  }
  q[0].send({ t: 'setup', o: { speed: 1.1, shotClock: 10, halfLength: 60, bounce: 0.7 } });
  for (const cl of q) cl.send({ t: 'ready' });
  await q[0].waitFor((m) => m.type === 'lobby' && m.p && m.p[3] && m.p[3].ready === true, 2000);
  let fourAuto = false; try { await q[0].waitFor((m) => m.t === 'start', 600); fourAuto = true; } catch (e) {}
  assert(!fourAuto, 'four ready players still wait for the host');
  q[0].send({ t: 'start' });
  const starts = await Promise.all(q.map((cl) => cl.waitFor((m) => m.t === 'start', 3000)));
  assert(starts[0].n === 4 && starts[0].names[4] === 'P4', '4-player start carries all names');
  const st4 = await q[3].waitFor((m) => m.t === 'state' && m.n === 4, 3000);
  assert(st4.s.length === 5 && st4.s[4] === 0, 'state has a score slot per seat');
  const late = new Client(); await late.open();
  late.send({ type: 'join', v: VERSION, code: 'FOUR', name: 'P5' });
  const full5 = await late.waitFor((m) => m.type === 'room-full');
  assert(full5.type === 'room-full', 'fifth player rejected'); late.close();
  q.forEach((cl) => cl.close());

  console.log('Disconnect is silent for the opponent:');
  // Drain A's queue so we can prove nothing new of note arrives.
  a.queue.length = 0;
  b.close();
  // A must NOT be told the opponent dropped...
  let toldDropped = false;
  try { await a.waitFor((m) => m.type === 'peer-disconnected', 800); toldDropped = true; } catch (e) {}
  assert(!toldDropped, 'opponent is NOT notified of the drop');
  // ...and A's game keeps running (state heartbeats keep arriving).
  const stillLive = await a.waitFor((m) => m.t === 'state', 2000);
  assert(!!stillLive, 'match keeps streaming to the remaining player');

  console.log('Silent reconnect resyncs only the returning player:');
  const b2 = new Client(); await b2.open();
  a.queue.length = 0;
  b2.send({ type: 'join', v: VERSION, code: 'TEST', name: 'Bob', token: bToken });
  const b2j = await b2.waitFor((m) => m.type === 'joined');
  assert(b2j.reconnect === true && b2j.role === 2 && b2j.match === true, 'reconnect reclaims seat, match still live');
  const resync = await b2.waitFor((m) => m.t === 'resync', 3000);
  assert(resync.st && typeof resync.st.s[1] === 'number', 'returning player gets a full resync');
  let toldBack = false;
  try { await a.waitFor((m) => m.type === 'peer-reconnected', 800); toldBack = true; } catch (e) {}
  assert(!toldBack, 'opponent is NOT notified of the return either');

  console.log('Clocks hold while the CURRENT player is away:');
  // Fresh room so we control whose turn it is. After start it is always P1's turn.
  const x = new Client(); await x.open(); x.send({ type: 'join', v: VERSION, code: 'HOLD', name: 'X' });
  await x.waitFor((m) => m.type === 'joined');
  x.send({ t: 'setup', o: { speed: 1, shotClock: 12, halfLength: 90, bounce: 0.7 } });
  const y = new Client(); await y.open(); y.send({ type: 'join', v: VERSION, code: 'HOLD', name: 'Y' });
  const yj = await y.waitFor((m) => m.type === 'joined');
  await x.waitFor((m) => m.type === 'peer-joined');
  x.send({ t: 'ready' }); y.send({ t: 'ready' });
  await x.waitFor((m) => m.type === 'lobby' && m.p && m.p[1] && m.p[1].ready === true, 2000);
  x.send({ t: 'start' });
  await y.waitFor((m) => m.t === 'start', 3000);   // host starts once both ready
  await y.waitFor((m) => m.t === 'state' && m.gr === 1 && m.cp === 1 && m.wn === 0, 10000); // P1's turn, live
  // P1 (x) is the current player. Drop x; y (connected, not current) keeps watching.
  x.close();
  y.queue.length = 0;
  const s1 = await y.waitFor((m) => m.t === 'state', 2000);
  await wait(1700);
  const s2 = await y.waitFor((m) => m.t === 'state', 2000);
  assert(s2.sc === s1.sc, 'shot clock frozen while current player is away (' + s1.sc + '->' + s2.sc + ')');
  assert(s2.gt === s1.gt, 'game clock frozen while current player is away (' + s1.gt + '->' + s2.gt + ')');
  y.close();

  console.log('Frenzy mode (simultaneous, multi-ball):');
  const fa = new Client(); await fa.open();
  fa.send({ type: 'join', v: VERSION, code: 'FRENZY', name: 'Fay' });
  await fa.waitFor((m) => m.type === 'joined');
  fa.send({ t: 'setup', o: { mode: 'frenzy', balls: 4, halfLength: 60, pointsPer: 4, bonusSecs: 10, scoreMode: 'own', speed: 1.1, bounce: 0.7 } });
  const fb = new Client(); await fb.open();
  fb.send({ type: 'join', v: VERSION, code: 'FRENZY', name: 'Gus' });
  await fb.waitFor((m) => m.type === 'joined');
  await fa.waitFor((m) => m.type === 'peer-joined');
  fa.send({ t: 'ready' }); fb.send({ t: 'ready' });
  await fa.waitFor((m) => m.type === 'lobby' && m.p && m.p[1] && m.p[1].ready === true, 2000);
  fa.send({ t: 'start' });
  const faStart = await fa.waitFor((m) => m.t === 'start', 3000);
  await fb.waitFor((m) => m.t === 'start', 3000);
  assert(faStart.o && faStart.o.mode === 'frenzy' && faStart.o.balls === 4, 'frenzy start carries mode + even ball count');
  const fballs = await fb.waitFor((m) => m.t === 'balls', 3000);
  assert(Array.isArray(fballs.b) && fballs.b.length === 4, 'server streams the 4-ball array');
  const startBalls = fballs.b.slice();

  // Grab a ball; the grabber should see it anchored (h===1).
  const target = startBalls[1];
  fa.queue.length = 0;
  fa.send({ t: 'grab', x: target.x, y: target.y });
  const heldFrame = await fa.waitFor((m) => m.t === 'balls' && m.b.some((x) => x.i === target.i && x.h === 1), 2000);
  assert(!!heldFrame, 'grab anchors the nearest ball for the grabber');

  // Opponent tries to grab the SAME (protected) ball — must fail. A heartbeat
  // balls frame (~1/s) reflects the truth: still held by 1, nobody holds it as 2.
  fb.queue.length = 0;
  fb.send({ t: 'grab', x: target.x, y: target.y });
  await wait(200);
  const chk = await fb.waitFor((m) => m.t === 'balls', 2000);
  const tb = chk.b.find((x) => x.i === target.i);
  assert(tb && tb.h === 1, 'protected ball stays with the original grabber');
  assert(!chk.b.some((x) => x.h === 2), 'opponent cannot grab a ball being aimed');

  // Shoot the held ball: shot event + shots incremented in frenzy state.
  fa.queue.length = 0;
  fa.send({ t: 'shot', i: target.i, vx: 30, vy: -35 });
  const fshot = await fa.waitFor((m) => m.t === 'evt' && m.k === 'shot' && m.i === target.i, 2000);
  assert(!!fshot, 'frenzy shot accepted for the aimed ball');
  const fstate = await fa.waitFor((m) => m.t === 'state' && m.md === 'frenzy' && m.h[1] >= 1, 2000);
  assert(fstate.h[1] >= 1, 'frenzy shot increments the shooter\u2019s shot count');
  fa.close(); fb.close();

  console.log('Leave ends the match:');
  a.send({ t: 'leave' });
  const left = await b2.waitFor((m) => m.type === 'peer-left', 3000);
  assert(!!left, 'remaining player told the other left');

  a.close(); b2.close();
  await wait(100);
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  return failed === 0;
}

const child = spawn(process.execPath, ['server.js'], {
  cwd: __dirname, env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: ['ignore', 'pipe', 'inherit']
});
let ready = false;
child.stdout.on('data', (d) => {
  process.stdout.write('[server] ' + d);
  if (!ready && /listening on/i.test(d.toString())) {
    ready = true;
    run().then((s) => { child.kill(); process.exit(s ? 0 : 1); }).catch((e) => { console.error('TEST ERROR:', e); child.kill(); process.exit(1); });
  }
});
setTimeout(() => { if (!ready) { console.error('server did not start'); child.kill(); process.exit(1); } }, 5000);
