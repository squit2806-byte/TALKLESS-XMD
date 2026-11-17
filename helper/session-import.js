// ============================================================
//   helper/session-import.js
//   Turns a pasted session ID into a usable XMD session folder.
//   Shared by the Telegram /session command and by tests.
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { loadJSON, saveJSON, ensureDir } = require('./function');
const parser = require('./sessionId');

/**
 * @param {string} rawInput  the pasted session ID
 * @param {number|string} userId  Telegram user that owns the pair
 * @returns {{ok: boolean, stage?: string, reason?: string, phone?: string, format?: string, missing?: string[], sessionPath?: string}}
 */
function importSessionId(rawInput, userId) {
  const decoded = parser.decodeSessionString(String(rawInput || ''));
  if (!decoded.ok) return { ok: false, stage: 'parse', reason: decoded.reason };

  const creds = decoded.creds && decoded.creds.creds ? decoded.creds.creds : decoded.creds;
  const phone = parser.phoneFromCreds(creds);
  if (!phone) return { ok: false, stage: 'phone', reason: 'creds.me.id is missing' };

  const missing = parser.missingCredFields(creds);
  const sessionPath = `./database/sessions/${phone}`;

  try {
    ensureDir('./database/sessions');
    fs.mkdirSync(sessionPath, { recursive: true });
    // Baileys' useMultiFileAuthState only needs creds.json to start with.
    fs.writeFileSync(path.join(sessionPath, 'creds.json'), JSON.stringify(creds, null, 2));

    const sessions = loadJSON('./database/paired.json', []);
    const known = sessions.find((session) => session.number === phone);
    if (known) {
      known.active = true;
      known.userId = userId;
    } else {
      sessions.push({ number: phone, userId, active: true, createdAt: Date.now() });
    }
    saveJSON('./database/paired.json', sessions);
  } catch (error) {
    return { ok: false, stage: 'storage', reason: error.message };
  }

  return { ok: true, phone, format: decoded.format, missing, sessionPath };
}

module.exports = { importSessionId };
