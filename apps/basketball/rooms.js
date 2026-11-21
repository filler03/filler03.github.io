'use strict';

// Matchmaking + match lifecycle for the server-authoritative version.

const crypto = require('crypto');
const { Match } = require('./game');

// Bump together with CLIENT_VERSION in public/index.html whenever the wire
// protocol or start rules change. Clients that don't report a version are
// treated as legacy and keep the old auto-start behaviour, so an already-open
// tab can't get stuck waiting for a Start button it doesn't have.
const VERSION = 'bmp-4p-2';

function randomToken() { return crypto.randomBytes(9).toString('base64url'); }
function normCode(code) { return String(code == null ? '' : code).trim().toUpperCase(); }
function normName(name) { return String(name == null ? '' : name).trim().slice(0, 20); }
function normVer(v) { return typeof v === 'string' ? v.slice(0, 40) : ''; }
function ctrl(conn, obj) { if (conn && conn.alive) conn.send(JSON.stringify(obj)); }

class Rooms {
  constructor(opts) {
    opts = opts || {};
    this.max = Math.max(2, Math.min(opts.max == null ? 2 : opts.max, 4));
    this.graceMs = opts.graceMs == null ? 120000 : opts.graceMs;
    this.version = VERSION;
    this.log = opts.log || function () {};
    this.rooms = new Map();
    this.conns = new Set();
  }

  count() { return this.rooms.size; }

  matches() {
    const out = [];
    for (const room of this.rooms.values()) if (room.match) out.push(room.match);
    return out;
  }

  attach(conn) {
    this.conns.add(conn);
    conn._alive = true;
    conn.on('pong', () => { conn._alive = true; });
    conn.on('message', (m) => { if (typeof m === 'string') this._handleMessage(conn, m); });
    conn.on('close', () => { this.conns.delete(conn); this._handleClose(conn); });
  }

  heartbeat() {
    for (const conn of this.conns) {
      if (conn._alive === false) { conn.close(); this.conns.delete(conn); continue; }
      conn._alive = false; conn.ping();
    }
  }

  _newRoom(code) { return { code, seats: new Array(this.max).fill(null), graceTimers: new Map(), match: null, hostRole: 0 }; }
  _peerOf(room, idx) { for (let i = 0; i < room.seats.length; i++) if (i !== idx && room.seats[i]) return room.seats[i]; return null; }
  _opponentName(room, idx) { const p = this._peerOf(room, idx); return p ? p.name : null; }
  _clearGrace(room, idx) { const t = room.graceTimers.get(idx); if (t) { clearTimeout(t); room.graceTimers.delete(idx); } }
  _broadcast(room, raw) { for (const s of room.seats) if (s && s.conn) s.conn.send(raw); }
  _tellPeers(room, idx, obj) {
    for (let i = 0; i < room.seats.length; i++) {
      if (i === idx) continue;
      const s = room.seats[i];
      if (s && s.conn) ctrl(s.conn, obj);
    }
  }
  _firstSeatRole(room) {
    for (let i = 0; i < room.seats.length; i++) if (room.seats[i]) return i + 1;
    return 0;
  }
  // If the host leaves while still in the lobby, hand the host role to the next
  // seated player so the group isn't stranded with no one able to start.
  _reassignHost(room) {
    if (room.match) return;
    if (room.hostRole && room.seats[room.hostRole - 1]) return;
    room.hostRole = this._firstSeatRole(room);
  }
  _sender(room) { const self = this; return function (msg) { self._broadcast(room, JSON.stringify(msg)); }; }
  _sendLobby(room) {
    const p = room.seats.map((s) => (s ? { name: s.name, ready: !!s.ready } : null));
    this._broadcast(room, JSON.stringify({ type: 'lobby', v: this.version, max: this.max, n: p.filter(Boolean).length, host: room.hostRole, p }));
  }
  _seatLog(room) {
    return room.seats.map((s, i) => (s ? (i + 1) + ':' + s.name + (s.ready ? '=ready' : '=notready') + '/v=' + (s.ver || 'legacy') + (s.conn ? '' : '/offline') : null)).filter(Boolean).join(' | ');
  }
  _diag(conn, room, role, msg) {
    const now = Date.now();
    if (!conn._diagWin || now - conn._diagWin > 1000) { conn._diagWin = now; conn._diagWinN = 0; }
    conn._diagWinN = (conn._diagWinN || 0) + 1;
    if (conn._diagWinN > 25) return; // per-second spam cap
    conn._diagCount = (conn._diagCount || 0) + 1;
    if (conn._diagCount > 500) return;
    const clean = (v) => String(v).replace(/[\r\n]+/g, ' ').slice(0, 120);
    const ev = clean(msg.ev || '?').slice(0, 40);
    const out = {};
    ['v', 'sv', 'role', 'host', 'n', 'mode', 'phase', 'reason', 'st', 'err', 'retries', 'manual', 'ended'].forEach((k) => {
      const x = msg[k];
      if (x == null) return;
      if (typeof x === 'number' || typeof x === 'boolean') out[k] = x;
      else out[k] = clean(x);
    });
    this.log('client', room.code, 'role', role, ev, JSON.stringify(out));
  }

  _handleMessage(conn, raw) {
    let msg; try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg) return;
    if (msg.type === 'join') { this._join(conn, msg); return; }

    const code = conn.roomCode;
    const room = code ? this.rooms.get(code) : null;
    if (!room) return;
    const role = conn.role;

    if (msg.t === 'diag') { this._diag(conn, room, role, msg); return; }
    if (msg.t === 'setup' || msg.t === 'start') {
      // Only the host may change rules or begin the match.
      if (role !== room.hostRole) {
        this.log('host action rejected', room.code, 'role', role, msg.t, 'host is', room.hostRole);
        return;
      }
      if (msg.o) room.options = msg.o;
      if (msg.t === 'start') this._startMatch(room, 'host');
      else this.log('setup', room.code, 'by role', role, JSON.stringify(room.options || {}));
      return;
    }
    if (msg.t === 'ready') {
      const seat = room.seats[role - 1];
      if (seat) seat.ready = (msg.v === false) ? false : true;
      this.log('ready', room.code, 'role', role, seat ? (seat.ready ? 'on' : 'off') : 'no-seat',
        'host', room.hostRole, 'allReady', this._allReady(room), '|', this._seatLog(room));
      this._sendLobby(room);
      this._maybeAutoStartLegacy(room);
      return;
    }
    if (msg.t === 'leave') { this._leave(conn); return; }
    if (!room.match) return;
    if (msg.t === 'shot') { room.match.applyShot(role, Number(msg.vx), Number(msg.vy), msg.i); return; }
    if (msg.t === 'grab') { room.match.grab(role, Number(msg.x), Number(msg.y)); return; }
    if (msg.t === 'release') { room.match.release(role, msg.i); return; }
    if (msg.t === 'rematch') { room.match.rematch(); return; }
  }

  _allReady(room) {
    const filled = room.seats.filter((s) => s);
    return filled.length >= 2 && filled.every((s) => s.ready);
  }

  _hostIsLegacy(room) {
    const seat = room && room.hostRole ? room.seats[room.hostRole - 1] : null;
    return !!(seat && seat.ver !== this.version);
  }

  // Legacy clients (a tab loaded before manual-start existed) have no Start
  // button, so keep the old contract for them: start as soon as everyone is
  // ready. Current clients send their version and stay on manual start.
  _maybeAutoStartLegacy(room) {
    if (!room || room.match) return;
    if (!this._hostIsLegacy(room)) return;
    if (!this._allReady(room)) return;
    this.log('legacy host auto-start', room.code, 'host role', room.hostRole, '|', this._seatLog(room));
    this._startMatch(room, 'legacy-auto');
  }

  // Manual start: only the host triggers this, and only once every seated
  // player has readied up. Readying never starts the match by itself.
  _startMatch(room, source) {
    if (!room) return false;
    if (room.match) { this.log('start rejected', room.code, source || '?', 'already running'); return false; }
    if (!room.hostRole || !room.seats[room.hostRole - 1]) { this.log('start rejected', room.code, source || '?', 'no host seat'); return false; }
    if (!this._allReady(room)) { this.log('start rejected', room.code, source || '?', 'not all ready', '|', this._seatLog(room)); return false; }
    const filled = room.seats.filter((s) => s);
    const self = this;
    const names = room.seats.map((s) => (s ? s.name : null));
    room.match = new Match(room.options || {}, names, this._sender(room), function (result) { self._finishRoom(room, result); });
    room.match.start();
    this.log('match start', room.code, filled.length + ' players', source || '', '|', this._seatLog(room), '| options', JSON.stringify(room.options || {}));
    return true;
  }

  _join(conn, msg) {
    const code = normCode(msg.code);
    if (!code) { ctrl(conn, { type: 'error', reason: 'Enter a room code to play.' }); return; }
    if (code.length > 12) { ctrl(conn, { type: 'error', reason: 'Room codes are 12 characters or fewer.' }); return; }

    let room = this.rooms.get(code);
    if (room && room.finished) { this.rooms.delete(code); room = null; }
    if (!room) { room = this._newRoom(code); this.rooms.set(code, room); }

    if (msg.token) {
      const idx = room.seats.findIndex((s) => s && s.token === msg.token);
      if (idx >= 0) {
        const seat = room.seats[idx];
        this._clearGrace(room, idx);
        if (seat.conn && seat.conn !== conn) { try { seat.conn.close(); } catch (e) {} }
        seat.conn = conn;
        seat.ver = normVer(msg.v);
        if (normName(msg.name)) seat.name = normName(msg.name);
        conn.roomCode = code; conn.role = idx + 1;
        ctrl(conn, {
          type: 'joined', role: idx + 1, roomCode: code, token: seat.token, host: room.hostRole, v: this.version,
          opponent: this._opponentName(room, idx), reconnect: true, match: !!room.match
        });
        if (room.match) {
          room.match.names[idx + 1] = seat.name;
          room.match.onReconnect(idx + 1);
          ctrl(conn, room.match.resyncPayload());
        } else {
          this._sendLobby(room);
          this._maybeAutoStartLegacy(room);
        }
        this.log('reconnect', code, 'role', idx + 1, seat.name, 'v=' + (seat.ver || 'legacy'), 'match', !!room.match, '|', this._seatLog(room));
        return;
      }
    }

    // Once the match is live the room is locked: no new seats. (A returning
    // player is handled by the token path above.)
    if (room.match) {
      this.log('join rejected', code, 'match live', 'name=' + (normName(msg.name) || '?'), 'v=' + (normVer(msg.v) || 'legacy'));
      ctrl(conn, { type: 'room-full' }); return;
    }

    const empty = room.seats.findIndex((s) => s === null);
    if (empty < 0) {
      this.log('join rejected', code, 'room full', 'name=' + (normName(msg.name) || '?'), 'v=' + (normVer(msg.v) || 'legacy'), '|', this._seatLog(room));
      ctrl(conn, { type: 'room-full' }); return;
    }

    const token = randomToken();
    const seat = { conn, role: empty + 1, name: normName(msg.name) || ('Player ' + (empty + 1)), token, ready: false, ver: normVer(msg.v) };
    room.seats[empty] = seat;
    if (!room.hostRole) room.hostRole = empty + 1;
    conn.roomCode = code; conn.role = empty + 1;
    ctrl(conn, { type: 'joined', role: empty + 1, roomCode: code, token, host: room.hostRole, v: this.version, opponent: this._opponentName(room, empty), reconnect: false, match: false });
    this._tellPeers(room, empty, { type: 'peer-joined', name: seat.name });
    this._sendLobby(room);
    this.log('join', code, 'role', empty + 1, seat.name, 'v=' + (seat.ver || 'legacy'), '|', this._seatLog(room));
  }

  _handleClose(conn) {
    const code = conn.roomCode; if (!code) return;
    const room = this.rooms.get(code); if (!room) return;
    const idx = (conn.role || 0) - 1; if (idx < 0) return;
    const seat = room.seats[idx]; if (!seat || seat.conn !== conn) return;

    seat.conn = null;
    if (room.match) room.match.onDisconnect(idx + 1);
    this.log('disconnect', code, 'role', idx + 1, '(grace', this.graceMs + 'ms, silent)', 'host', room.hostRole, '|', this._seatLog(room));

    const self = this;
    const timer = setTimeout(function () {
      room.graceTimers.delete(idx);
      const hadMatch = !!room.match;
      room.seats[idx] = null;
      self._tellPeers(room, idx, { type: 'peer-left' });
      if (hadMatch) self._endMatch(room);
      else { self._reassignHost(room); self._sendLobby(room); self._maybeAutoStartLegacy(room); }
      self.log('seat freed', code, 'role', idx + 1, 'host now', room.hostRole, '|', self._seatLog(room));
      self._maybeCloseRoom(room);
    }, this.graceMs);
    if (timer.unref) timer.unref();
    room.graceTimers.set(idx, timer);
  }

  _leave(conn) {
    const code = conn.roomCode; if (!code) return;
    const room = this.rooms.get(code); if (!room) return;
    const idx = (conn.role || 0) - 1; if (idx < 0) return;
    this._clearGrace(room, idx);
    const hadMatch = !!room.match;
    room.seats[idx] = null;
    conn.roomCode = null; conn.role = 0;
    this._tellPeers(room, idx, { type: 'peer-left' });
    if (hadMatch) this._endMatch(room);
    else { this._reassignHost(room); this._sendLobby(room); this._maybeAutoStartLegacy(room); }
    this._maybeCloseRoom(room);
    this.log('leave', code, 'role', idx + 1, 'host now', room.hostRole, '|', this._seatLog(room));
  }

  _endMatch(room) {
    if (room.match && room.seats.some((s) => s === null)) {
      room.match.destroy(); room.match = null;
    }
  }
  // The match is over: close the room so the SAME code opens a brand-new game
  // next time. Sockets stay OPEN on the game-over screen so clients can keep
  // rendering the final state, but they are detached from the room AND each
  // client is explicitly told the session has ended so it can invalidate its
  // saved reconnect token and treat any new "join" as a fresh session.
  _finishRoom(room, result) {
    if (!room || room.finished) return;
    room.finished = true;
    this.log('match over', room.code, result ? JSON.stringify(result) : '');
    for (const s of room.seats) {
      if (s && s.conn) {
        s.conn.roomCode = null;
        s.conn.role = 0;
        try { s.conn.send(JSON.stringify({ type: 'session-ended' })); } catch (e) {}
      }
    }
    if (room.match) { room.match.destroy(); room.match = null; }
    for (const t of room.graceTimers.values()) clearTimeout(t);
    room.graceTimers.clear();
    this.rooms.delete(room.code);
    this.log('room closed (game over)', room.code, '|', this._seatLog(room));
  }
  _maybeCloseRoom(room) {
    if (room.seats.every((s) => s === null)) {
      if (room.match) { room.match.destroy(); room.match = null; }
      for (const t of room.graceTimers.values()) clearTimeout(t);
      room.graceTimers.clear();
      this.rooms.delete(room.code);
      this.log('room closed', room.code);
    }
  }
}

module.exports = Rooms;
module.exports.VERSION = VERSION;
