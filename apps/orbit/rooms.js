'use strict';

// Session registry + on-demand relay for Orbit Live.
//
// Each game session is SINGLE-PLAYER: the browser runs the gravity simulation
// locally, so no socket is needed to play and the session keeps running even if
// the phone backgrounds the tab. Sessions announce themselves with a tiny HTTP
// heartbeat (/api/session/ping). Only when an admin chooses to interact does
// either side open a WebSocket relay (/ws):
//
//   player  --state/moons-->  server  --state-->  admin
//   player  <--tap/policy--   server  <--tap/policy-- admin
//
// An admin logs in and lists sessions over HTTP too, so no socket exists until
// they actually control a session. The server stays authoritative only for the
// admin's emoji policy (validated here); physics lives in the client.

const crypto = require('crypto');
const path = require('path');
const { validateEmoji } = require('./emoji');
const { createStore } = require('./recents');

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'DINO';
const SESSION_TTL_MS = 60 * 60 * 1000; // keep a session listable for 1 hour
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{6,48}$/;

function ctrl(conn, obj) {
  if (conn && conn.alive) { try { conn.send(JSON.stringify(obj)); } catch (e) { /* socket gone */ } }
}
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
function validId(id) { return typeof id === 'string' && SESSION_ID_RE.test(id); }
function clampCount(n) {
  n = Math.floor(Number(n));
  if (!Number.isFinite(n)) n = 0;
  return Math.max(0, Math.min(50, n));
}
function pubPolicy(p) {
  if (!p) return { emoji: null, remaining: 0, version: 0 };
  return { emoji: p.emoji || null, remaining: p.remaining || 0, version: p.version || 0 };
}
// Admin-only view of the queue. The player only ever receives the currently
// active batch, so future queued emoji stay a surprise.
function pubQueue(s) {
  return {
    active: s.active ? { emoji: s.active.emoji, remaining: s.active.remaining } : null,
    queued: (s.queue || []).map((q) => ({ emoji: q.emoji, remaining: q.remaining })),
  };
}

class Rooms {
  constructor(opts) {
    opts = opts || {};
    this.log = opts.log || function () {};
    this.sessions = new Map();
    this.adminTokens = new Map();
    this.conns = new Set();
    // Brief grace after the last admin socket drops (phone app-switch) so the
    // control session and armed policy survive a transient disconnect.
    this.adminGraceMs = opts.adminGraceMs || Number(process.env.ADMIN_GRACE_MS) || 30000;
    // When a controlled player's relay drops, keep the session (and its queue)
    // open for this long so a quick tab/app-switch rejoin lands back in the same
    // session. After the grace the session ends and the admin is told.
    this.playerAwayMs = opts.playerAwayMs || Number(process.env.PLAYER_AWAY_MS) || 30000;
    // Remember ended ids briefly so a player reopening the game with a stale
    // stored id gets a fresh session instead of reviving the old one.
    this.endedTtlMs = opts.endedTtlMs || Number(process.env.ENDED_SESSION_TTL_MS) || 10 * 60 * 1000;
    this.endedSessions = new Map();
    // Don't show abandoned sessions (closed tabs/test browsers) in the admin
    // list. A player that comes back after this still re-registers with the same
    // id on its next heartbeat; controlled sessions are always shown.
    this.listStaleMs = opts.listStaleMs || Number(process.env.SESSION_LIST_STALE_MS) || 5 * 60 * 1000;
    // Recently used admin emoji, persisted across admin sessions/restarts.
    const stateRoot = (process.env.STATE_DIRECTORY || '').split(':')[0] || '/var/lib/orbit-live';
    this.recents = createStore(opts.recentsFile || process.env.RECENT_EMOJIS_FILE || path.join(stateRoot, 'recent-emojis.json'));
  }

  _isControlled(s) { return s.adminConns.size > 0 || !!s.adminGraceTimer; }

  _isEnded(id) {
    const at = this.endedSessions.get(id);
    if (at == null) return false;
    if (Date.now() - at > this.endedTtlMs) { this.endedSessions.delete(id); return false; }
    return true;
  }
  _tombstone(id) { this.endedSessions.set(id, Date.now()); }

  _startPlayerAway(s) {
    if (!s || s.playerConn || s.awayTimer) return;
    s.awayTimer = setTimeout(() => {
      s.awayTimer = null;
      if (this.sessions.get(s.id) !== s || s.playerConn) return;
      for (const a of s.adminConns) {
        ctrl(a, { t: 'session-ended', code: s.id, reason: 'player-left' });
        a._session = null;
        a._role = null;
      }
      s.adminConns.clear();
      this.sessions.delete(s.id);
      this._tombstone(s.id);
      this.log('player left (away timeout)', s.id);
    }, this.playerAwayMs);
    if (s.awayTimer.unref) s.awayTimer.unref();
  }
  _cancelPlayerAway(s) {
    if (s && s.awayTimer) { clearTimeout(s.awayTimer); s.awayTimer = null; }
  }

  _clearAdminGrace(s) {
    if (s.adminGraceTimer) { clearTimeout(s.adminGraceTimer); s.adminGraceTimer = null; }
  }

  _startAdminGrace(s) {
    if (s.adminGraceTimer || s.adminConns.size > 0) return;
    s.adminGraceTimer = setTimeout(() => {
      s.adminGraceTimer = null;
      if (s.adminConns.size > 0) return;
      this._clearQueue(s);
      ctrl(s.playerConn, { t: 'control-off' });
      this.log('admin grace expired', s.id);
    }, this.adminGraceMs);
    if (s.adminGraceTimer.unref) s.adminGraceTimer.unref();
  }

  _releaseControl(s) {
    this._clearAdminGrace(s);
    this._clearQueue(s);
    ctrl(s.playerConn, { t: 'control-off' });
    for (const a of s.adminConns) ctrl(a, { t: 'control', on: false, count: s.adminConns.size });
  }

  _clearQueue(s) {
    s.queue = [];
    s.active = null;
    s.policyVersion = (s.policyVersion || 0) + 1;
    ctrl(s.playerConn, { t: 'policy', emoji: null, remaining: 0, version: s.policyVersion });
    this._broadcastQueue(s);
  }

  // Admin-only view of the queue (the player is never told about future batches).
  _broadcastQueue(s) {
    const q = pubQueue(s);
    for (const a of s.adminConns) ctrl(a, { t: 'queue-state', active: q.active, queued: q.queued });
  }

  // Move the next queued batch into the active slot and tell the player (only
  // the player) which emoji to use next.
  _promote(s) {
    if (s.active && s.active.remaining > 0) return;
    s.active = null;
    if (!s.queue || !s.queue.length) {
      s.policyVersion = (s.policyVersion || 0) + 1;
      ctrl(s.playerConn, { t: 'policy', emoji: null, remaining: 0, version: s.policyVersion });
      return;
    }
    const next = s.queue.shift();
    s.policyVersion = (s.policyVersion || 0) + 1;
    s.active = { emoji: next.emoji, remaining: next.remaining, version: s.policyVersion };
    ctrl(s.playerConn, { t: 'policy', emoji: next.emoji, remaining: next.remaining, version: s.policyVersion });
  }

  count() { this._prune(); return this.sessions.size; }

  _prune() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (s.playerConn || s.adminConns.size) continue;
      if (now - s.lastSeen > SESSION_TTL_MS) {
        this._cancelPlayerAway(s);
        this.sessions.delete(id);
        this.log('session expired', id);
      }
    }
    for (const [id, at] of this.endedSessions) {
      if (now - at > this.endedTtlMs) this.endedSessions.delete(id);
    }
    for (const [t, rec] of this.adminTokens) {
      if (now - rec.created > TOKEN_TTL_MS) this.adminTokens.delete(t);
    }
  }

  _ensure(id) {
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        id,
        createdAt: Date.now(),
        lastSeen: Date.now(),
        moonCount: 0,
        active: null,
        queue: [],
        policyVersion: 0,
        world: null,
        playerConn: null,
        adminConns: new Set(),
        awayTimer: null,
      };
      this.sessions.set(id, s);
      this.log('session registered', id);
    }
    return s;
  }

  // ── HTTP: heartbeat / presence ──────────────────────────────────────────
  ping(id, moonCount) {
    if (!validId(id)) return { ok: false, error: 'invalid session id' };
    if (this._isEnded(id)) return { ok: false, ended: true, error: 'session ended', serverTime: Date.now() };
    const s = this._ensure(id);
    // A heartbeat means the player is still here; cancel any away countdown.
    this._cancelPlayerAway(s);
    s.lastSeen = Date.now();
    if (Number.isFinite(Number(moonCount))) s.moonCount = Math.max(0, Math.floor(Number(moonCount)));
    return {
      ok: true,
      control: this._isControlled(s),
      playerOnline: !!s.playerConn,
      policy: pubPolicy(s.active),
      ttlMs: SESSION_TTL_MS,
      serverTime: Date.now(),
    };
  }

  // ── HTTP: admin auth + listing ──────────────────────────────────────────
  adminLogin(password) {
    if (!safeEqual(password == null ? '' : password, ADMIN_PASSWORD)) return null;
    const token = crypto.randomBytes(18).toString('base64url');
    this.adminTokens.set(token, { created: Date.now() });
    return token;
  }

  adminLogout(token) { if (token) this.adminTokens.delete(token); }

  // Player-initiated quit: drop the session and tell any controlling admins.
  bye(id) {
    if (!validId(id)) return { ok: false };
    const s = this.sessions.get(id);
    if (!s) { this._tombstone(id); return { ok: true }; }
    this._cancelPlayerAway(s);
    for (const a of s.adminConns) {
      ctrl(a, { t: 'session-ended', code: id });
      a._session = null;
      a._role = null;
    }
    s.adminConns.clear();
    if (s.playerConn) { s.playerConn._session = null; s.playerConn._role = null; s.playerConn = null; }
    this._clearAdminGrace(s);
    this.sessions.delete(id);
    this._tombstone(id);
    this.log('session quit', id);
    return { ok: true };
  }

  _validToken(token) {
    if (!token) return false;
    const rec = this.adminTokens.get(token);
    if (!rec) return false;
    if (Date.now() - rec.created > TOKEN_TTL_MS) { this.adminTokens.delete(token); return false; }
    return true;
  }

  listSessions(token) {
    if (!this._validToken(token)) return null;
    this._prune();
    const now = Date.now();
    const out = [];
    for (const s of this.sessions.values()) {
      const stale = now - s.lastSeen > this.listStaleMs;
      if (stale && s.adminConns.size === 0 && !s.adminGraceTimer) continue;
      out.push({
        id: s.id,
        lastSeenAgo: Math.round((now - s.lastSeen) / 1000),
        moonCount: s.moonCount,
        control: this._isControlled(s),
        playerOnline: !!s.playerConn,
        policy: pubPolicy(s.active),
      });
    }
    out.sort((a, b) => a.lastSeenAgo - b.lastSeenAgo);
    return out;
  }

  // ── WebSocket relay ─────────────────────────────────────────────────────
  attach(conn) {
    this.conns.add(conn);
    conn._alive = true;
    conn.on('pong', () => { conn._alive = true; });
    conn.on('message', (m) => { if (typeof m === 'string') this._message(conn, m); });
    conn.on('close', () => { this.conns.delete(conn); this._close(conn); });
  }

  heartbeat() {
    for (const conn of this.conns) {
      if (conn._alive === false) { conn.close(); this.conns.delete(conn); continue; }
      conn._alive = false; conn.ping();
    }
  }

  _message(conn, raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (!conn._role) { this._hello(conn, m); return; }
    if (conn._role === 'player') this._playerMsg(conn, m);
    else if (conn._role === 'admin') this._adminMsg(conn, m);
  }

  _hello(conn, m) {
    if (m.type !== 'hello') { conn.close(); return; }

    if (m.role === 'player') {
      if (!validId(m.id)) { ctrl(conn, { type: 'hello-error', reason: 'Invalid session id.' }); return; }
      if (this._isEnded(m.id)) {
        ctrl(conn, { type: 'hello-error', reason: 'Session ended.', ended: true });
        conn.close();
        return;
      }
      const s = this._ensure(m.id);
      this._cancelPlayerAway(s);
      if (s.playerConn && s.playerConn !== conn) { try { s.playerConn.close(); } catch (e) { /* ignore */ } }
      s.playerConn = conn;
      s.lastSeen = Date.now();
      conn._role = 'player';
      conn._session = s;
      // A reconnecting player reports how much of the active batch it already
      // used, so we don't hand back emoji it has spent.
      let promoteAfter = false;
      let queueChanged = false;
      if (m.policy && s.active && Number.isFinite(Number(m.policy.version)) &&
          Number(m.policy.version) === s.active.version) {
        const remain = Math.max(0, Math.min(s.active.remaining, clampCount(m.policy.remaining)));
        if (remain < s.active.remaining) {
          s.active.remaining = remain;
          queueChanged = true;
          if (remain === 0) promoteAfter = true;
        }
      }
      ctrl(conn, {
        type: 'hello-ok',
        role: 'player',
        control: this._isControlled(s),
        policy: pubPolicy(s.active),
      });
      if (promoteAfter) this._promote(s);
      if (queueChanged) this._broadcastQueue(s);
      for (const a of s.adminConns) ctrl(a, { t: 'player-joined' });
      this.log('relay player attached', s.id);
      return;
    }

    if (m.role === 'admin') {
      if (!this._validToken(m.token)) { ctrl(conn, { type: 'hello-error', reason: 'Admin login required.' }); conn.close(); return; }
      if (!validId(m.id)) { ctrl(conn, { type: 'hello-error', reason: 'Invalid session id.' }); return; }
      const s = this.sessions.get(m.id);
      if (!s) { ctrl(conn, { type: 'hello-error', reason: 'That session is no longer available.' }); return; }
      conn._role = 'admin';
      conn._session = s;
      this._clearAdminGrace(s);
      s.adminConns.add(conn);
      s.lastSeen = Date.now();
      ctrl(conn, {
        type: 'hello-ok',
        role: 'admin',
        control: true,
        playerOnline: !!s.playerConn,
        moonCount: s.moonCount,
        world: s.world || null,
        policy: pubPolicy(s.active),
        queue: pubQueue(s),
        recents: this.recents.list(),
      });
      if (!s.playerConn) {
        this._startPlayerAway(s);
        ctrl(conn, { t: 'player-gone', awayMs: this.playerAwayMs });
      }
      for (const a of s.adminConns) ctrl(a, { t: 'control', on: true, count: s.adminConns.size });
      ctrl(s.playerConn, { t: 'control-on' });
      this.log('relay admin attached', s.id, '(' + s.adminConns.size + ')');
    }
  }

  _playerMsg(conn, m) {
    const s = conn._session;
    if (!s) return;
    if (m.t === 'state') {
      this._cancelPlayerAway(s);
      s.lastSeen = Date.now();
      if (Array.isArray(m.moons)) s.moonCount = m.moons.length;
      if (m.world && Number.isFinite(Number(m.world.w)) && Number.isFinite(Number(m.world.h)) &&
          Number(m.world.w) > 0 && Number(m.world.h) > 0) {
        s.world = {
          w: Number(m.world.w), h: Number(m.world.h),
          earthX: Number(m.world.earthX), earthY: Number(m.world.earthY),
          earthR: Number(m.world.earthR) || 36, moonR: Number(m.world.moonR) || 6,
        };
      }
      // The player consumes the active emoji batch locally and echoes the
      // remaining count back. Only accept it for the batch it belongs to.
      if (m.policy && s.active && Number.isFinite(Number(m.policy.version)) && Number(m.policy.version) === s.active.version) {
        const remain = Math.max(0, Math.min(s.active.remaining, clampCount(m.policy.remaining)));
        if (remain !== s.active.remaining) {
          s.active.remaining = remain;
          if (remain === 0) this._promote(s);
          this._broadcastQueue(s);
        }
      }
      const out = { t: 'state', moons: Array.isArray(m.moons) ? m.moons : [], policy: pubPolicy(s.active), moonCount: s.moonCount };
      if (s.world) out.world = s.world;
      for (const a of s.adminConns) ctrl(a, out);
      return;
    }
    if (m.t === 'ping') { this._cancelPlayerAway(s); s.lastSeen = Date.now(); }
  }

  _adminMsg(conn, m) {
    const s = conn._session;
    if (!s) return;

    if (m.t === 'queue' || m.t === 'policy') {
      const count = clampCount(m.count);
      if (count === 0) {
        this._clearQueue(s);
        ctrl(conn, { t: 'ack', ok: true, message: 'Queue cleared.', queue: pubQueue(s) });
        return;
      }
      const v = validateEmoji(m.emoji);
      if (!v.ok) { ctrl(conn, { t: 'err', reason: v.reason }); return; }
      s.queue.push({ emoji: v.emoji, remaining: count });
      if (!s.active || s.active.remaining <= 0) this._promote(s);
      this._broadcastQueue(s);
      const recents = this.recents.add(v.emoji);
      for (const a of s.adminConns) ctrl(a, { t: 'recents', emojis: recents });
      ctrl(conn, {
        t: 'ack', ok: true,
        message: 'Queued ' + count + ' \u00d7 ' + v.emoji,
        queue: pubQueue(s),
        recents,
      });
      return;
    }

    if (m.t === 'queue-clear') {
      this._clearQueue(s);
      ctrl(conn, { t: 'ack', ok: true, message: 'Queue cleared.', queue: pubQueue(s) });
      return;
    }

    if (m.t === 'tap') {
      ctrl(s.playerConn, {
        t: 'tap',
        x: Number(m.x), y: Number(m.y), vx: Number(m.vx), vy: Number(m.vy),
      });
      return;
    }

    if (m.t === 'clear') { ctrl(s.playerConn, { t: 'clear' }); return; }

    if (m.t === 'release') { this._releaseControl(s); }
  }

  _close(conn) {
    const s = conn._session;
    if (!s) return;
    if (conn._role === 'player') {
      if (s.playerConn === conn) s.playerConn = null;
      // Only notify when the player is really gone. A replacement socket (new
      // relay) closes the old one, and that must not look like an away player.
      if (!s.playerConn) {
        for (const a of s.adminConns) ctrl(a, { t: 'player-gone', awayMs: this.playerAwayMs });
        if (s.adminConns.size > 0) this._startPlayerAway(s);
      }
      this.log('relay player left', s.id);
    } else if (conn._role === 'admin') {
      s.adminConns.delete(conn);
      if (s.adminConns.size === 0) this._startAdminGrace(s);
      for (const a of s.adminConns) ctrl(a, { t: 'control', on: s.adminConns.size > 0, count: s.adminConns.size });
      this.log('relay admin left', s.id, '(' + s.adminConns.size + ')');
    }
  }
}

module.exports = Rooms;
