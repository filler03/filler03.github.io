'use strict';

// Tiny persistent store for the admin's recently used emoji (across sessions).
// Stored as a JSON array in the systemd StateDirectory (or a path override).
//
// Failure to read/write is never fatal: the server simply keeps the in-memory
// list. This keeps the game running even on a read-only local checkout.

const fs = require('fs');
const path = require('path');

function createStore(file, max) {
  max = max || 12;
  let list = [];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data)) list = data.filter((x) => typeof x === 'string').slice(0, max);
  } catch (e) { /* first run / unreadable / not writable */ }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(list));
      fs.renameSync(tmp, file);
    } catch (e) { /* best effort */ }
  }

  return {
    list() { return list.slice(); },
    // Most-recent-first, de-duplicated, capped.
    add(emoji) {
      if (typeof emoji !== 'string' || !emoji) return this.list();
      const i = list.indexOf(emoji);
      if (i >= 0) list.splice(i, 1);
      list.unshift(emoji);
      if (list.length > max) list.length = max;
      save();
      return this.list();
    },
  };
}

module.exports = { createStore };
