'use strict';

// End-to-end test for the single-player Orbit Live hub:
//   - HTTP health + app routes (/, /admin/)
//   - session heartbeat registers a session (no socket needed to play)
//   - admin password gate + session listing over HTTP
//   - the WebSocket relay only carries traffic for a controlled session
//   - admin emoji policy is validated server-side and relayed to the player
//   - player state / admin taps / clear relay both ways
//   - closing the admin releases control and resets the policy
//   - a dropped player keeps the same session/queue for PLAYER_AWAY_MS, then
//     the admin is told the player left and the session id is tombstoned
//
// Boots the server in-process and uses Node's built-in fetch + global WebSocket
// (Node >= 21). Run with: node test-server.js

const { validateEmoji } = require('./emoji');

const PORT = process.env.TEST_PORT || 3499;
process.env.PORT = String(PORT);
process.env.HOST = '127.0.0.1';
process.env.ADMIN_PASSWORD = 'DINO';
process.env.ADMIN_GRACE_MS = '1000';
process.env.PLAYER_AWAY_MS = '700';
process.env.ENDED_SESSION_TTL_MS = '60000';
process.env.RECENT_EMOJIS_FILE = '/tmp/orbit-recents-test-' + process.pid + '.json';

require('./server.js');

const BASE = 'http://127.0.0.1:' + PORT;
const WS = 'ws://127.0.0.1:' + PORT + '/ws';

let passed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  \u2713 ' + label); }
  else { console.error('  \u2717 ' + label); throw new Error('assertion failed: ' + label); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(method, path, body, headers) {
  const opts = { method, headers: Object.assign({}, headers || {}) };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(BASE + path, opts);
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, data };
}

function wsClient(name) {
  const ws = new WebSocket(WS);
  const msgs = [];
  const waiters = [];
  ws.addEventListener('message', (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    for (let i = 0; i < waiters.length; i++) {
      if (waiters[i].pred(m)) { const w = waiters.splice(i, 1)[0]; clearTimeout(w.timer); w.resolve(m); return; }
    }
    msgs.push(m);
  });
  return {
    ws,
    open: () => new Promise((res, rej) => {
      if (ws.readyState === 1) return res();
      ws.addEventListener('open', () => res(), { once: true });
      ws.addEventListener('error', () => rej(new Error(name + ' ws error')), { once: true });
    }),
    send: (o) => ws.send(JSON.stringify(o)),
    close: () => ws.close(),
    waitFor: (pred, ms = 4000) => new Promise((resolve, reject) => {
      for (let i = 0; i < msgs.length; i++) { if (pred(msgs[i])) { const m = msgs.splice(i, 1)[0]; return resolve(m); } }
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.timer === timer); if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(name + ' timed out'));
      }, ms);
      waiters.push({ pred, resolve, timer });
    }),
    noneFor: (pred, ms = 400) => new Promise((resolve) => {
      setTimeout(() => { resolve(!msgs.some(pred)); }, ms);
    }),
  };
}

function emojiUnitTests() {
  console.log('Emoji validation');
  ok(validateEmoji('\u{1F984}').ok, 'unicorn is allowed');
  ok(validateEmoji('\u2615').ok, 'coffee is allowed');
  ok(!validateEmoji('hello').ok, 'plain text is rejected');
  ok(validateEmoji('\u2764\uFE0F').ok, 'the heart emoji is allowed');
  ok(validateEmoji('\u2764').ok, 'the heart without a variation selector is allowed');
  ok(validateEmoji('\u{1F346}').ok, 'eggplant is allowed (food)');
  ok(validateEmoji('\u{1F351}').ok, 'peach is allowed (food)');
  ok(validateEmoji('\u{1F344}').ok, 'mushroom is allowed (food)');
  ok(validateEmoji('\u{1F357}').ok, 'poultry leg is allowed (food)');
  ok(validateEmoji('\u{1F414}').ok, 'chicken is allowed (food)');
  ok(validateEmoji('\u{1F3B2}').ok, 'the game die is allowed');
  ok(validateEmoji('\u{1F4A9}').ok, 'the poop emoji is allowed');
  ok(!validateEmoji('\u{1F377}').ok, 'alcohol (wine) is still rejected');
  ok(!validateEmoji('\u{1F595}').ok, 'middle finger is rejected');
  ok(!validateEmoji('\u{1F984}\u{1F984}').ok, 'multiple emoji are rejected');
  ok(validateEmoji('\u{1F1FA}\u{1F1F8}').ok, 'a flag is allowed');
  ok(validateEmoji('\u{1F468}\u200D\u{1F9B0}').ok, 'an unrelated ZWJ emoji is allowed');

  // Same-sex couples + families are now disallowed.
  ok(!validateEmoji('\u{1F46D}').ok, 'two women holding hands is rejected');
  ok(!validateEmoji('\u{1F46C}').ok, 'two men holding hands is rejected');
  ok(!validateEmoji('\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F469}').ok, 'woman+woman couple is rejected');
  ok(!validateEmoji('\u{1F468}\u200D\u2764\uFE0F\u200D\u{1F468}').ok, 'man+man couple is rejected');
  ok(!validateEmoji('\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F469}').ok, 'woman+woman kiss is rejected');
  ok(!validateEmoji('\u{1F468}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F468}').ok, 'man+man kiss is rejected');
  ok(!validateEmoji('\u{1F9D1}\u200D\u2764\uFE0F\u200D\u{1F9D1}').ok, 'neutral couple is rejected');
  ok(!validateEmoji('\u{1F9D1}\u200D\u{1F91D}\u200D\u{1F9D1}').ok, 'people holding hands is rejected');
  ok(!validateEmoji('\u{1F46A}').ok, 'the family emoji is rejected');
  ok(!validateEmoji('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}').ok, 'a mixed family is rejected');
  ok(!validateEmoji('\u{1F468}\u200D\u{1F468}\u200D\u{1F466}').ok, 'a same-sex family is rejected');
  ok(!validateEmoji('\u{1F469}\u200D\u{1F469}\u200D\u{1F467}').ok, 'another same-sex family is rejected');
  ok(!validateEmoji('\u{1F469}\u200D\u{1F467}').ok, 'a single-parent family is rejected');
  ok(!validateEmoji('\u{1F468}\u{1F3FD}\u200D\u2764\uFE0F\u200D\u{1F468}\u{1F3FF}').ok, 'skin-tone couple variants are rejected too');
  ok(validateEmoji('\u{1F46B}').ok, 'opposite-sex holding hands is still allowed');
}

function recentsStoreTest() {
  console.log('Recent emoji persistence');
  const fs = require('fs');
  const { createStore } = require('./recents');
  const file = '/tmp/orbit-recents-unit-' + process.pid + '.json';
  try { fs.unlinkSync(file); } catch (e) {}
  const a = createStore(file);
  a.add('\u{1F984}'); // unicorn
  a.add('\u{1F355}'); // pizza
  a.add('\u{1F984}'); // move unicorn back to the front
  const b = createStore(file); // fresh load from disk
  const list = b.list();
  ok(list[0] === '\u{1F984}' && list[1] === '\u{1F355}' && list.length === 2, 'recents persist, dedupe, and stay most-recent-first');
}

async function staleSessionListTest() {
  console.log('Idle sessions are hidden from the admin list');
  const Rooms = require('./rooms');
  const R = new Rooms({ listStaleMs: 150, log: () => {} });
  const token = R.adminLogin('DINO');
  R.ping('stale-list-test-1', 0);
  await sleep(260);
  R.ping('fresh-list-test-2', 0);
  const list = R.listSessions(token) || [];
  ok(!list.some((s) => s.id === 'stale-list-test-1'), 'an abandoned (non-pinging) session is hidden');
  ok(list.some((s) => s.id === 'fresh-list-test-2'), 'a recently pinging session is listed');
}

async function main() {
  emojiUnitTests();
  recentsStoreTest();
  await staleSessionListTest();
  await sleep(300);

  console.log('HTTP');
  const health = await http('GET', '/health');
  ok(health.status === 200 && health.data.ok === true, 'GET /health -> ok:true');
  const idx = await http('GET', '/');
  ok(idx.status === 200, 'GET / serves the app');
  const adminPage = await http('GET', '/admin/');
  ok(adminPage.status === 200, 'GET /admin/ serves the app');

  console.log('Session heartbeat (no socket needed to play)');
  const id = 'test-session-abc123';
  const ping = await http('POST', '/api/session/ping', { id, moonCount: 3 });
  ok(ping.status === 200 && ping.data.ok === true, 'session ping registers the session');
  ok(ping.data.control === false, 'no admin -> control is false');
  ok(ping.data.policy && ping.data.policy.remaining === 0, 'fresh session has no armed policy');
  const badPing = await http('POST', '/api/session/ping', { id: 'x', moonCount: 0 });
  ok(badPing.data.ok === false, 'invalid session id is rejected');

  console.log('Admin login + listing (HTTP, no socket)');
  const wrong = await http('POST', '/api/admin/login', { password: 'nope' });
  ok(wrong.status === 401, 'wrong password is rejected');
  const login = await http('POST', '/api/admin/login', { password: 'DINO' });
  ok(login.status === 200 && !!login.data.token, 'DINO logs in and returns a token');
  const token = login.data.token;

  const unauth = await http('GET', '/api/admin/sessions');
  ok(unauth.status === 401, 'session list requires admin auth');
  const list = await http('GET', '/api/admin/sessions', undefined, { Authorization: 'Bearer ' + token });
  ok(list.status === 200 && list.data.ok === true, 'admin can list sessions over HTTP');
  const sess = (list.data.sessions || []).find((s) => s.id === id);
  ok(!!sess, 'the pinging session is listed');
  ok(sess.moonCount === 3, 'the session carries its object count');
  ok(sess.control === false, 'the listed session is not being controlled yet');
  ok(!('playerCount' in sess) && !('players' in sess), 'no player-count tracking in the listing');

  console.log('Player quit');
  const byeId = 'quit-session-test-1';
  await http('POST', '/api/session/ping', { id: byeId, moonCount: 0 });
  const bye = await http('POST', '/api/session/bye', { id: byeId });
  ok(bye.status === 200 && bye.data.ok === true, 'a player can end their session');
  const afterBye = await http('GET', '/api/admin/sessions', undefined, { Authorization: 'Bearer ' + token });
  ok(!(afterBye.data.sessions || []).some((x) => x.id === byeId), 'the quit session is removed from the admin list');

  console.log('Relay opens and connects player + admin');
  const P = wsClient('P'); await P.open();
  P.send({ type: 'hello', role: 'player', id });
  const ph = await P.waitFor((m) => m.type === 'hello-ok');
  ok(ph.role === 'player' && ph.control === false, 'player relay attaches without an admin');

  const A = wsClient('A'); await A.open();
  A.send({ type: 'hello', role: 'admin', id, token });
  const ah = await A.waitFor((m) => m.type === 'hello-ok');
  ok(ah.role === 'admin' && ah.control === true, 'admin relay attaches and takes control');
  await P.waitFor((m) => m.t === 'control-on');
  ok(true, 'player is told an admin took control');

  console.log('Admin queues emoji batches');
  A.send({ t: 'queue', emoji: '\u{1F984}', count: 1 });
  const ack = await A.waitFor((m) => m.t === 'ack');
  ok(ack.ok === true && ack.queue && ack.queue.active && ack.queue.active.emoji === '\u{1F984}' && ack.queue.active.remaining === 1, 'admin queues a unicorn for the next tap');
  const pp = await P.waitFor((m) => m.t === 'policy');
  ok(pp.emoji === '\u{1F984}' && pp.remaining === 1, 'player receives only the active emoji');
  const qs1 = await A.waitFor((m) => m.t === 'queue-state' && m.active && m.active.emoji === '\u{1F984}' && m.active.remaining === 1);
  ok(qs1.active.emoji === '\u{1F984}', 'the admin queue list shows the active emoji');
  const rec1 = await A.waitFor((m) => m.t === 'recents' && (m.emojis || []).includes('\u{1F984}'));
  ok(rec1.emojis[0] === '\u{1F984}', 'the queued emoji is added to recents and broadcast');

  A.send({ t: 'queue', emoji: '\u{1F355}', count: 2 }); // pizza
  const ack2 = await A.waitFor((m) => m.t === 'ack');
  ok(ack2.queue.active.emoji === '\u{1F984}' && ack2.queue.queued.length === 1 && ack2.queue.queued[0].emoji === '\u{1F355}', 'a second emoji waits in the admin-only queue');
  const qs2 = await A.waitFor((m) => m.t === 'queue-state' && m.active && m.active.emoji === '\u{1F984}' && m.queued && m.queued.length === 1 && m.queued[0].emoji === '\u{1F355}');
  ok(qs2.queued[0].emoji === '\u{1F355}' && qs2.queued[0].remaining === 2, 'the admin queue list shows the queued pizza');
  const rec2 = await A.waitFor((m) => m.t === 'recents' && (m.emojis || []).includes('\u{1F355}'));
  ok(rec2.emojis[0] === '\u{1F355}' && rec2.emojis.includes('\u{1F984}'), 'recents keep the newest emoji first');
  const recList = await http('GET', '/api/admin/sessions', undefined, { Authorization: 'Bearer ' + token });
  ok((recList.data.recents || []).includes('\u{1F355}') && (recList.data.recents || []).includes('\u{1F984}'), 'recents are returned to future admin sessions over HTTP');
  ok(await P.noneFor((m) => m.t === 'policy' && m.emoji === '\u{1F355}', 250), 'the player is not told about the queued emoji (surprise)');

  console.log('Consuming the active batch promotes the queue');
  P.send({
    t: 'state',
    moons: [{ id: 1, x: 500, y: 300, emoji: '\u{1F984}', color: '#fff' }],
    moonCount: 1,
    world: { w: 420, h: 800, earthX: 210, earthY: 400, earthR: 36, moonR: 6 },
    policy: { emoji: '\u{1F984}', remaining: 0, version: pp.version },
  });
  const qs3 = await A.waitFor((m) => m.t === 'queue-state' && m.active && m.active.emoji === '\u{1F355}' && m.active.remaining === 2);
  ok(qs3.active.emoji === '\u{1F355}', 'the admin queue list promotes the pizza after the unicorn is used');
  const pp2 = await P.waitFor((m) => m.t === 'policy' && m.emoji === '\u{1F355}');
  ok(pp2.remaining === 2, 'the queued pizza becomes active after the unicorn is used and is sent silently');

  console.log('Player state relays to the admin; active countdown echoes back');
  P.send({
    t: 'state',
    moons: [{ id: 2, x: 600, y: 320, emoji: '\u{1F355}', color: '#fff' }],
    moonCount: 1,
    world: { w: 420, h: 800, earthX: 210, earthY: 400, earthR: 36, moonR: 6 },
    policy: { emoji: '\u{1F355}', remaining: 1, version: pp2.version },
  });
  const st = await A.waitFor((m) => m.t === 'state' && m.moons && m.moons[0] && m.moons[0].emoji === '\u{1F355}');
  ok(st.moons.length === 1 && st.moons[0].emoji === '\u{1F355}', 'admin receives the player state');
  ok(st.world && st.world.w === 420 && st.world.h === 800 && st.world.earthX === 210, 'admin receives the player world metadata for correct tap mapping');
  ok(st.policy.remaining === 1, 'active countdown is echoed back to the admin');

  console.log('Admin taps / clear relay to the player');
  A.send({ t: 'tap', x: 700, y: 400, vx: 50, vy: -20 });
  const tap = await P.waitFor((m) => m.t === 'tap');
  ok(tap.x === 700 && tap.vx === 50, 'admin tap is relayed to the player');
  A.send({ t: 'clear' });
  await P.waitFor((m) => m.t === 'clear');
  ok(true, 'admin clear is relayed to the player');

  console.log('Inappropriate / multi emoji rejected server-side');
  A.send({ t: 'queue', emoji: '\u{1F595}', count: 3 }); // middle finger
  const err1 = await A.waitFor((m) => m.t === 'err');
  ok(/not allowed/i.test(err1.reason), 'an inappropriate emoji is refused');
  A.send({ t: 'queue', emoji: '\u{1F984}\u{1F984}', count: 3 });
  const err2 = await A.waitFor((m) => m.t === 'err');
  ok(/exactly one/i.test(err2.reason), 'multiple emoji are refused');
  ok(await P.noneFor((m) => m.t === 'policy' && m.emoji === '\u{1F595}'), 'the player never receives an invalid policy');

  console.log('Brief admin disconnect (grace) then release');
  A.close();
  await sleep(150);
  const during = await http('POST', '/api/session/ping', { id, moonCount: 1 });
  ok(during.data.control === true, 'control survives a brief admin disconnect (grace)');

  const A2 = wsClient('A2'); await A2.open();
  A2.send({ type: 'hello', role: 'admin', id, token });
  const ah2 = await A2.waitFor((m) => m.type === 'hello-ok');
  ok(ah2.queue && ah2.queue.active && ah2.queue.active.emoji === '\u{1F355}' && ah2.queue.active.remaining >= 1, 'queued emoji state is preserved across a reconnect during grace');

  A2.close();
  await P.waitFor((m) => m.t === 'control-off', 4000);
  ok(true, 'control releases after the admin grace expires');

  console.log('Player away grace + same-session rejoin');
  const awayId = 'away-session-test-1';
  const P3 = wsClient('P3'); await P3.open();
  P3.send({ type: 'hello', role: 'player', id: awayId });
  await P3.waitFor((m) => m.type === 'hello-ok');
  const A3 = wsClient('A3'); await A3.open();
  A3.send({ type: 'hello', role: 'admin', id: awayId, token });
  const ah3 = await A3.waitFor((m) => m.type === 'hello-ok');
  ok(ah3.role === 'admin', 'admin attaches to the away-test session');
  await P3.waitFor((m) => m.t === 'control-on');
  A3.send({ t: 'queue', emoji: '\u{1F680}', count: 1 }); // rocket
  await A3.waitFor((m) => m.t === 'ack');
  P3.close();
  const gone = await A3.waitFor((m) => m.t === 'player-gone');
  ok(gone.awayMs >= 500, 'the admin is told the player is away with a rejoin window');

  const P4 = wsClient('P4'); await P4.open();
  P4.send({ type: 'hello', role: 'player', id: awayId });
  await P4.waitFor((m) => m.type === 'hello-ok');
  await A3.waitFor((m) => m.t === 'player-joined');
  ok(true, 'the player can reattach to the same session inside the window');
  const joinedPing = await http('POST', '/api/session/ping', { id: awayId, moonCount: 0 });
  ok(joinedPing.data.control === true && joinedPing.data.policy && joinedPing.data.policy.emoji === '\u{1F680}' && joinedPing.data.policy.remaining === 1, 'the session and its queued emoji survive the rejoin');

  P4.close();
  await A3.waitFor((m) => m.t === 'player-gone');
  const ended = await A3.waitFor((m) => m.t === 'session-ended' && m.reason === 'player-left', 3000);
  ok(ended.code === awayId, 'the admin is told the player has left after the away window');
  const endedPing = await http('POST', '/api/session/ping', { id: awayId, moonCount: 0 });
  ok(endedPing.data && endedPing.data.ended === true, 'the old session id is tombstoned');
  const fresh = await http('POST', '/api/session/ping', { id: 'away-session-test-2', moonCount: 0 });
  ok(fresh.data.ok === true && fresh.data.control === false, 'a restarted game with a new id creates a new session');
  A3.close();

  const logout = await http('POST', '/api/admin/logout', {}, { Authorization: 'Bearer ' + token });
  ok(logout.status === 200, 'admin can log out');
  const after = await http('GET', '/api/admin/sessions', undefined, { Authorization: 'Bearer ' + token });
  ok(after.status === 401, 'the logged-out token is rejected');

  console.log('\nAll ' + passed + ' checks passed.');
  process.exit(0);
}

main().catch((e) => { console.error('\nTEST FAILED:', e && e.message); process.exit(1); });
