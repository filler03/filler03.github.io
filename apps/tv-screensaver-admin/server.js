'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3500);
const STATE_FILE = process.env.STATE_FILE || path.resolve(__dirname, '../../public/screensavers/christmas/state.json');
const LIVE_DIR = process.env.LIVE_DIR || path.resolve(__dirname, '../../public/screensavers/christmas');
const PREVIEW_DIR = process.env.PREVIEW_DIR || path.resolve(__dirname, '../../public/screensavers/christmas-preview');
const LIVE_INDEX = path.join(LIVE_DIR, 'index.html');
const PREVIEW_INDEX = path.join(PREVIEW_DIR, 'index.html');
const ADMIN_HTML = path.join(__dirname, 'public', 'index.html');
const TEST_ADMIN_HTML = path.join(__dirname, 'public', 'test.html');
const DATA_DIR = process.env.DATA_DIR || process.env.STATE_DIRECTORY || '/var/lib/screensaver-admin';
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'screensaver.db');
const CONTENT_TOKEN_FILE = process.env.CONTENT_TOKEN_FILE || path.join(DATA_DIR, 'content-token');
const MAX_BODY = 256 * 1024;
const HEARTBEAT_MS = 15000;
const CONTENT_FIELDS = ['headline', 'subtext', 'mode', 'itemSeconds', 'items', 'objectDefinitions'];
// Live-admin-owned message fields: preview publishing never overwrites these.
const PUBLISH_PRESERVED_CONTENT_FIELDS = ['headline', 'subtext'];
const OBJECT_KINDS = ['tree', 'sprite'];
const ADMIN_MESSAGE_MAX = 300;
const EPHEMERAL_TYPES = ['ding', 'reload'];
const EPHEMERAL_CHANNELS = ['live', 'preview'];

const LIMITS = {
  scrollSpeedSensitivity: { min: 1, max: 200, integer: false },
  maxScrollSpeed: { min: 10, max: 600, integer: false },
  minAnimals: { min: 0, max: 20, integer: true },
  maxAnimals: { min: 1, max: 20, integer: true },
  pollSeconds: { min: 5, max: 3600, integer: true },
};

const DEFAULTS = {
  pollSeconds: 600,
  scrollSpeedSensitivity: 30,
  maxScrollSpeed: 140,
  minAnimals: 2,
  maxAnimals: 4,
};

const SETTINGS_ORDER = [
  'pollSeconds',
  'scrollSpeedSensitivity',
  'maxScrollSpeed',
  'minAnimals',
  'maxAnimals',
];

const META_ORDER = ['version', 'updateMode', 'reloadNonce'];

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    page_version TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    content_revision INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    start_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    target_devices TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT '',
    dedupe_key TEXT NOT NULL DEFAULT '',
    cancelled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS acks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT,
    at INTEGER NOT NULL,
    meta TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS idx_acks_device_time ON acks(device_id, at);
  CREATE INDEX IF NOT EXISTS idx_reminders_window ON reminders(cancelled, start_at, expires_at);
  CREATE TABLE IF NOT EXISTS message_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL DEFAULT 'live',
    source TEXT NOT NULL DEFAULT 'admin',
    previous_headline TEXT NOT NULL DEFAULT '',
    previous_subtext TEXT NOT NULL DEFAULT '',
    headline TEXT NOT NULL DEFAULT '',
    subtext TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_message_history_scope_time ON message_history(scope, id DESC);
`);

function kvGet(key, fallback) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch (e) { return fallback; }
}

function kvHas(key) {
  return !!db.prepare('SELECT 1 AS found FROM kv WHERE key = ?').get(key);
}

function kvSet(key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

function readLegacyState() {
  try {
    const obj = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    return {};
  }
}

function defaultMeta() {
  return { version: '1.3.3', updateMode: 'version', reloadNonce: '' };
}

function defaultSettings() {
  const out = {};
  for (const k of SETTINGS_ORDER) out[k] = DEFAULTS[k];
  return out;
}

function defaultObjectDefinitions() {
  return [{
    id: 'tree',
    kind: 'tree',
    enabled: true,
    spawnsPerMinute: 25,
    maxActive: 44,
    densityLimit: null,
  }];
}

function normalizeScope(scope) {
  return scope === 'preview' ? 'preview' : 'live';
}

function scopeKey(scope, key) {
  return normalizeScope(scope) === 'preview' ? 'preview:' + key : key;
}

function requestScope(url) {
  return normalizeScope(String(url.searchParams.get('mode') || '').trim().toLowerCase());
}

function initializeStore() {
  const legacy = readLegacyState();
  const haveMeta = kvHas('meta');
  const haveSettings = kvHas('settings');
  const haveContent = kvHas('content');
  const haveReset = kvHas('reset');

  if (!haveMeta) {
    const meta = defaultMeta();
    for (const k of META_ORDER) if (legacy[k] != null) meta[k] = legacy[k];
    kvSet('meta', meta);
  }

  if (!haveSettings) {
    const settings = defaultSettings();
    for (const k of SETTINGS_ORDER) {
      const n = Number(legacy[k]);
      if (Number.isFinite(n)) settings[k] = n;
    }
    kvSet('settings', settings);
  }

  if (!haveContent) {
    const content = {};
    for (const k of Object.keys(legacy)) {
      if (META_ORDER.includes(k) || k === 'resetLocalStorage' || Object.prototype.hasOwnProperty.call(LIMITS, k)) continue;
      content[k] = legacy[k];
    }
    if (!('headline' in content)) content.headline = '';
    if (!('subtext' in content)) content.subtext = '';
    if (!('items' in content)) content.items = [];
    content.revision = Number.isInteger(content.revision) && content.revision > 0 ? content.revision : 1;
    content.updatedAt = Number.isFinite(content.updatedAt) ? content.updatedAt : Date.now();
    kvSet('content', content);
  }

  if (!haveReset) kvSet('reset', legacy.resetLocalStorage === true);
  if (!kvHas('settingsRevision')) kvSet('settingsRevision', 1);

  if (!fs.existsSync(STATE_FILE)) writeCompatibilityState();
}

function initializePreviewStore() {
  if (!kvHas('preview:settings')) kvSet('preview:settings', getSettings());
  if (!kvHas('preview:content')) {
    const preview = Object.assign({}, getContent());
    preview.revision = 1;
    preview.updatedAt = Date.now();
    kvSet('preview:content', preview);
  }
  if (!kvHas('preview:reset')) kvSet('preview:reset', false);
  if (!kvHas('preview:settingsRevision')) kvSet('preview:settingsRevision', 1);
}

function getMeta() {
  const stored = kvGet('meta', null) || {};
  const out = defaultMeta();
  for (const k of META_ORDER) if (stored[k] != null) out[k] = stored[k];
  return out;
}

function getSettings(scope) {
  scope = normalizeScope(scope);
  const stored = kvGet(scopeKey(scope, 'settings'), null) || {};
  const out = defaultSettings();
  for (const k of SETTINGS_ORDER) {
    if (typeof stored[k] === 'number' && Number.isFinite(stored[k])) out[k] = stored[k];
  }
  return out;
}

function getReset(scope) {
  return kvGet(scopeKey(scope, 'reset'), false) === true;
}

function getSettingsRevision(scope) {
  const rev = Number(kvGet(scopeKey(scope, 'settingsRevision'), 1));
  return Number.isInteger(rev) && rev > 0 ? rev : 1;
}

function getSettingsUpdatedAt(scope) {
  const value = Number(kvGet(scopeKey(scope, 'settingsUpdatedAt'), 0));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function bumpSettingsRevision(scope) {
  scope = normalizeScope(scope);
  const rev = getSettingsRevision(scope) + 1;
  kvSet(scopeKey(scope, 'settingsRevision'), rev);
  return rev;
}

function settingsSnapshot(scope) {
  scope = normalizeScope(scope);
  const meta = getMeta();
  const settings = getSettings(scope);
  const out = {};
  for (const k of META_ORDER) out[k] = meta[k];
  for (const k of SETTINGS_ORDER) out[k] = settings[k];
  out.resetLocalStorage = getReset(scope);
  out.settingsRevision = getSettingsRevision(scope);
  out.serverTime = Date.now();
  return out;
}

function getContent(scope) {
  scope = normalizeScope(scope);
  const stored = kvGet(scopeKey(scope, 'content'), null);
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored;
  return { headline: '', subtext: '', items: [], revision: 1, updatedAt: Date.now() };
}

function buildState(scope) {
  scope = normalizeScope(scope);
  const meta = getMeta();
  const settings = getSettings(scope);
  const content = getContent(scope);
  const state = {};
  for (const k of META_ORDER) state[k] = meta[k];
  for (const k of SETTINGS_ORDER) state[k] = settings[k];
  state.resetLocalStorage = getReset(scope);
  for (const k of Object.keys(content)) {
    if (k === 'revision' || k === 'updatedAt') continue;
    state[k] = content[k];
  }
  return state;
}

function writeCompatibilityState() {
  const dir = path.dirname(STATE_FILE);
  const tmp = path.join(dir, '.state-' + process.pid + '-' + Date.now() + '.tmp');
  const data = JSON.stringify(buildState(), null, 2) + '\n';
  let mode = 0o644;
  try { mode = fs.statSync(STATE_FILE).mode & 0o777; } catch (e) {}
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, STATE_FILE);
}

function sendJson(res, status, body, extraHeaders) {
  const data = JSON.stringify(body);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Length': Buffer.byteLength(data),
  }, extraHeaders || {}));
  res.end(data);
}

function sendHtml(res, file) {
  const html = fs.readFileSync(file || ADMIN_HTML);
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Length': html.length,
  });
  res.end(html);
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

function ensureContentToken() {
  if (process.env.CONTENT_TOKEN && process.env.CONTENT_TOKEN.trim()) return process.env.CONTENT_TOKEN.trim();
  try {
    const existing = fs.readFileSync(CONTENT_TOKEN_FILE, 'utf8').trim();
    if (existing) return existing;
  } catch (e) {}
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(CONTENT_TOKEN_FILE, token + '\n', { mode: 0o600 });
  try { fs.chmodSync(CONTENT_TOKEN_FILE, 0o600); } catch (e) {}
  return token;
}

const CONTENT_TOKEN = ensureContentToken();

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function hasContentToken(req) {
  const header = String(req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return !!match && safeEqual(match[1].trim(), CONTENT_TOKEN);
}

function validateSettingsInput(input, scope) {
  scope = normalizeScope(scope);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Request body must be a JSON object' };
  }
  const allowed = new Set([...Object.keys(LIMITS), 'resetLocalStorage']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { error: 'Unknown setting: ' + key };
  }
  const settings = getSettings(scope);
  let reset = getReset(scope);
  let resetProvided = false;
  for (const [key, lim] of Object.entries(LIMITS)) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (typeof value !== 'number' && typeof value !== 'string') return { error: key + ' must be a number' };
    if (value === '' || value === null) return { error: key + ' must be a number' };
    const n = Number(value);
    if (!Number.isFinite(n)) return { error: key + ' must be a number' };
    if (lim.integer && !Number.isInteger(n)) return { error: key + ' must be a whole number' };
    if (n < lim.min || n > lim.max) return { error: key + ' must be between ' + lim.min + ' and ' + lim.max };
    settings[key] = n;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'resetLocalStorage')) {
    if (typeof input.resetLocalStorage !== 'boolean') return { error: 'resetLocalStorage must be true or false' };
    reset = input.resetLocalStorage;
    resetProvided = true;
  }
  if (settings.minAnimals > settings.maxAnimals) {
    return { error: 'Min animals cannot be greater than max animals' };
  }
  return { settings, reset, resetProvided };
}

function updateSettings(input, scope) {
  scope = normalizeScope(scope);
  const result = validateSettingsInput(input, scope);
  if (result.error) return result;
  kvSet(scopeKey(scope, 'settings'), result.settings);
  kvSet(scopeKey(scope, 'settingsUpdatedAt'), Date.now());
  if (result.resetProvided) kvSet(scopeKey(scope, 'reset'), result.reset);
  bumpSettingsRevision(scope);
  if (scope === 'live') writeCompatibilityState();
  const sseDeliveries = broadcastSettings(scope);
  return { settings: result.settings, reset: result.reset, sseDeliveries };
}

function validateObjectDefinitions(list) {
  if (!Array.isArray(list) || list.length > 30) return { error: 'objectDefinitions must be an array of up to 30 definitions' };
  const seen = new Set();
  let treeCount = 0;
  const defs = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'objectDefinitions[' + i + '] must be an object' };
    const id = raw.id == null ? '' : String(raw.id).trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { error: 'objectDefinitions[' + i + '].id must be 1-40 letters, numbers, _ or -' };
    if (seen.has(id)) return { error: 'Duplicate object definition id: ' + id };
    seen.add(id);
    const kind = raw.kind == null ? '' : String(raw.kind).trim().toLowerCase();
    if (!OBJECT_KINDS.includes(kind)) return { error: 'objectDefinitions[' + i + '].kind must be "tree" or "sprite"' };
    if (kind === 'tree' && ++treeCount > 1) return { error: 'Only one tree definition is supported' };
    let enabled = true;
    if (raw.enabled != null) {
      if (typeof raw.enabled !== 'boolean') return { error: 'objectDefinitions[' + i + '].enabled must be true or false' };
      enabled = raw.enabled;
    }
    const spawnRaw = raw.spawnsPerMinute == null ? (kind === 'tree' ? 25 : 2) : Number(raw.spawnsPerMinute);
    if (!Number.isFinite(spawnRaw) || spawnRaw < 0 || spawnRaw > 240) return { error: 'objectDefinitions[' + i + '].spawnsPerMinute must be between 0 and 240' };
    const maxRaw = raw.maxActive == null ? (kind === 'tree' ? 44 : 8) : Number(raw.maxActive);
    if (!Number.isInteger(maxRaw) || maxRaw < 1 || maxRaw > 200) return { error: 'objectDefinitions[' + i + '].maxActive must be a whole number between 1 and 200' };
    let densityLimit = null;
    if (raw.densityLimit != null && raw.densityLimit !== '') {
      const d = Number(raw.densityLimit);
      if (!Number.isInteger(d) || d < 0 || d > 50) return { error: 'objectDefinitions[' + i + '].densityLimit must be a whole number between 0 and 50' };
      if (kind === 'tree' && d === 0) return { error: 'objectDefinitions[' + i + '].densityLimit must be between 1 and 50 for trees' };
      densityLimit = d;
    } else if (kind === 'sprite') {
      densityLimit = 2;
    }
    const def = { id, kind, enabled, spawnsPerMinute: spawnRaw, maxActive: maxRaw, densityLimit };
    if (kind === 'sprite') {
      const assetUrl = raw.assetUrl == null ? '' : String(raw.assetUrl).trim();
      if (!assetUrl || assetUrl.length > 500 || !/^(\/|https?:\/\/)/.test(assetUrl) || /\s/.test(assetUrl)) {
        return { error: 'objectDefinitions[' + i + '].assetUrl must be a relative path or http(s) URL (no spaces)' };
      }
      const scaleMin = raw.scaleMin == null ? 0.08 : Number(raw.scaleMin);
      const scaleMax = raw.scaleMax == null ? 0.14 : Number(raw.scaleMax);
      if (!Number.isFinite(scaleMin) || !Number.isFinite(scaleMax) || scaleMin < 0.01 || scaleMax > 2 || scaleMin > scaleMax) {
        return { error: 'objectDefinitions[' + i + '] scaleMin/scaleMax must be 0.01-2 with min <= max' };
      }
      const groundYMin = raw.groundYMin == null ? 0.82 : Number(raw.groundYMin);
      const groundYMax = raw.groundYMax == null ? 0.9 : Number(raw.groundYMax);
      if (!Number.isFinite(groundYMin) || !Number.isFinite(groundYMax) || groundYMin < 0.4 || groundYMax > 0.98 || groundYMin > groundYMax) {
        return { error: 'objectDefinitions[' + i + '] groundYMin/groundYMax must be 0.4-0.98 with min <= max' };
      }
      const lifetimeSeconds = raw.lifetimeSeconds == null ? 0 : Number(raw.lifetimeSeconds);
      if (!Number.isFinite(lifetimeSeconds) || lifetimeSeconds < 0 || lifetimeSeconds > 86400) {
        return { error: 'objectDefinitions[' + i + '].lifetimeSeconds must be between 0 and 86400' };
      }
      const fadeInSeconds = raw.fadeInSeconds == null ? 0.6 : Number(raw.fadeInSeconds);
      if (!Number.isFinite(fadeInSeconds) || fadeInSeconds < 0 || fadeInSeconds > 10) {
        return { error: 'objectDefinitions[' + i + '].fadeInSeconds must be between 0 and 10' };
      }
      const opacity = raw.opacity == null ? 1 : Number(raw.opacity);
      if (!Number.isFinite(opacity) || opacity < 0.05 || opacity > 1) {
        return { error: 'objectDefinitions[' + i + '].opacity must be between 0.05 and 1' };
      }
      Object.assign(def, { assetUrl, scaleMin, scaleMax, groundYMin, groundYMax, lifetimeSeconds, fadeInSeconds, opacity });
    }
    defs.push(def);
  }
  return { definitions: defs };
}

function validateContentInput(input, scope) {
  scope = normalizeScope(scope);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Request body must be a JSON object' };
  }
  for (const key of Object.keys(input)) {
    if (!CONTENT_FIELDS.includes(key)) return { error: 'Unknown content field: ' + key };
  }
  const content = getContent(scope);
  if ('headline' in input) {
    if (typeof input.headline !== 'string' || input.headline.length > 4000) return { error: 'headline must be a string up to 4000 characters' };
    content.headline = input.headline;
  }
  if ('subtext' in input) {
    if (typeof input.subtext !== 'string' || input.subtext.length > 4000) return { error: 'subtext must be a string up to 4000 characters' };
    content.subtext = input.subtext;
  }
  if ('mode' in input) {
    if (typeof input.mode !== 'string' || input.mode.length > 80) return { error: 'mode must be a string up to 80 characters' };
    content.mode = input.mode;
  }
  if ('itemSeconds' in input) {
    if (input.itemSeconds != null) {
      const n = Number(input.itemSeconds);
      if (!Number.isFinite(n) || n < 3 || n > 3600) return { error: 'itemSeconds must be between 3 and 3600 or null' };
      content.itemSeconds = n;
    } else {
      delete content.itemSeconds;
    }
  }
  if ('items' in input) {
    if (!Array.isArray(input.items) || input.items.length > 50) return { error: 'items must be an array of up to 50 entries' };
    content.items = input.items;
  }
  if ('objectDefinitions' in input) {
    const result = validateObjectDefinitions(input.objectDefinitions);
    if (result.error) return { error: result.error };
    content.objectDefinitions = result.definitions;
  }
  return { content };
}

function bumpContentRevision(scope) {
  scope = normalizeScope(scope);
  const content = getContent(scope);
  content.revision = (Number.isInteger(content.revision) && content.revision > 0 ? content.revision : 1) + 1;
  content.updatedAt = Date.now();
  kvSet(scopeKey(scope, 'content'), content);
  return content;
}

function parseTargetDevices(raw) {
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function activeReminders(now) {
  const rows = db.prepare(
    'SELECT id, title, body, start_at, expires_at, priority, target_devices, source FROM reminders WHERE cancelled = 0 AND start_at <= ? AND expires_at > ? ORDER BY priority DESC, start_at ASC, id ASC'
  ).all(now, now);
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    body: row.body,
    startAt: row.start_at,
    expiresAt: row.expires_at,
    priority: row.priority,
    targetDevices: parseTargetDevices(row.target_devices),
    source: row.source || '',
  }));
}

function buildContentSnapshot(scope) {
  scope = normalizeScope(scope);
  const content = getContent(scope);
  const now = Date.now();
  const snapshot = {};
  for (const key of Object.keys(content)) {
    if (key === 'revision' || key === 'updatedAt') continue;
    snapshot[key] = content[key];
  }
  if (!Array.isArray(snapshot.objectDefinitions)) snapshot.objectDefinitions = defaultObjectDefinitions();
  snapshot.revision = Number.isInteger(content.revision) ? content.revision : 1;
  snapshot.updatedAt = Number.isFinite(content.updatedAt) ? content.updatedAt : 0;
  snapshot.serverTime = now;
  snapshot.reminders = scope === 'preview' ? [] : activeReminders(now);
  return snapshot;
}

function messageFields(content) {
  return {
    headline: content && typeof content.headline === 'string' ? content.headline : '',
    subtext: content && typeof content.subtext === 'string' ? content.subtext : '',
  };
}

function recordMessageHistory(scope, previous, next, source) {
  const before = messageFields(previous);
  const after = messageFields(next);
  if (before.headline === after.headline && before.subtext === after.subtext) return false;
  const scopeName = normalizeScope(scope);
  const sourceName = String(source || 'content-api').slice(0, 32) || 'content-api';
  db.prepare('INSERT INTO message_history (scope, source, previous_headline, previous_subtext, headline, subtext, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(scopeName, sourceName, before.headline, before.subtext, after.headline, after.subtext, Date.now());
  return true;
}

function listMessageHistory(scope, limit) {
  const scopeName = normalizeScope(scope);
  const rawLimit = String(limit == null ? '' : limit).trim().toLowerCase();
  const numericLimit = rawLimit && rawLimit !== 'all' ? Number(rawLimit) : NaN;
  const rows = Number.isFinite(numericLimit) && numericLimit > 0
    ? db.prepare('SELECT id, scope, source, previous_headline, previous_subtext, headline, subtext, created_at FROM message_history WHERE scope = ? ORDER BY id DESC LIMIT ?')
      .all(scopeName, Math.floor(numericLimit))
    : db.prepare('SELECT id, scope, source, previous_headline, previous_subtext, headline, subtext, created_at FROM message_history WHERE scope = ? ORDER BY id DESC')
      .all(scopeName);
  const totalRow = db.prepare('SELECT COUNT(*) AS n FROM message_history WHERE scope = ?').get(scopeName);
  return {
    scope: scopeName,
    total: totalRow ? Number(totalRow.n) : 0,
    entries: rows.map((row) => ({
      id: row.id,
      scope: row.scope,
      source: row.source,
      headline: row.headline,
      subtext: row.subtext,
      previousHeadline: row.previous_headline,
      previousSubtext: row.previous_subtext,
      createdAt: row.created_at,
    })),
  };
}

function updateContent(input, scope, source) {
  scope = normalizeScope(scope);
  const previous = getContent(scope);
  const result = validateContentInput(input, scope);
  if (result.error) return result;
  const content = result.content;
  content.revision = (Number.isInteger(content.revision) && content.revision > 0 ? content.revision : 1) + 1;
  content.updatedAt = Date.now();
  kvSet(scopeKey(scope, 'content'), content);
  recordMessageHistory(scope, previous, content, source || 'content-api');
  if (scope === 'live') writeCompatibilityState();
  const sseDeliveries = broadcastContent(scope);
  return { content, sseDeliveries };
}

function emitEphemeralEvent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Request body must be a JSON object' };
  }
  for (const key of Object.keys(input)) {
    if (key !== 'type' && key !== 'channel') return { error: 'Unknown ephemeral field: ' + key };
  }
  if (typeof input.type !== 'string' || !input.type.trim()) return { error: 'type is required' };
  const type = input.type.trim().toLowerCase();
  if (!EPHEMERAL_TYPES.includes(type)) return { error: 'type must be one of: ' + EPHEMERAL_TYPES.join(', ') };
  const channel = input.channel == null ? 'live' : String(input.channel).trim().toLowerCase();
  if (!EPHEMERAL_CHANNELS.includes(channel)) return { error: 'channel must be one of: ' + EPHEMERAL_CHANNELS.join(', ') };
  const event = { id: crypto.randomUUID(), type, channel, sentAt: Date.now() };
  const sseDeliveries = broadcastEvent('ephemeral', event, event.id, channel);
  return { event, sseDeliveries };
}

function updateAdminMessage(input, scope) {
  scope = normalizeScope(scope);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Request body must be a JSON object' };
  }
  const allowed = ['headline', 'subtext'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) return { error: 'Unknown message field: ' + key };
  }
  if (!allowed.some(key => Object.prototype.hasOwnProperty.call(input, key))) {
    return { error: 'Provide headline and/or subtext' };
  }
  const patch = {};
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    if (typeof input[key] !== 'string') return { error: key + ' must be a string' };
    const text = input[key].replace(/\r\n?/g, '\n').trim();
    if (text.length > ADMIN_MESSAGE_MAX) return { error: key + ' must be up to ' + ADMIN_MESSAGE_MAX + ' characters' };
    patch[key] = text;
  }
  const result = updateContent(patch, scope, 'admin');
  if (result.error) return result;
  return { content: buildContentSnapshot(scope), sseDeliveries: result.sseDeliveries };
}

function publishPreviewSettings() {
  const draftSettings = getSettings('preview');
  kvSet('settings', draftSettings);
  kvSet('settingsUpdatedAt', Date.now());
  bumpSettingsRevision('live');
  writeCompatibilityState();
  const sseDeliveries = broadcastSettings('live');
  return {
    settings: settingsSnapshot('live'),
    sseDeliveries,
  };
}

function publishPreviewContent() {
  const draftContent = getContent('preview');
  const liveContent = getContent('live');
  const nextContent = {};
  for (const key of CONTENT_FIELDS) {
    if (PUBLISH_PRESERVED_CONTENT_FIELDS.includes(key)) {
      nextContent[key] = typeof liveContent[key] === 'string' ? liveContent[key] : '';
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(draftContent, key)) nextContent[key] = draftContent[key];
  }
  if (!('headline' in nextContent)) nextContent.headline = '';
  if (!('subtext' in nextContent)) nextContent.subtext = '';
  if (!('items' in nextContent)) nextContent.items = [];
  nextContent.revision = (Number.isInteger(liveContent.revision) && liveContent.revision > 0 ? liveContent.revision : 1) + 1;
  nextContent.updatedAt = Date.now();
  kvSet('content', nextContent);
  writeCompatibilityState();
  const sseDeliveries = broadcastContent('live');
  return {
    content: buildContentSnapshot('live'),
    sseDeliveries,
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function fileInfo(file) {
  try {
    const buf = fs.readFileSync(file);
    const stat = fs.statSync(file);
    return {
      exists: true,
      hash: crypto.createHash('sha256').update(buf).digest('hex'),
      bytes: buf.length,
      modifiedAt: stat.mtimeMs,
    };
  } catch (e) {
    return { exists: false, hash: null, bytes: null, modifiedAt: 0 };
  }
}

function contentComparable(scope) {
  const snapshot = buildContentSnapshot(scope);
  delete snapshot.revision;
  delete snapshot.updatedAt;
  delete snapshot.serverTime;
  delete snapshot.reminders;
  for (const key of PUBLISH_PRESERVED_CONTENT_FIELDS) delete snapshot[key];
  return snapshot;
}

function publishStatusSnapshot() {
  const previewSettings = getSettings('preview');
  const liveSettings = getSettings('live');
  const previewContent = getContent('preview');
  const liveContent = getContent('live');
  const previewHtml = fileInfo(PREVIEW_INDEX);
  const liveHtml = fileInfo(LIVE_INDEX);
  const previewMediaDir = path.join(PREVIEW_DIR, 'media');
  const previewMediaNames = (() => {
    try {
      return fs.readdirSync(previewMediaDir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort();
    } catch (e) { return []; }
  })();
  const mediaFiles = [];
  let mediaTestNewer = false;
  let mediaLiveNewer = false;
  for (const name of previewMediaNames) {
    const p = fileInfo(path.join(previewMediaDir, name));
    const l = fileInfo(path.join(LIVE_DIR, 'media', name));
    if (p.hash === l.hash) continue;
    mediaFiles.push(name);
    if (p.exists && !l.exists) mediaTestNewer = true;
    else if (!p.exists && l.exists) mediaLiveNewer = true;
    else if (p.modifiedAt >= l.modifiedAt) mediaTestNewer = true;
    else mediaLiveNewer = true;
  }
  const changed = {
    settings: stableStringify(previewSettings) !== stableStringify(liveSettings),
    content: stableStringify(contentComparable('preview')) !== stableStringify(contentComparable('live')),
    html: previewHtml.hash !== liveHtml.hash,
    media: mediaFiles.length > 0,
  };
  changed.mediaFiles = mediaFiles;
  const directions = {
    settings: null,
    content: null,
    html: null,
    media: null,
  };
  if (changed.settings) {
    const pTime = getSettingsUpdatedAt('preview');
    const lTime = getSettingsUpdatedAt('live');
    directions.settings = pTime >= lTime ? 'test' : 'live';
  }
  if (changed.content) {
    const pTime = Number(previewContent.updatedAt) || 0;
    const lTime = Number(liveContent.updatedAt) || 0;
    directions.content = pTime >= lTime ? 'test' : 'live';
  }
  if (changed.html) {
    directions.html = previewHtml.modifiedAt >= liveHtml.modifiedAt ? 'test' : 'live';
  }
  if (changed.media) {
    directions.media = mediaTestNewer && mediaLiveNewer ? 'mixed' : (mediaTestNewer ? 'test' : 'live');
  }
  const hasDifferences = changed.settings || changed.content || changed.html || changed.media;
  const dirValues = Object.values(directions).filter(Boolean);
  const hasTestChanges = dirValues.some(d => d === 'test' || d === 'mixed');
  const hasLiveChanges = dirValues.some(d => d === 'live' || d === 'mixed');
  const status = !hasDifferences
    ? 'in-sync'
    : (hasTestChanges && hasLiveChanges ? 'diverged' : (hasTestChanges ? 'test-ahead' : 'live-ahead'));
  return {
    checkedAt: Date.now(),
    status,
    hasDifferences,
    hasUnpublishedChanges: hasTestChanges,
    changed,
    directions,
    preview: {
      settingsRevision: getSettingsRevision('preview'),
      settingsUpdatedAt: getSettingsUpdatedAt('preview'),
      contentRevision: Number.isInteger(previewContent.revision) ? previewContent.revision : 1,
      contentUpdatedAt: Number.isFinite(previewContent.updatedAt) ? previewContent.updatedAt : 0,
      htmlHash: previewHtml.hash,
      htmlBytes: previewHtml.bytes,
      htmlModifiedAt: previewHtml.modifiedAt,
      htmlExists: previewHtml.exists,
    },
    live: {
      settingsRevision: getSettingsRevision('live'),
      settingsUpdatedAt: getSettingsUpdatedAt('live'),
      contentRevision: Number.isInteger(liveContent.revision) ? liveContent.revision : 1,
      contentUpdatedAt: Number.isFinite(liveContent.updatedAt) ? liveContent.updatedAt : 0,
      htmlHash: liveHtml.hash,
      htmlBytes: liveHtml.bytes,
      htmlModifiedAt: liveHtml.modifiedAt,
      htmlExists: liveHtml.exists,
    },
  };
}

function publishTestPage() {
  const html = promotePreviewHtml();
  if (html.error) return html;
  const content = publishPreviewContent();
  if (content.error) return content;
  return {
    ok: true,
    publishedAt: Date.now(),
    html,
    content: content.content,
    sseDeliveries: content.sseDeliveries,
  };
}

function promotePreviewHtml() {
  let html;
  let previewMode = 0o644;
  try {
    html = fs.readFileSync(PREVIEW_INDEX, 'utf8');
    previewMode = fs.statSync(PREVIEW_INDEX).mode & 0o777;
  } catch (e) {
    return { error: 'Preview index.html not found' };
  }
  if (!html.trim()) return { error: 'Preview index.html is empty' };
  const copiedMedia = [];
  const previewMedia = path.join(PREVIEW_DIR, 'media');
  if (fs.existsSync(previewMedia) && fs.statSync(previewMedia).isDirectory()) {
    const liveMedia = path.join(LIVE_DIR, 'media');
    fs.mkdirSync(liveMedia, { recursive: true });
    for (const entry of fs.readdirSync(previewMedia, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      fs.copyFileSync(path.join(previewMedia, entry.name), path.join(liveMedia, entry.name));
      copiedMedia.push(entry.name);
    }
  }
  let liveMode = previewMode;
  try { liveMode = fs.statSync(LIVE_INDEX).mode & 0o777; } catch (e) {}
  const tmp = path.join(LIVE_DIR, '.index-' + process.pid + '-' + Date.now() + '.tmp');
  fs.writeFileSync(tmp, html, { mode: liveMode });
  fs.renameSync(tmp, LIVE_INDEX);
  return {
    ok: true,
    promotedAt: Date.now(),
    bytes: Buffer.byteLength(html),
    mediaCopied: copiedMedia,
  };
}

function reminderRowToJson(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    startAt: row.start_at,
    expiresAt: row.expires_at,
    priority: row.priority,
    targetDevices: parseTargetDevices(row.target_devices),
    source: row.source || '',
    dedupeKey: row.dedupe_key || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseTimeValue(value, label) {
  if (value == null) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(label + ' must be a valid timestamp');
    return Math.round(value);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) throw new Error(label + ' must be a valid ISO date or timestamp');
    return parsed;
  }
  throw new Error(label + ' must be a valid timestamp');
}

function upsertReminder(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Request body must be a JSON object' };
  const now = Date.now();
  try {
    let id = input.id != null && String(input.id).trim() ? String(input.id).trim() : '';
    if (id && !/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) return { error: 'id must be 1-80 characters of letters, numbers, . _ : -' };
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > 200) return { error: 'title is required and must be up to 200 characters' };
    const body = input.body == null ? '' : String(input.body);
    if (body.length > 2000) return { error: 'body must be up to 2000 characters' };
    let startAt = parseTimeValue(input.startAt, 'startAt');
    if (startAt == null) startAt = now;
    let expiresAt = parseTimeValue(input.expiresAt, 'expiresAt');
    if (expiresAt == null) {
      const rawTtl = input.ttlMs == null ? 60000 : Number(input.ttlMs);
      if (!Number.isFinite(rawTtl) || rawTtl <= 0) return { error: 'ttlMs must be a positive number' };
      expiresAt = startAt + Math.min(Math.round(rawTtl), 30 * 24 * 60 * 60 * 1000);
    }
    if (expiresAt <= startAt) return { error: 'expiresAt must be after startAt' };
    let priority = 0;
    if (input.priority != null) {
      priority = Number(input.priority);
      if (!Number.isFinite(priority)) return { error: 'priority must be a number' };
    }
    let targetDevices = [];
    if (input.targetDevices != null) {
      if (!Array.isArray(input.targetDevices) || input.targetDevices.length > 50) return { error: 'targetDevices must be an array of up to 50 device IDs' };
      for (const d of input.targetDevices) {
        if (typeof d !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(d)) return { error: 'targetDevices entries must be valid device IDs' };
      }
      targetDevices = input.targetDevices.slice();
    }
    const source = input.source == null ? '' : String(input.source);
    if (source.length > 64) return { error: 'source must be up to 64 characters' };
    const dedupeKey = input.dedupeKey == null ? '' : String(input.dedupeKey);
    if (dedupeKey.length > 128) return { error: 'dedupeKey must be up to 128 characters' };
    if (!id && dedupeKey) {
      const existing = db.prepare('SELECT id FROM reminders WHERE cancelled = 0 AND source = ? AND dedupe_key = ? AND expires_at > ? ORDER BY updated_at DESC LIMIT 1').get(source, dedupeKey, now);
      if (existing) id = existing.id;
    }
    if (!id) id = crypto.randomUUID();
    const existingRow = db.prepare('SELECT created_at FROM reminders WHERE id = ?').get(id);
    const createdAt = existingRow ? existingRow.created_at : now;
    db.prepare(`
      INSERT INTO reminders (id, title, body, start_at, expires_at, priority, target_devices, source, dedupe_key, cancelled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        body = excluded.body,
        start_at = excluded.start_at,
        expires_at = excluded.expires_at,
        priority = excluded.priority,
        target_devices = excluded.target_devices,
        source = excluded.source,
        dedupe_key = excluded.dedupe_key,
        cancelled = 0,
        updated_at = excluded.updated_at
    `).run(id, title, body, startAt, expiresAt, priority, JSON.stringify(targetDevices), source, dedupeKey, createdAt, now);
    const row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(id);
    bumpContentRevision();
    broadcastContent();
    scheduleReminderTimer();
    return { reminder: reminderRowToJson(row), revision: getContent().revision };
  } catch (e) {
    return { error: e.message || 'Invalid reminder' };
  }
}

function listReminders() {
  const now = Date.now();
  const rows = db.prepare('SELECT * FROM reminders WHERE cancelled = 0 AND expires_at > ? ORDER BY priority DESC, start_at ASC, id ASC').all(now);
  return { now, reminders: rows.map(reminderRowToJson) };
}

function cancelReminder(id) {
  const now = Date.now();
  const result = db.prepare('UPDATE reminders SET cancelled = 1, updated_at = ? WHERE id = ? AND cancelled = 0').run(now, id);
  if (!result.changes) return { error: 'Reminder not found' };
  bumpContentRevision();
  broadcastContent();
  scheduleReminderTimer();
  return { ok: true, id };
}

function recordAck(deviceId, kind, refId, meta) {
  const at = Date.now();
  db.prepare('INSERT INTO acks (device_id, kind, ref_id, at, meta) VALUES (?, ?, ?, ?, ?)')
    .run(deviceId, kind, refId || null, at, JSON.stringify(meta || {}));
  db.prepare(`
    INSERT INTO devices (device_id, user_agent, last_seen_at, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
  `).run(deviceId, '', at, at);
  return at;
}

function clearResetFlag(scope) {
  scope = normalizeScope(scope);
  if (!getReset(scope)) return false;
  kvSet(scopeKey(scope, 'reset'), false);
  bumpSettingsRevision(scope);
  if (scope === 'live') writeCompatibilityState();
  broadcastSettings(scope);
  return true;
}

function recordHeartbeat(input, req, scope) {
  scope = normalizeScope(scope);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Request body must be a JSON object' };
  const deviceId = typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) return { error: 'deviceId must be 8-80 letters, numbers, underscores, or hyphens' };
  const now = Date.now();
  const name = typeof input.name === 'string' ? input.name.slice(0, 100) : '';
  const pageVersion = typeof input.pageVersion === 'string' ? input.pageVersion.slice(0, 64) : '';
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const contentRevision = Number.isInteger(Number(input.contentRevision)) ? Number(input.contentRevision) : 0;
  if (scope === 'live') {
    db.prepare(`
      INSERT INTO devices (device_id, name, page_version, user_agent, content_revision, last_seen_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE devices.name END,
        page_version = excluded.page_version,
        user_agent = excluded.user_agent,
        content_revision = excluded.content_revision,
        last_seen_at = excluded.last_seen_at
    `).run(deviceId, name, pageVersion, ua, contentRevision, now, now);
  }
  for (const meta of sseClients.values()) {
    if (meta.deviceId !== deviceId || normalizeScope(meta.channel) !== scope) continue;
    if (name) meta.name = name;
    if (pageVersion) meta.pageVersion = pageVersion;
    if (ua) meta.userAgent = ua;
  }
  return { ok: true, serverTime: now, content: buildContentSnapshot(scope), settings: settingsSnapshot(scope) };
}

const sseClients = new Map();

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
}

function isLoopbackRequest(req) {
  if (String(req.headers['x-forwarded-for'] || '').trim()) return false;
  if (String(req.headers['x-forwarded-proto'] || '').trim()) return false;
  if (String(req.headers['x-forwarded-prefix'] || '').trim()) return false;
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1';
}

function publicClientInfo(meta) {
  return {
    connectionId: meta.connectionId,
    channel: normalizeScope(meta.channel),
    deviceId: meta.deviceId || '',
    name: meta.name || '',
    pageVersion: meta.pageVersion || '',
    ip: meta.ip || '',
    userAgent: meta.userAgent || '',
    connectedAt: meta.connectedAt,
    connectedSeconds: Math.max(0, Math.round((Date.now() - meta.connectedAt) / 1000)),
  };
}

function connectedClientsSnapshot() {
  const clients = [];
  for (const [res, meta] of Array.from(sseClients.entries())) {
    if (res.destroyed || res.writableEnded) {
      sseClients.delete(res);
      continue;
    }
    clients.push(publicClientInfo(meta));
  }
  clients.sort((a, b) =>
    (Number(a.connectedAt) || 0) - (Number(b.connectedAt) || 0) ||
    String(a.connectionId || '').localeCompare(String(b.connectionId || ''))
  );
  const channelStats = {
    live: { ids: new Set(), connections: 0, unidentifiedConnections: 0 },
    preview: { ids: new Set(), connections: 0, unidentifiedConnections: 0 },
  };
  const allIds = new Set();
  let unidentifiedConnections = 0;
  for (const client of clients) {
    const stats = channelStats[normalizeScope(client.channel)];
    stats.connections++;
    if (client.deviceId) {
      stats.ids.add(client.deviceId);
      allIds.add(client.deviceId);
    } else {
      stats.unidentifiedConnections++;
      unidentifiedConnections++;
    }
  }
  const channels = {};
  for (const name of ['live', 'preview']) {
    channels[name] = {
      devices: channelStats[name].ids.size,
      connections: channelStats[name].connections,
      unidentifiedConnections: channelStats[name].unidentifiedConnections,
      deviceIds: Array.from(channelStats[name].ids).sort(),
    };
  }
  return {
    now: Date.now(),
    devices: allIds.size,
    connections: clients.length,
    unidentifiedConnections,
    deviceIds: Array.from(allIds).sort(),
    channels,
    clients,
  };
}

function sendSseEvent(res, eventName, data, id) {
  try {
    res.write((id != null ? 'id: ' + id + '\n' : '') + 'event: ' + eventName + '\ndata: ' + JSON.stringify(data) + '\n\n');
    return true;
  } catch (e) {
    sseClients.delete(res);
    try { res.end(); } catch (e2) {}
    return false;
  }
}

function broadcastEvent(eventName, data, id, channel) {
  const targetChannel = normalizeScope(channel);
  const deliveries = [];
  if (!sseClients.size) return deliveries;
  for (const [res, meta] of Array.from(sseClients.entries())) {
    if (res.destroyed || res.writableEnded) {
      sseClients.delete(res);
      continue;
    }
    if (normalizeScope(meta.channel) !== targetChannel) continue;
    if (sendSseEvent(res, eventName, data, id)) deliveries.push(publicClientInfo(meta));
  }
  return deliveries;
}

function broadcastContent(scope) {
  scope = normalizeScope(scope);
  if (!sseClients.size) return [];
  const snapshot = buildContentSnapshot(scope);
  return broadcastEvent('content', snapshot, snapshot.revision, scope);
}

function broadcastSettings(scope) {
  scope = normalizeScope(scope);
  if (!sseClients.size) return [];
  const snapshot = settingsSnapshot(scope);
  return broadcastEvent('settings', snapshot, snapshot.settingsRevision, scope);
}

const heartbeatTimer = setInterval(() => {
  for (const [res] of Array.from(sseClients.entries())) {
    try { res.write(': ping\n\n'); } catch (e) {
      sseClients.delete(res);
      try { res.end(); } catch (e2) {}
    }
  }
}, HEARTBEAT_MS);

let reminderTimer = null;

function scheduleReminderTimer() {
  if (reminderTimer) {
    clearTimeout(reminderTimer);
    reminderTimer = null;
  }
  const now = Date.now();
  const rows = db.prepare('SELECT start_at, expires_at FROM reminders WHERE cancelled = 0 AND expires_at > ?').all(now);
  let next = Infinity;
  for (const row of rows) {
    if (row.start_at > now && row.start_at < next) next = row.start_at;
    if (row.expires_at > now && row.expires_at < next) next = row.expires_at;
  }
  if (!Number.isFinite(next)) return;
  const delay = Math.max(50, Math.min(next - now + 50, 2147483647));
  reminderTimer = setTimeout(() => {
    reminderTimer = null;
    bumpContentRevision();
    broadcastContent();
    scheduleReminderTimer();
  }, delay);
}

function handleEvents(req, res, channel) {
  const scope = normalizeScope(channel);
  req.socket.setTimeout(0);
  const url = new URL(req.url || '/', 'http://localhost');
  const rawDevice = String(url.searchParams.get('deviceId') || '').trim();
  const deviceId = /^[A-Za-z0-9_-]{8,80}$/.test(rawDevice) ? rawDevice : '';
  const queryVersion = String(url.searchParams.get('pageVersion') || '').slice(0, 64);
  const row = scope === 'live' && deviceId ? db.prepare('SELECT name, page_version FROM devices WHERE device_id = ?').get(deviceId) : null;
  const meta = {
    connectionId: crypto.randomUUID(),
    channel: scope,
    deviceId,
    name: row && row.name ? String(row.name) : '',
    pageVersion: row && row.page_version ? String(row.page_version) : queryVersion,
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
    connectedAt: Date.now(),
  };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  sseClients.set(res, meta);
  const content = buildContentSnapshot(scope);
  sendSseEvent(res, 'content', content, content.revision);
  const settings = settingsSnapshot(scope);
  sendSseEvent(res, 'settings', settings, settings.settingsRevision);
  const cleanup = () => { sseClients.delete(res); };
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    sendHtml(res, ADMIN_HTML);
    return;
  }
  if (req.method === 'GET' && (pathname === '/test' || pathname === '/test/' || pathname === '/test/index.html' || pathname === '/test.html')) {
    sendHtml(res, TEST_ADMIN_HTML);
    return;
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, buildState(requestScope(url)));
    return;
  }
  if ((req.method === 'POST' || req.method === 'PUT') && (pathname === '/api/state' || pathname === '/api/settings')) {
    const scope = requestScope(url);
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = updateSettings(input, scope);
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    if (pathname === '/api/settings') {
      sendJson(res, 200, Object.assign({}, settingsSnapshot(scope), {
        sseDeliveries: result.sseDeliveries
      }));
    } else {
      sendJson(res, 200, Object.assign({}, buildState(scope), {
        settingsRevision: getSettingsRevision(scope),
        sseDeliveries: result.sseDeliveries
      }));
    }
    return;
  }
  if (req.method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, settingsSnapshot(requestScope(url)));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/preview/settings') {
    sendJson(res, 200, settingsSnapshot('preview'));
    return;
  }
  if (req.method === 'GET' && (pathname === '/api/content' || pathname === '/api/preview/content')) {
    sendJson(res, 200, buildContentSnapshot(pathname === '/api/preview/content' ? 'preview' : requestScope(url)));
    return;
  }
  if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/content') {
    const scope = requestScope(url);
    if (!hasContentToken(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = updateContent(input, scope, 'content-api');
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, buildContentSnapshot(scope));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/ephemeral') {
    if (!hasContentToken(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = emitEphemeralEvent(input);
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, { ok: true, event: result.event, sseDeliveries: result.sseDeliveries });
    return;
  }
  if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/admin/message') {
    const scope = requestScope(url);
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = updateAdminMessage(input, scope);
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, Object.assign({ ok: true }, result.content, { sseDeliveries: result.sseDeliveries }));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/admin/message-history') {
    if (!isLoopbackRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'This endpoint is restricted to the local deploy bot.' });
      return;
    }
    const scope = requestScope(url);
    const limit = url.searchParams.get('limit');
    sendJson(res, 200, Object.assign({ ok: true }, listMessageHistory(scope, limit)));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/admin/status') {
    sendJson(res, 200, Object.assign({ ok: true }, publishStatusSnapshot()));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/admin/reload') {
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    for (const key of Object.keys(input)) {
      if (key !== 'channel') { sendJson(res, 400, { ok: false, error: 'Unknown reload field: ' + key }); return; }
    }
    const channel = input.channel == null ? 'live' : input.channel;
    const result = emitEphemeralEvent({ type: 'reload', channel: channel });
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, { ok: true, event: result.event, sseDeliveries: result.sseDeliveries });
    return;
  }
  if (req.method === 'POST' && pathname === '/api/admin/publish-test') {
    const result = publishTestPage();
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    if (/^(1|true|yes)$/i.test(String(url.searchParams.get('reload') || ''))) {
      const reloadResult = emitEphemeralEvent({ type: 'reload', channel: 'live' });
      result.reload = reloadResult.error
        ? { error: reloadResult.error }
        : { event: reloadResult.event, sseDeliveries: reloadResult.sseDeliveries };
    }
    sendJson(res, 200, result);
    return;
  }
  if (req.method === 'POST' && pathname === '/api/admin/copy-settings') {
    const result = publishPreviewSettings();
    sendJson(res, 200, Object.assign({ ok: true }, result));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/clients') {
    sendJson(res, 200, Object.assign({ ok: true }, connectedClientsSnapshot()));
    return;
  }
  if (req.method === 'GET' && (pathname === '/api/events' || pathname === '/api/preview/events')) {
    handleEvents(req, res, pathname === '/api/preview/events' ? 'preview' : 'live');
    return;
  }
  if (req.method === 'GET' && pathname === '/api/reminders') {
    sendJson(res, 200, listReminders());
    return;
  }
  if (req.method === 'POST' && pathname === '/api/reminders') {
    if (!hasContentToken(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = upsertReminder(input);
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, Object.assign({ ok: true }, result));
    return;
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/reminders/')) {
    if (!hasContentToken(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }
    let id;
    try { id = decodeURIComponent(pathname.slice('/api/reminders/'.length)); }
    catch (e) { sendJson(res, 400, { ok: false, error: 'Invalid reminder id' }); return; }
    if (!id) { sendJson(res, 400, { ok: false, error: 'Missing reminder id' }); return; }
    const result = cancelReminder(id);
    if (result.error) { sendJson(res, 404, { ok: false, error: result.error }); return; }
    sendJson(res, 200, result);
    return;
  }
  if (req.method === 'POST' && (pathname === '/api/device/heartbeat' || pathname === '/api/preview/device/heartbeat')) {
    const scope = pathname === '/api/preview/device/heartbeat' ? 'preview' : 'live';
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const result = recordHeartbeat(input, req, scope);
    if (result.error) { sendJson(res, 400, { ok: false, error: result.error }); return; }
    sendJson(res, 200, result);
    return;
  }
  if (req.method === 'POST' && (pathname === '/api/device/ack' || pathname === '/api/preview/device/ack')) {
    const scope = pathname === '/api/preview/device/ack' ? 'preview' : 'live';
    let input;
    try { input = await readBody(req); }
    catch (e) { sendJson(res, 400, { ok: false, error: e.message }); return; }
    const deviceId = input && typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) {
      sendJson(res, 400, { ok: false, error: 'deviceId must be 8-80 letters, numbers, underscores, or hyphens' });
      return;
    }
    const kind = String(input.kind || input.action || '').trim();
    if (!kind || kind.length > 32) {
      sendJson(res, 400, { ok: false, error: 'kind is required and must be up to 32 characters' });
      return;
    }
    const refId = input.refId == null ? '' : String(input.refId).slice(0, 120);
    const meta = input.meta && typeof input.meta === 'object' ? input.meta : {};
    let resetCleared = false;
    const at = scope === 'live' ? recordAck(deviceId, kind, refId, meta) : Date.now();
    if (kind === 'reset') resetCleared = clearResetFlag(scope);
    sendJson(res, 200, { ok: true, at, resetCleared });
    return;
  }
  if (req.method === 'POST' && (pathname === '/api/ack-reset' || pathname === '/api/preview/ack-reset')) {
    const scope = pathname === '/api/preview/ack-reset' ? 'preview' : 'live';
    const cleared = clearResetFlag(scope);
    sendJson(res, 200, Object.assign(buildState(scope), { resetCleared: cleared }));
    return;
  }
  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, { ok: true, sseClients: sseClients.size });
    return;
  }
  if (req.method === 'GET' && pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (pathname === '/api/state' || pathname === '/api/settings' || pathname === '/api/content' || pathname === '/api/clients' || pathname === '/api/events' || pathname === '/api/reminders' || pathname === '/api/device/heartbeat' || pathname === '/api/device/ack' || pathname === '/api/ack-reset' || pathname === '/api/admin/message' || pathname === '/api/admin/message-history' || pathname === '/api/admin/status' || pathname === '/api/admin/publish-test' || pathname === '/api/admin/reload' || pathname === '/api/admin/copy-settings' || pathname === '/api/ephemeral' || pathname === '/api/preview/content' || pathname === '/api/preview/settings' || pathname === '/api/preview/events' || pathname === '/api/preview/device/heartbeat' || pathname === '/api/preview/device/ack' || pathname === '/api/preview/ack-reset' || pathname === '/health') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  sendJson(res, 404, { ok: false, error: 'Not found' });
}

initializeStore();
initializePreviewStore();
scheduleReminderTimer();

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

function shutdown() {
  clearInterval(heartbeatTimer);
  if (reminderTimer) clearTimeout(reminderTimer);
  for (const [res] of sseClients) {
    try { res.end(); } catch (e) {}
  }
  sseClients.clear();
  server.close(() => {
    try { db.close(); } catch (e) {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(new Date().toISOString(), 'screensaver-admin listening on http://' + HOST + ':' + PORT + ' db=' + DB_FILE + ' state=' + STATE_FILE);
});
