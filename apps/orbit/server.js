'use strict';

// Orbit Live — single-player gravity sandbox with an on-demand admin relay.
//
// One dependency-free Node process:
//   1. serves the single-page client from ./public
//   2. exposes a tiny HTTP session registry (heartbeat + admin login/list)
//   3. relays WebSocket traffic only while an admin is actively controlling a
//      session (the player runs the simulation locally, so no socket is needed
//      just to play)
//
// Put it behind nginx at /orbit-live/ with the WebSocket upgrade headers (see
// README.md) and run it under systemd like the other multiplayer apps.

const http = require('http');
const fs = require('fs');
const path = require('path');
const wslite = require('./ws-lite');
const Rooms = require('./rooms');

const PORT = process.env.PORT || 3400;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 2 * 1024 * 1024;

const rooms = new Rooms({ log: (...args) => console.log('[hub]', ...args) });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function safeJoin(base, requestPath) {
  let p = requestPath.split('?')[0].split('#')[0];
  try { p = decodeURIComponent(p); } catch (e) { /* keep raw */ }
  const resolved = path.join(base, path.normalize(p));
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Server error'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache, no-store, must-revalidate' : 'public, max-age=300',
    });
    res.end(data);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJson(req, cb) {
  let body = '';
  let tooBig = false;
  req.on('data', (chunk) => {
    if (tooBig) return;
    body += chunk;
    if (body.length > MAX_BODY) { tooBig = true; cb(new Error('too big')); }
  });
  req.on('end', () => {
    if (tooBig) return;
    let data = {};
    try { data = body ? JSON.parse(body) : {}; } catch (e) { return cb(new Error('bad json')); }
    cb(null, data || {});
  });
  req.on('error', (e) => cb(e));
}

function bearer(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

function api(req, res) {
  const pathname = req.url.split('?')[0];
  const route = pathname.replace(/^.*\/api\//, '/api/'); // tolerate a proxy prefix

  if (req.method === 'POST' && route === '/api/session/ping') {
    readJson(req, (err, data) => {
      if (err) { json(res, 400, { ok: false, error: 'bad request' }); return; }
      json(res, 200, rooms.ping(data.id, data.moonCount));
    });
    return true;
  }

  if (req.method === 'POST' && route === '/api/session/bye') {
    readJson(req, (err, data) => {
      if (err) { json(res, 400, { ok: false, error: 'bad request' }); return; }
      json(res, 200, rooms.bye(data.id));
    });
    return true;
  }

  if (req.method === 'POST' && route === '/api/admin/login') {
    readJson(req, (err, data) => {
      if (err) { json(res, 400, { ok: false, error: 'bad request' }); return; }
      const token = rooms.adminLogin(data.password);
      if (!token) { json(res, 401, { ok: false, error: 'Wrong password.' }); return; }
      json(res, 200, { ok: true, token });
    });
    return true;
  }

  if (req.method === 'POST' && route === '/api/admin/logout') {
    readJson(req, () => { rooms.adminLogout(bearer(req)); json(res, 200, { ok: true }); });
    return true;
  }

  if (req.method === 'GET' && route === '/api/admin/sessions') {
    const list = rooms.listSessions(bearer(req));
    if (!list) { json(res, 401, { ok: false, error: 'Admin login required.' }); return true; }
    json(res, 200, { ok: true, sessions: list, recents: rooms.recents.list(), serverTime: Date.now() });
    return true;
  }

  return false;
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];

  if (pathname === '/health' || pathname.endsWith('/health')) {
    json(res, 200, { ok: true, sessions: rooms.count(), uptime: Math.round(process.uptime()) });
    return;
  }

  if (pathname.includes('/api/')) {
    if (api(req, res)) return;
    json(res, 404, { ok: false, error: 'not found' });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method not allowed');
    return;
  }

  const indexPath = path.join(PUBLIC_DIR, 'index.html');
  const target = safeJoin(PUBLIC_DIR, pathname);
  if (!target) { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('Forbidden'); return; }

  fs.stat(target, (err, stat) => {
    if (!err && stat.isFile()) { sendFile(res, target); return; }
    // Unknown paths (including /admin/ and the reverse-proxy prefix) load the app.
    sendFile(res, indexPath);
  });
});

server.on('upgrade', (req, socket, head) => {
  const pathname = req.url.split('?')[0];
  if (pathname !== '/ws' && !pathname.endsWith('/ws')) { socket.destroy(); return; }
  wslite.handleUpgrade(req, socket, head, (conn) => rooms.attach(conn));
});

const heartbeat = setInterval(() => rooms.heartbeat(), 25000);
if (heartbeat.unref) heartbeat.unref();

// Expire stale sessions / admin tokens periodically.
const prune = setInterval(() => rooms.count(), 60 * 1000);
if (prune.unref) prune.unref();

server.listen(PORT, HOST, () => {
  console.log('Orbit Live listening on ' + HOST + ':' + PORT);
  console.log('Serving ' + PUBLIC_DIR);
});
