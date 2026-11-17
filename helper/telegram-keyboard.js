// ============================================================
//   helper/telegram-keyboard.js
//
//   Keyboard layout ported from TALKLESS ULTRA (the build that
//   shipped with the Neon database): a persistent reply keyboard
//   with coloured buttons — Telegram colours a reply-keyboard
//   button through its `style` field ('primary' | 'danger').
//
//   Everything is exported twice: the styled version and a plain
//   fallback. Telegram rejects unknown fields on older Bot API
//   deployments, so index.js retries with the plain keyboard
//   instead of losing /start.
// ============================================================
'use strict';

// Mathematically-bold uppercase, the way the ULTRA keyboard was drawn.
// Kept short so each label stays under Telegram's 64-byte button limit.
const BUTTONS = {
  pair:    { label: '🔗 𝑷𝑨𝑰𝑹 𝑿𝑴𝑫',        plain: '🔗 PAIR XMD',      style: 'primary' },
  paste:   { label: '💾 𝑺𝑬𝑺𝑺𝑰𝑶𝑵 𝑰𝑫',      plain: '💾 SESSION ID',    style: 'primary' },
  list:    { label: '📋 𝑳𝑰𝑺𝑻 𝑷𝑨𝑰𝑹𝑬𝑫',    plain: '📋 LIST PAIRED',   style: 'primary' },
  profile: { label: '👤 𝑴𝒀 𝑷𝑹𝑶𝑭𝑰𝑳𝑬',     plain: '👤 MY PROFILE',    style: 'primary' },
  del:     { label: '🗑️ 𝑫𝑬𝑳 𝑷𝑨𝑰𝑹',       plain: '🗑️ DEL PAIR',      style: 'danger'  },
  menu:    { label: '⚙️ 𝑴𝑬𝑵𝑼',            plain: '⚙️ MENU',          style: 'primary' }
};

const LAYOUT = [
  ['pair', 'del'],
  ['list', 'profile'],
  ['paste', 'menu']
];

/** Build the reply keyboard. `styled: false` drops the colour field. */
function replyKeyboard({ styled = true } = {}) {
  return {
    keyboard: LAYOUT.map((row) => row.map((key) => {
      const button = BUTTONS[key];
      return styled
        ? { text: button.label, style: button.style }
        : { text: button.plain };
    })),
    resize_keyboard: true,
    is_persistent: true
  };
}

/** Inline choice shown when the PAIR button is tapped. */
function pairChoiceInline() {
  return {
    inline_keyboard: [
      [
        { text: '📲 Pair directly', callback_data: 'kb_pair_direct' },
        { text: '🆔 Paste session ID', callback_data: 'kb_pair_paste' }
      ],
      [{ text: '📖 How pairing works', callback_data: 'kb_pair_help' }]
    ]
  };
}

/** One-tap delete rows for the caller's own sessions. */
function sessionsInline(sessions = []) {
  const rows = sessions.slice(0, 20).map((session) => ([{
    text: `🗑️ ${session.number}`,
    callback_data: `kb_del:${session.number}`
  }]));
  rows.push([{ text: '⬅️ Back', callback_data: 'kb_back' }]);
  return { inline_keyboard: rows };
}

// Plain-ASCII equivalents used for matching, since the fancy glyphs never
// compare equal to ordinary letters.
const ASCII_MAP = [
  ['PAIR XMD', 'pair'],
  ['PAIR TALKLESS XMD', 'pair'],
  ['SESSION ID', 'paste'],
  ['PASTE SESSION ID', 'paste'],
  ['LIST PAIRED', 'list'],
  ['LIST SESSIONS', 'list'],
  ['MY PROFILE', 'profile'],
  ['DEL PAIR', 'del'],
  ['DELETE PAIR', 'del'],
  ['MENU', 'menu']
];

/**
 * Maps any button (fancy or plain, with or without emoji) to its action key.
 * @returns {string|null}
 */
function buttonAction(text) {
  const raw = String(text || '');
  for (const key of Object.keys(BUTTONS)) {
    if (raw === BUTTONS[key].label || raw === BUTTONS[key].plain) return key;
  }
  const ascii = raw.replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!ascii) return null;
  for (const [needle, key] of ASCII_MAP) {
    if (ascii === needle || ascii.endsWith(needle) || ascii.includes(needle)) return key;
  }
  return null;
}

module.exports = { BUTTONS, replyKeyboard, pairChoiceInline, sessionsInline, buttonAction };
