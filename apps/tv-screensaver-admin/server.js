'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3500);
const STATE_FILE = process.env.STATE_FILE || path.resolve(__dirname, '../../public/screensavers/christmas/state.json');
const ADMIN_HTML = path.join(__dirname, 'public', 'index.html');
const MAX_BODY = 64 * 1024;

const LIMITS = {
  scrollSpeedSensitivity: { min: 1, max: 200, integer: false },
  maxScrollSpeed: { min: 10, max: 600, integer: false },
  treeHeightChangeSensitivity: { min: 0.05, max: 1, integer: false },
  minTreeMultiplier: { min: 0.05, max: 2, integer: false },
  maxTreeMultiplier: { min: 0.1, max: 4, integer: false },
  minTreeStartingSizeFactor: { min: 0.05, max: 1, integer: false },
  maxTreeStartingSizeFactor: { min: 0.05, max: 1, integer: false },
  treeDensity: { min: 1, max: 12, integer: true },
  offscreenTreeMargin: { min: 0, max: 2, integer: false },
  pollSeconds: { min: 5, max: 3600, integer: true },
};

function sendJson(res, status, body, headOnly) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(headOnly ? undefined : data);
}

function sendHtml(res, headOnly) {
  const html = fs.readFileSync(ADMIN_HTML);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Length': html.length,
  });
  res.end(headOnly ? undefined : html);
}

function readState() {
  const raw = fs.readFileSync(STATE_FILE, 'utf8');
  const state = JSON.parse(raw);
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('State file is not an object');
  return state;
}

function writeState(state) {
  const dir = path.dirname(STATE_FILE);
  const tmp = path.join(dir, '.state-' + process.pid + '-' + Date.now() + '.tmp');
  const data = JSON.stringify(state, null, 2) + '\n';
  let mode = 0o644;
  try { mode = fs.statSync(STATE_FILE).mode & 0o777; } catch (e) {}
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, STATE_FILE);
}

function applySettings(current, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Request body must be a JSON object' };
  }
  const allowed = new Set([...Object.keys(LIMITS), 'resetLocalStorage']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { error: 'Unknown setting: ' + key };
  }
  const next = { ...current };
  for (const [key, lim] of Object.entries(LIMITS)) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (typeof value !== 'number' && typeof value !== 'string') {
      return { error: key + ' must be a number' };
    }
    if (value === '' || value === null) return { error: key + ' must be a number' };
    const n = Number(value);
    if (!Number.isFinite(n)) return { error: key + ' must be a number' };
    if (lim.integer && !Number.isInteger(n)) return { error: key + ' must be a whole number' };
    if (n < lim.min || n > lim.max) {
      return { error: key + ' must be between ' + lim.min + ' and ' + lim.max };
    }
    next[key] = n;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'resetLocalStorage')) {
    if (typeof input.resetLocalStorage !== 'boolean') {
      return { error: 'resetLocalStorage must be true or false' };
    }
    next.resetLocalStorage = input.resetLocalStorage;
  }
  if (next.minTreeMultiplier > next.maxTreeMultiplier) {
    return { error: 'Min tree multiplier cannot be greater than max tree multiplier' };
  }
  if (next.minTreeStartingSizeFactor > next.maxTreeStartingSizeFactor) {
    return { error: 'Min tree starting size factor cannot be greater than max tree starting size factor' };
  }
  return { state: next };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        done = true;
        reject(new Error('Request body too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) { resolve({}); return; }
      try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          reject(new Error('Request body must be a JSON object'));
          return;
        }
        resolve(obj);
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
    sendHtml(res, req.method === 'HEAD');
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/state') {
    sendJson(res, 200, readState(), req.method === 'HEAD');
    return;
  }
  if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/state') {
    let input;
    try {
      input = await readBody(req);
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e.message });
      return;
    }
    let current;
    try {
      current = readState();
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'Could not read state: ' + e.message });
      return;
    }
    const result = applySettings(current, input);
    if (result.error) {
      sendJson(res, 400, { ok: false, error: result.error });
      return;
    }
    writeState(result.state);
    sendJson(res, 200, result.state);
    return;
  }
  if (req.method === 'POST' && pathname === '/api/ack-reset') {
    let current;
    try {
      current = readState();
    } catch (e) {
      sendJson(res, 500, { ok: false, error: 'Could not read state: ' + e.message });
      return;
    }
    if (current.resetLocalStorage === true) {
      current.resetLocalStorage = false;
      writeState(current);
    }
    sendJson(res, 200, current);
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
    sendJson(res, 200, { ok: true }, req.method === 'HEAD');
    return;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (pathname === '/api/state' || pathname === '/api/ack-reset' || pathname === '/health') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  sendJson(res, 404, { ok: false, error: 'Not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    try {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Server error' });
      else res.end();
    } catch (e) {
      try { res.end(); } catch (e2) {}
    }
    console.error(new Date().toISOString(), err && err.stack ? err.stack : err);
  });
});

server.listen(PORT, HOST, () => {
  console.log(new Date().toISOString(), 'screensaver-admin listening on http://' + HOST + ':' + PORT + ' state=' + STATE_FILE);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
