'use strict';

// Safe-emoji validation for the admin "next emoji" control.
//
// The admin types a single emoji; it must be an actual pictographic emoji (no
// words, URLs, control characters, or long strings) and it must not be on the
// explicit blocklist of inappropriate/NSFW/offensive symbols below. Validation
// happens on the SERVER so a modified client cannot inject arbitrary content.

// Clearly inappropriate: sexual, offensive gestures, drugs/alcohol, weapons,
// gambling. Matched by code point, so skin-tone variants of a blocked emoji are
// blocked too (the base symbol is present in the sequence).
const BLOCKED = [
  '\u{1F4A6}', // sweat droplets
  '\u{1F445}', // tongue
  '\u{1F48B}', // kiss mark
  '\u{1F459}', // bikini
  '\u{1FA72}', // briefs
  '\u{1FA73}', // shorts
  '\u{1F595}', // middle finger
  '\u{1F92C}', // face with symbols on mouth
  '\u{1F608}', // smiling face with horns
  '\u{1F47F}', // angry face with horns
  '\u{1F51E}', // no one under eighteen
  '\u{1F6AC}', // cigarette
  '\u{1F48A}', // pill
  '\u{1F489}', // syringe
  '\u{1F52A}', // knife
  '\u{1F5E1}', // dagger
  '\u{1F52B}', // pistol
  '\u{1F4A3}', // bomb
  '\u{1F9E8}', // firecracker
  '\u{1F377}', // wine glass
  '\u{1F378}', // cocktail glass
  '\u{1F379}', // tropical drink
  '\u{1F37A}', // beer mug
  '\u{1F37B}', // clinking beer mugs
  '\u{1F942}', // clinking glasses
  '\u{1F943}', // tumbler glass
  '\u{1F37E}', // bottle with popping cork
  '\u{1F0CF}', // joker
  '\u{1F004}', // mahjong red dragon

  // Same-sex / neutral couples
  '\u{1F46D}', // women holding hands
  '\u{1F46C}', // men holding hands
  '\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F469}', // woman + woman with heart
  '\u{1F468}\u200D\u2764\uFE0F\u200D\u{1F468}', // man + man with heart
  '\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F469}', // woman + woman kiss
  '\u{1F468}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F468}', // man + man kiss
  '\u{1F9D1}\u200D\u2764\uFE0F\u200D\u{1F9D1}', // person + person with heart
  '\u{1F9D1}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F9D1}', // person + person kiss
  '\u{1F9D1}\u200D\u{1F91D}\u200D\u{1F9D1}', // people holding hands

  // Families (all parent/child combinations)
  '\u{1F46A}', // family
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F466}', // man, woman, boy
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', // man, woman, girl
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}', // man, woman, girl, boy
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F466}\u200D\u{1F466}', // man, woman, boy, boy
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F467}', // man, woman, girl, girl
  '\u{1F468}\u200D\u{1F468}\u200D\u{1F466}', // man, man, boy
  '\u{1F468}\u200D\u{1F468}\u200D\u{1F467}', // man, man, girl
  '\u{1F468}\u200D\u{1F468}\u200D\u{1F467}\u200D\u{1F466}', // man, man, girl, boy
  '\u{1F468}\u200D\u{1F468}\u200D\u{1F466}\u200D\u{1F466}', // man, man, boy, boy
  '\u{1F468}\u200D\u{1F468}\u200D\u{1F467}\u200D\u{1F467}', // man, man, girl, girl
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F466}', // woman, woman, boy
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}', // woman, woman, girl
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}', // woman, woman, girl, boy
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F466}\u200D\u{1F466}', // woman, woman, boy, boy
  '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F467}', // woman, woman, girl, girl
  '\u{1F468}\u200D\u{1F466}', // man, boy
  '\u{1F468}\u200D\u{1F467}', // man, girl
  '\u{1F468}\u200D\u{1F467}\u200D\u{1F466}', // man, girl, boy
  '\u{1F468}\u200D\u{1F466}\u200D\u{1F466}', // man, boy, boy
  '\u{1F468}\u200D\u{1F467}\u200D\u{1F467}', // man, girl, girl
  '\u{1F469}\u200D\u{1F466}', // woman, boy
  '\u{1F469}\u200D\u{1F467}', // woman, girl
  '\u{1F469}\u200D\u{1F467}\u200D\u{1F466}', // woman, girl, boy
  '\u{1F469}\u200D\u{1F466}\u200D\u{1F466}', // woman, boy, boy
  '\u{1F469}\u200D\u{1F467}\u200D\u{1F467}', // woman, girl, girl
];

const BLOCKED_SET = new Set(BLOCKED.filter(Boolean));
// Match variants too: skin-tone modifiers and optional variation selectors are
// removed before checking, so 👨🏽‍❤️‍👨🏿 is caught by the 👨‍❤️‍👨 entry.
function forBlockMatch(str) {
  return String(str)
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
}
const BLOCKED_NORM = new Set(Array.from(BLOCKED_SET, forBlockMatch));

const VS16 = 0xfe0f;
const VS15 = 0xfe0e;
const ZWJ = 0x200d;
const KEYCAP = 0x20e3;
const SKIN_MIN = 0x1f3fb;
const SKIN_MAX = 0x1f3ff;
const RI_MIN = 0x1f1e6;
const RI_MAX = 0x1f1ff;
const TAG_MIN = 0xe0020;
const TAG_MAX = 0xe007f;

function isKeycapBase(cp) {
  return (cp >= 0x30 && cp <= 0x39) || cp === 0x23 || cp === 0x2a; // 0-9 # *
}

// Returns { ok:true, emoji } for a clean single emoji sequence, or
// { ok:false, reason } describing why it was rejected.
function validateEmoji(raw) {
  const trimmed = String(raw == null ? '' : raw).trim();
  if (!trimmed) return { ok: false, reason: 'Type an emoji first.' };
  // Guard against absurdly long input (some ZWJ family sequences are long; 40
  // code units is generous).
  if (trimmed.length > 40) return { ok: false, reason: 'That is too long — send one emoji.' };
  // No ASCII letters/words, no URLs.
  if (/[A-Za-z]/.test(trimmed)) return { ok: false, reason: 'Only emoji are allowed, not text.' };

  // Exactly one user-perceived character. This rejects strings like "🦄🦄" while
  // still allowing single graphemes that are built from several code points
  // (ZWJ families, flags, skin-tone and keycap sequences).
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    if (Array.from(seg.segment(trimmed)).length !== 1) {
      return { ok: false, reason: 'Send exactly one emoji.' };
    }
  }

  const cps = Array.from(trimmed);
  let pictographs = 0;
  let regional = 0;
  let hanKeycap = false;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i].codePointAt(0);
    if (/\p{Extended_Pictographic}/u.test(cps[i])) { pictographs++; continue; }
    if (cp === ZWJ || cp === VS16 || cp === VS15) continue;
    if (cp >= SKIN_MIN && cp <= SKIN_MAX) continue;
    if (cp >= RI_MIN && cp <= RI_MAX) { regional++; continue; } // regional indicators (flags)
    if (cp >= TAG_MIN && cp <= TAG_MAX) continue; // tag sequences (subdivision flags)
    if (cp === KEYCAP) { hanKeycap = true; continue; }
    if (isKeycapBase(cp)) continue;
    return { ok: false, reason: 'That is not a single emoji.' };
  }
  if (pictographs === 0 && regional === 0 && !hanKeycap) return { ok: false, reason: 'That is not an emoji.' };
  if (pictographs > 12) return { ok: false, reason: 'Send a single emoji, not a string of them.' };

  const normalised = forBlockMatch(trimmed);
  for (const bad of BLOCKED_NORM) {
    if (normalised.includes(bad)) return { ok: false, reason: 'That emoji is not allowed.' };
  }
  return { ok: true, emoji: trimmed };
}

module.exports = { validateEmoji, BLOCKED: BLOCKED_SET };
