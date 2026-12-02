const http = require('http');
http.createServer((req, res) => res.end('OK')).listen(Number(process.env.PORT) || 10000, '0.0.0.0');
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const NodeCache = require('node-cache');
const { loadJSON, saveJSON, ensureDir, runtime, isSessionLinked } = require('./helper/function');
const { validatePhoneNumber, formatPairingCode } = require('./helper/generate');
const { replyKeyboard, pairChoiceInline, sessionsInline, buttonAction } = require('./helper/telegram-keyboard');
const { logTelegram, logBanner, logSystem, logRainbow, colors } = require('./helper/logger');
const config = require('./settings');

// Keep the bot alive on stray network / API errors instead of crashing
process.on('unhandledRejection', (reason) => console.error('[TALKLESS XMD] Unhandled rejection:', reason && reason.message ? reason.message : reason));
process.on('uncaughtException', (err) => console.error('[TALKLESS XMD] Uncaught exception:', err && err.message ? err.message : err));

// ==================== ENTRY-POINT CHECK ====================
// Either channel is enough to run: a Telegram token, or the website database
// (NEON_DATABASE_URL). Only when both are missing is there nothing to serve.
const telegramToken = String(config.telegramToken || '').trim();
const telegramConfigured = telegramToken.length > 0;
const websiteConfigured = Boolean(String(process.env.NEON_DATABASE_URL || config.neonDatabaseUrl || '').trim());

if (!telegramConfigured && !websiteConfigured) {
  console.error(colors.error('\n❌ [ TALKLESS XMD ] Nothing to run with.'));
  console.error(colors.error('   Set TELEGRAM_BOT_TOKEN (Telegram control) or NEON_DATABASE_URL (website pairing).'));
  console.error(colors.error('   At least one of them must be present.\n'));
  process.exit(1);
}

/**
 * Telegram is optional. When no token is configured we still register every
 * handler (so the module graph and the menus stay identical) but nothing is
 * polled and every send is a no-op — the website/Neon side keeps working.
 */
function createOfflineTelegram() {
  const done = () => Promise.resolve({ message_id: 0 });
  const skip = () => {};
  const offline = {
    __offline: true,
    on: skip,
    onText: skip,
    onReply: skip,
    removeTextListener: skip,
    sendMessage: done,
    sendPhoto: done,
    sendDocument: done,
    sendAudio: done,
    sendVideo: done,
    answerCallbackQuery: done,
    editMessageReplyMarkup: done,
    setMyCommands: done,
    deleteMessage: done,
    getMe: () => Promise.resolve({ username: 'TALKLESS_XMD' }),
    stopPolling: done,
  };
  return offline;
}

const bot = telegramConfigured
  ? new TelegramBot(telegramToken, { polling: true })
  : createOfflineTelegram();
const telegramStartedAt = Date.now();
const pairingCodes = new NodeCache({ stdTTL: 180, checkperiod: 30 });
const subscriberFile = './database/telegram_subscribers.json';
const pendingBroadcasts = new Map();

ensureDir('./database');
ensureDir('./database/sessions');

const premiumUsers = loadJSON('./database/premium.json', []);
const pairingSessions = loadJSON('./database/paired.json', []);
const settings = loadJSON('./database/settings.json', { 
  premiumOnly: false,
  publicMode: true,
  selfMode: false
});

const saveData = () => {
  saveJSON('./database/premium.json', premiumUsers);
  saveJSON('./database/paired.json', pairingSessions);
  saveJSON('./database/settings.json', settings);
};

const isOwner = (userId) => userId === config.telegramOwner;
const isPremium = (userId) => premiumUsers.includes(userId) || isOwner(userId);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const ownerLink = () => `<a href="tg://user?id=${config.telegramOwner}">${escapeHtml(config.owner)}</a>`;
const loadTelegramSubscribers = () => {
  const raw = loadJSON(subscriberFile, []);
  return Array.isArray(raw) ? [...new Set(raw.map(String).filter((id) => /^[1-9]\d{0,19}$/.test(id)))].sort() : [];
};
const saveTelegramSubscribers = (ids) => saveJSON(subscriberFile, [...new Set(ids.map(String))].sort());
const subscribeTelegramUser = (userId) => {
  const id = String(userId);
  const current = loadTelegramSubscribers();
  if (current.includes(id)) return false;
  current.push(id);
  saveTelegramSubscribers(current);
  return true;
};
const unsubscribeTelegramUser = (userId) => {
  const id = String(userId);
  const current = loadTelegramSubscribers();
  const next = current.filter((entry) => entry !== id);
  if (next.length === current.length) return false;
  saveTelegramSubscribers(next);
  return true;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pairingHelpText = (number) =>
  `📱 <b>Link +${number}</b>\n` +
  `WhatsApp → Linked devices → Link a device → Link with phone number instead.\n` +
  `Enter the temporary code there. Keep it private.`;

bot.on('polling_error', (err) => {
  console.error('[TALKLESS XMD] Telegram polling error:', err.code || '', err.message);
});

const telegramRuntime = () => {
  const seconds = Math.floor((Date.now() - telegramStartedAt) / 1000);
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return `${d ? `${d} day${d === 1 ? '' : 's'}, ` : ''}${h ? `${h} hour${h === 1 ? '' : 's'}, ` : ''}${m ? `${m} minute${m === 1 ? '' : 's'}` : 'less than a minute'}`;
};
const telegramMenu = () => `┏━━ <b>TALKLESS XMD</b> ━━
┃ 🟢 ONLINE  •  ⏱ ${telegramRuntime()}
┗━━━━━━━━━━━━━━━━━━
<b>GENERAL</b>
/menu
/help
/ping
/alive
/owner
/myid
/start
 <b>WHATSAPP</b>
 /pair <code>2547XXXXXXXX</code>
 /session <code>TALKLESS!…</code>
 /cancel
 /listsessions
 /delpair <code>number</code>
 /waids
 /webstatus
<b>WhatsApp ID tools</b> (run in WhatsApp)
.jid  •  .chatid  •  .msgid  •  .channelid
<b>ANNOUNCEMENTS</b>
/subscribe
/unsubscribe
<b>OWNER</b>
/listpaired
/addprem <code>user_id</code>
/delprem <code>user_id</code>
/premium <code>on|off</code>
/public <code>on|off</code>
/self <code>on|off</code>
/broadcast <code>message</code>
/broadcast_confirm <code>code</code>
/broadcast_cancel <code>code</code>`;
const telegramMenuButtons = { reply_markup: { inline_keyboard: [[
  { text: '🏓 Ping', callback_data: 'tg_ping' },
  { text: '⏱ Uptime', callback_data: 'tg_uptime' }
]] } };
bot.onText(/^\/?menu(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, telegramMenu(), { parse_mode: 'HTML', ...telegramMenuButtons })
);
bot.onText(/^\/?ping(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, `🏓 <b>PONG</b>  •  🟢 ONLINE\n⏱ ${telegramRuntime()}`, { parse_mode: 'HTML' })
);
bot.onText(/^\/?alive(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, `🟢 <b>TALKLESS XMD</b>\n⏱ ${telegramRuntime()}`, { parse_mode: 'HTML' })
);
bot.onText(/^\/?waids(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, '🆔 WhatsApp ID tools\nRun these in the linked WhatsApp chat or group: .jid, .chatid, .msgid, .channelid')
);
bot.onText(/^\/?owner(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, `👑 <b>OWNER</b>\n${ownerLink()}`, { parse_mode: 'HTML' })
);
bot.onText(/^\/start(?:@\w+)?$/i, async (msg) => {
  const chatId = msg.chat.id;
  const welcomeText =
    `✨ <b>TALKLESS XMD</b> is online.\nChoose an action below.\n\n` +
    `Tap <b>🔗 PAIR XMD</b> to link a number, or use the menu for everything else.`;
  try {
    await sendKeyboard(chatId, welcomeText);
  } catch (error) {
    console.error('Error sending start message:', error.message);
  }
});

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;
  
  // Log telegram message with beautiful console
  if (text) {
    logTelegram({
      userId: userId,
      username: msg.from.username,
      firstName: msg.from.first_name || 'Unknown',
      action: msg.chat.type === 'private' ? 'Direct Message' : `Group: ${msg.chat.title || 'Unknown'}`,
      message: text,
      messageType: 'text'
    });
  }
  
  if (!text || text.startsWith('/')) return;

  // A pending prompt (pair number / session ID) always wins over button matching.
  const queued = takePendingInput(chatId);
  if (queued) {
    if (queued.action === 'pair_phone') return beginPairing(chatId, userId, text);
    if (queued.action === 'pair_session') {
      if (msg.chat.type !== 'private') {
        return bot.sendMessage(chatId, '🔒 Paste session IDs in a private chat with TALKLESS XMD.');
      }
      return acceptSessionId(chatId, userId, text);
    }
  }

  const button = buttonAction(text);
  if (button === 'pair') {
    return bot.sendMessage(chatId,
      '🔗 <b>PAIR TALKLESS XMD</b>\nHow do you want to link?\n\n' +
      '📲 <b>Pair directly</b> — send the WhatsApp number and get the pairing code.\n' +
      '🆔 <b>Paste session ID</b> — paste a session generated on the website.', {
        parse_mode: 'HTML',
        reply_markup: pairChoiceInline()
      });
  }
  if (button === 'paste') {
    setPendingInput(chatId, 'pair_session');
    return bot.sendMessage(chatId,
      '💾 <b>PASTE SESSION ID</b>\nSend the session string (e.g. <code>TALKLESS!eyJ…</code>) ' +
      'or the raw <code>creds.json</code> content.\n\nSend /cancel to abort.', { parse_mode: 'HTML' });
  }
  if (button === 'list') {
    const mine = loadJSON('./database/paired.json', []).filter((session) => session.userId === userId);
    const lines = mine.map((session) => `${session.active ? '🟢' : '⚪'} <code>${session.number}</code>`);
    return bot.sendMessage(chatId, mine.length
      ? `📱 <b>MY SESSIONS · ${mine.length}</b>\n${lines.join('\n')}`
      : '📭 No linked sessions.', { parse_mode: 'HTML' });
  }
  if (button === 'profile') {
    const usernameText = msg.from.username ? `@${msg.from.username}` : '—';
    return bot.sendMessage(chatId,
      `👤 <b>YOUR PROFILE</b>\nID: <code>${userId}</code>\nUser: ${escapeHtml(usernameText)}\n` +
      `Name: ${escapeHtml(msg.from.first_name || 'Unknown')}\n` +
      `Premium: ${isPremium(userId) ? '✅' : '—'}  •  Owner: ${isOwner(userId) ? '✅' : '—'}`,
      { parse_mode: 'HTML' });
  }
  if (button === 'del') {
    const mine = loadJSON('./database/paired.json', [])
      .filter((session) => session.userId === userId || isOwner(userId));
    if (!mine.length) return bot.sendMessage(chatId, '📭 No sessions to delete.');
    return bot.sendMessage(chatId, '🗑️ <b>DELETE A PAIR</b>\nTap the session to remove.', {
      parse_mode: 'HTML', reply_markup: sessionsInline(mine)
    });
  }
  if (button === 'menu') {
    return bot.sendMessage(chatId, telegramMenu(), { parse_mode: 'HTML', ...telegramMenuButtons });
  }

  // Legacy labels kept working for keyboards already saved on users' devices.
  if (text === '📱 Pair') {
    bot.sendMessage(chatId, '📱 <b>Pair WhatsApp</b>\n<code>/pair 2547XXXXXXXX</code>', { parse_mode: 'HTML' });
  }
  else if (text === '📋 My Sessions') {
    const sessions = loadJSON('./database/paired.json', []).filter((session) => session.userId === userId);
    const lines = sessions.map((session) => `${session.active ? '🟢' : '⚪'} <code>${session.number}</code>`);
    bot.sendMessage(chatId, sessions.length ? `📱 <b>MY SESSIONS · ${sessions.length}</b>\n${lines.join('\n')}` : '📭 No linked sessions.', { parse_mode: 'HTML' });
  }
  else if (text === '👤 My ID') {
    const firstName = msg.from.first_name || 'Unknown';
    const usernameText = msg.from.username ? `@${msg.from.username}` : '—';
    const infoText = `👤 <b>YOUR PROFILE</b>\nID: <code>${userId}</code>\nUser: ${escapeHtml(usernameText)}\nName: ${escapeHtml(firstName)}\nPremium: ${isPremium(userId) ? '✅' : '—'}  •  Owner: ${isOwner(userId) ? '✅' : '—'}`;
    bot.sendMessage(chatId, infoText, { parse_mode: 'HTML' });
  }
  
  else if (text === '💎 Premium') {
    const premText = `💎 <b>PREMIUM</b>\nYour status: ${isPremium(userId) ? '✅ Active' : '— Standard'}\nPremium mode: ${settings.premiumOnly ? '🔒 ON' : '🔓 OFF'}\nOwner: ${ownerLink()}`;
    bot.sendMessage(chatId, premText, { parse_mode: 'HTML' });
  }
  
  else if (text === '⚙️ Owner Menu') {
    if (!isOwner(userId)) {
      return bot.sendMessage(chatId, '❌ This menu is owner only!');
    }
    
    // Reload data to show current counts
    const currentPremium = loadJSON('./database/premium.json', []);
    const currentSessions = loadJSON('./database/paired.json', []);
    const currentSettings = loadJSON('./database/settings.json', { premiumOnly: false });
    
    const ownerText = `👑 <b>OWNER</b>\nPremium: ${currentPremium.length}  •  Sessions: ${currentSessions.length}\nPremium mode: ${currentSettings.premiumOnly ? 'ON' : 'OFF'}\n\n/addprem <code>user_id</code>\n/delprem <code>user_id</code>\n/listpaired\n/premium <code>on|off</code>\n/public <code>on|off</code>\n/self <code>on|off</code>\n/broadcast <code>message</code>`;
    bot.sendMessage(chatId, ownerText, { parse_mode: 'HTML' });
  }
  
  else if (text === '📋 Menu') {
    bot.sendMessage(chatId, telegramMenu(), { parse_mode: 'HTML', ...telegramMenuButtons });
  }
  else if (text === '📣 Subscribe') {
    if (msg.chat.type !== 'private') return bot.sendMessage(chatId, '🔒 Subscribe in a private chat with the bot.');
    const added = subscribeTelegramUser(userId);
    bot.sendMessage(chatId, added ? '✅ Subscribed.' : 'ℹ️ Already subscribed.');
  }
  else if (text === '🔕 Unsubscribe') {
    if (msg.chat.type !== 'private') return bot.sendMessage(chatId, '🔒 Unsubscribe in a private chat with the bot.');
    const removed = unsubscribeTelegramUser(userId);
    bot.sendMessage(chatId, removed ? '🔕 Unsubscribed.' : 'ℹ️ Not subscribed.');
  }
  else if (text === '👑 Owner') {
    bot.sendMessage(chatId, `👑 <b>OWNER</b>\n${ownerLink()}`, { parse_mode: 'HTML' });
  }
});

bot.onText(/^\/subscribe(?:@\w+)?$/i, (msg) => {
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, '🔒 Subscribe in a private chat with the bot.');
  const added = subscribeTelegramUser(msg.from.id);
  return bot.sendMessage(msg.chat.id, added ? '✅ Subscribed.' : 'ℹ️ Already subscribed.');
});
bot.onText(/^\/unsubscribe(?:@\w+)?$/i, (msg) => {
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, '🔒 Unsubscribe in a private chat with the bot.');
  const removed = unsubscribeTelegramUser(msg.from.id);
  return bot.sendMessage(msg.chat.id, removed ? '🔕 Unsubscribed.' : 'ℹ️ Not subscribed.');
});
bot.onText(/^\/broadcast(?:@\w+)?(?:\s+([\s\S]*))?$/i, (msg, match) => {
  if (!isOwner(msg.from.id)) return bot.sendMessage(msg.chat.id, '🔒 Owner only.');
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, '🔒 Run broadcasts from a private chat with the bot.');
  const text = String(match[1] || '').trim();
  if (!text) return bot.sendMessage(msg.chat.id, '📣 Use: /broadcast <message>');
  if (text.length > 3800) return bot.sendMessage(msg.chat.id, '❌ Keep the announcement under 3,800 characters.');
  const recipients = loadTelegramSubscribers();
  if (!recipients.length) return bot.sendMessage(msg.chat.id, '📭 No subscribers.');
  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  const announcement = `📣 TALKLESS XMD UPDATE\n\n${text}\n\n— TALKLESS XMD`;
  pendingBroadcasts.set(String(msg.from.id), { code, text, announcement, recipients, expiresAt: Date.now() + 10 * 60 * 1000 });
  return bot.sendMessage(msg.chat.id,
    `📣 <b>PREVIEW</b>\n\n${escapeHtml(announcement)}\n\n👥 ${recipients.length} recipients  •  ⏳ 10 min\n✅ /broadcast_confirm <code>${code}</code>\n✖️ /broadcast_cancel <code>${code}</code>`, { parse_mode: 'HTML' });
});
bot.onText(/^\/broadcast_cancel(?:@\w+)?(?:\s+([A-F0-9]{6}))?$/i, (msg, match) => {
  if (!isOwner(msg.from.id)) return bot.sendMessage(msg.chat.id, '🔒 Owner only.');
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, '🔒 Cancel broadcasts in a private chat.');
  const key = String(msg.from.id);
  const pending = pendingBroadcasts.get(key);
  if (!pending || (match[1] && pending.code !== match[1].toUpperCase())) return bot.sendMessage(msg.chat.id, 'ℹ️ No matching preview.');
  pendingBroadcasts.delete(key);
  return bot.sendMessage(msg.chat.id, '🗑️ Broadcast cancelled. Nothing was sent.');
});
bot.onText(/^\/broadcast_confirm(?:@\w+)?(?:\s+([A-F0-9]{6}))?$/i, async (msg, match) => {
  if (!isOwner(msg.from.id)) return bot.sendMessage(msg.chat.id, '🔒 Owner only.');
  if (msg.chat.type !== 'private') return bot.sendMessage(msg.chat.id, '🔒 Confirm broadcasts in a private chat.');
  const key = String(msg.from.id);
  const pending = pendingBroadcasts.get(key);
  if (!pending || !match[1] || pending.code !== match[1].toUpperCase()) return bot.sendMessage(msg.chat.id, '❌ Invalid confirmation code.');
  if (Date.now() > pending.expiresAt) {
    pendingBroadcasts.delete(key);
    return bot.sendMessage(msg.chat.id, '⌛ Preview expired.');
  }
  const currentRecipients = loadTelegramSubscribers();
  if (JSON.stringify(currentRecipients) !== JSON.stringify(pending.recipients)) {
    pendingBroadcasts.delete(key);
    return bot.sendMessage(msg.chat.id, 'ℹ️ Subscriber list changed. Create a new preview.');
  }
  pendingBroadcasts.delete(key);
  let sent = 0, failed = 0, skipped = 0;
  for (const recipient of pending.recipients) {
    if (!loadTelegramSubscribers().includes(recipient)) { skipped++; continue; }
    try {
      await bot.sendMessage(Number(recipient), pending.announcement, { disable_web_page_preview: true });
      sent++;
    } catch (error) {
      const retryAfter = Number(error?.response?.body?.parameters?.retry_after || 0);
      if (retryAfter > 0 && retryAfter <= 30) {
        await wait((retryAfter + 1) * 1000);
        try { await bot.sendMessage(Number(recipient), pending.announcement, { disable_web_page_preview: true }); sent++; }
        catch (retryError) { failed++; console.error('[Telegram broadcast] retry failed:', retryError.message); }
      } else {
        failed++;
        console.error('[Telegram broadcast] delivery failed:', error.message);
      }
    }
    await wait(40); // stay within Telegram's broadcast rate limits
  }
  return bot.sendMessage(msg.chat.id, `✅ <b>BROADCAST COMPLETE</b>\nSent: ${sent}  •  Failed: ${failed}  •  Skipped: ${skipped}`, { parse_mode: 'HTML' });
});

bot.onText(/\/myid/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = `👤 <b>YOUR PROFILE</b>\nID: <code>${userId}</code>\nUser: ${escapeHtml(msg.from.username ? '@' + msg.from.username : '—')}\nName: ${escapeHtml(msg.from.first_name || '—')}\nPremium: ${isPremium(userId) ? '✅' : '—'}  •  Owner: ${isOwner(userId) ? '✅' : '—'}`;
  bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
});

// ==================== SHARED PAIRING / SESSION / DELETE FLOWS ====================
// Consumed by both the slash commands and the reply-keyboard buttons so the two
// paths can never drift apart.
const INPUT_TTL_MS = 10 * 60 * 1000;
const inputQueue = new Map(); // chatId -> { action: 'pair_phone' | 'pair_session', at }

const setPendingInput = (chatId, action) => inputQueue.set(chatId, { action, at: Date.now() });
const cancelPendingInput = (chatId) => inputQueue.delete(chatId);
const takePendingInput = (chatId) => {
  const entry = inputQueue.get(chatId);
  if (!entry) return null;
  inputQueue.delete(chatId);
  return Date.now() - entry.at > INPUT_TTL_MS ? null : entry;
};

/** Sends the coloured reply keyboard, falling back to a plain one if Telegram
 *  rejects the styling fields (older Bot API deployments). */
async function sendKeyboard(chatId, text, extra = {}) {
  const options = { parse_mode: 'HTML', ...extra };
  try {
    return await bot.sendMessage(chatId, text, { ...options, reply_markup: replyKeyboard({ styled: true }) });
  } catch (error) {
    console.warn('[Telegram] styled keyboard rejected, using plain buttons:', error.message);
    return bot.sendMessage(chatId, text, { ...options, reply_markup: replyKeyboard({ styled: false }) });
  }
}

async function beginPairing(chatId, userId, rawNumber) {
  const validNumber = validatePhoneNumber(String(rawNumber || ''));
  if (!validNumber) {
    return bot.sendMessage(chatId,
      '❌ Invalid number. Use country code, digits only.\n<code>2547XXXXXXXX</code>', { parse_mode: 'HTML' });
  }

  const currentSessions = loadJSON('./database/paired.json', []);
  const existingSession = currentSessions.find((session) => session.number === validNumber);
  const hasLiveSession = isSessionLinked(validNumber);

  if (existingSession && existingSession.active && hasLiveSession) {
    return bot.sendMessage(chatId, '⚠️ This number is already paired!');
  }
  // Half-finished pairing (no credentials on disk): clear it so a fresh code works
  if (existingSession && !hasLiveSession) {
    saveJSON('./database/paired.json', currentSessions.filter((session) => session.number !== validNumber));
  }

  await bot.sendMessage(chatId, `⏳ Generating pairing code for +${validNumber}…`);

  try {
    const code = await require('./whatsapp').requestPairingCode(validNumber, userId);
    const formattedCode = formatPairingCode(code);
    if (!formattedCode) {
      throw new Error('WhatsApp returned an invalid pairing code. Update Baileys and try again.');
    }
    pairingCodes.set(validNumber, { code: formattedCode, userId, chatId }, 180);

    return bot.sendMessage(chatId,
      `📱 <b>PAIRING CODE</b> · +${validNumber}\nTap to copy: <code>${formattedCode}</code>\n\n` +
      `WhatsApp → Linked devices → Link a device → Link with phone number instead.\n⏳ Temporary. Keep it private.`, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Continue', callback_data: `pair_link:${validNumber}` },
              { text: '⏳ Later', callback_data: `pair_later:${validNumber}` }
            ],
            [{ text: '📖 Steps', callback_data: `pair_help:${validNumber}` }]
          ]
        }
      });
  } catch (error) {
    console.error('Pairing error:', error.message);
    return bot.sendMessage(chatId, '❌ Could not generate a pairing code. Check the number and try again.');
  }
}

async function acceptSessionId(chatId, userId, rawInput) {
  let result;
  try {
    result = require('./helper/session-import').importSessionId(rawInput, userId);
  } catch (error) {
    return bot.sendMessage(chatId, `❌ Session import unavailable: ${error.message}`);
  }

  if (!result.ok) {
    if (result.stage === 'parse') {
      return bot.sendMessage(chatId,
        `❌ That is not a usable session ID (<code>${escapeHtml(result.reason)}</code>).\n` +
        `Paste the exact string from the pairing site.`, { parse_mode: 'HTML' });
    }
    if (result.stage === 'phone') {
      return bot.sendMessage(chatId, '❌ This session ID has no linked WhatsApp number (creds.me.id is missing).');
    }
    return bot.sendMessage(chatId, `❌ Could not save the session: ${result.reason}`);
  }

  await bot.sendMessage(chatId,
    `✅ <b>SESSION ID ACCEPTED</b>\n📱 +${result.phone}\nFormat: <code>${escapeHtml(result.format)}</code>` +
    (result.missing.length ? `\n⚠️ Missing fields: <code>${escapeHtml(result.missing.join(', '))}</code>` : '') +
    `\n⏳ Connecting…`, { parse_mode: 'HTML' });

  try {
    await require('./whatsapp').connectToWhatsApp(result.phone, userId, { justPaired: true });
  } catch (error) {
    bot.sendMessage(chatId, `❌ Connection failed: ${error.message}`);
  }
}

async function removePair(chatId, userId, phoneNumber) {
  const validNumber = validatePhoneNumber(String(phoneNumber || ''));
  if (!validNumber) return bot.sendMessage(chatId, '❌ Invalid phone number!');

  const currentSessions = loadJSON('./database/paired.json', []);
  const sessionIndex = currentSessions.findIndex((session) =>
    session.number === validNumber && (session.userId === userId || isOwner(userId)));

  if (sessionIndex === -1) return bot.sendMessage(chatId, '❌ Session not found or no permission!');

  try {
    await require('./whatsapp').removeSession(validNumber);
  } catch (error) {
    console.error('removeSession error:', error.message);
  }

  const sessionPath = `./database/sessions/${validNumber}`;
  if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });

  currentSessions.splice(sessionIndex, 1);
  saveJSON('./database/paired.json', currentSessions);

  return bot.sendMessage(chatId, `✅ Session deleted: <code>${validNumber}</code>`, { parse_mode: 'HTML' });
}

// ==================== SLASH COMMANDS ====================

bot.onText(/^\/?pair(?:@\w+)?(?:\s+(.+))?$/i, async (msg, match) => {
  const chatId = msg.chat.id;
  if (msg.chat.type !== 'private') return bot.sendMessage(chatId, '🔒 Pair in a private chat with TALKLESS XMD.');

  const phoneNumber = String(match[1] || '').trim();
  if (!phoneNumber) {
    // No number yet: offer the same choice the reply-keyboard button gives.
    return bot.sendMessage(chatId,
      '📱 <b>PAIR TALKLESS XMD</b>\nHow do you want to link this number?', {
        parse_mode: 'HTML',
        reply_markup: pairChoiceInline()
      });
  }

  return beginPairing(chatId, msg.from.id, phoneNumber);
});

bot.onText(/^\/cancel(?:@\w+)?$/i, (msg) => {
  cancelPendingInput(msg.chat.id);
  return bot.sendMessage(msg.chat.id, '✅ Cancelled.');
});

// The buttons only acknowledge the user's choice and show the WhatsApp steps;
// the actual device link is completed by the user inside WhatsApp.
bot.on('callback_query', async (query) => {
  // ── Reply-keyboard flow (pair choice / delete picker) ──
  const data = String(query.data || '');
  if (data.startsWith('kb_')) {
    const chatId = query.message?.chat?.id;
    const userId = query.from.id;
    const answer = (text) => bot.answerCallbackQuery(query.id, { text }).catch(() => {});

    if (data === 'kb_pair_direct') {
      await answer('Send the number next.');
      setPendingInput(chatId, 'pair_phone');
      return bot.sendMessage(chatId,
        '📲 <b>PAIR DIRECTLY</b>\nSend the WhatsApp number with country code:\n<code>2547XXXXXXXX</code>\n\nSend /cancel to abort.',
        { parse_mode: 'HTML' });
    }
    if (data === 'kb_pair_paste') {
      await answer('Paste the session ID next.');
      setPendingInput(chatId, 'pair_session');
      return bot.sendMessage(chatId,
        '🆔 <b>PASTE SESSION ID</b>\nSend the session string (e.g. <code>TALKLESS!eyJ…</code>) ' +
        'or the raw <code>creds.json</code> content.\n\nSend /cancel to abort.', { parse_mode: 'HTML' });
    }
    if (data === 'kb_pair_help') {
      await answer();
      return bot.sendMessage(chatId,
        '📖 <b>HOW PAIRING WORKS</b>\n\n' +
        '1️⃣ Open WhatsApp → Linked devices → Link a device.\n' +
        '2️⃣ Choose <b>Link with phone number instead</b>.\n' +
        '3️⃣ Send the number here and type the code WhatsApp asks for.\n\n' +
        `The code is always <code>${escapeHtml(config.pairingCode)}</code>.\n` +
        'Already have a session from the website? Use 🆔 Paste session ID instead.',
        { parse_mode: 'HTML' });
    }
    if (data === 'kb_back') {
      await answer();
      return bot.sendMessage(chatId, telegramMenu(), { parse_mode: 'HTML', ...telegramMenuButtons });
    }
    if (data.startsWith('kb_del:')) {
      const number = data.slice('kb_del:'.length);
      await answer(`Deleting ${number}…`);
      return removePair(chatId, userId, number);
    }
  }

  if (['ping_uptime', 'tg_ping', 'tg_uptime'].includes(query.data)) {
    await bot.answerCallbackQuery(query.id, { text: 'TALKLESS XMD is online.' });
    if (query.message) {
      const status = query.data === 'tg_ping' ? `🏓 <b>PONG</b>  •  🟢 ONLINE` : query.data === 'tg_uptime' ? `⏱ <b>UPTIME</b>\n${telegramRuntime()}` : `🏓 <b>PONG</b>  •  🟢 ONLINE\n⏱ ${telegramRuntime()}`;
      await bot.sendMessage(query.message.chat.id, status, { parse_mode: 'HTML' });
    }
    return;
  }
  const match = String(query.data || '').match(/^pair_(link|later|help):([0-9]{10,15})$/);
  if (!match) return;

  const [, action, number] = match;
  const record = pairingCodes.get(number);
  if (query.message?.chat?.type !== 'private' || !record || (record.userId !== query.from.id && !isOwner(query.from.id))) {
    return bot.answerCallbackQuery(query.id, { text: 'Pairing prompt expired or unavailable.', show_alert: true });
  }

  await bot.answerCallbackQuery(query.id, { text: action === 'link' ? 'Continue in WhatsApp.' : 'Saved.' });
  const message = query.message;
  if (!message) return;

  if (action === 'help') {
    return bot.sendMessage(message.chat.id, pairingHelpText(number), { parse_mode: 'HTML' });
  }

  const response = action === 'link'
    ? `✅ <b>READY TO LINK</b>\n${pairingHelpText(number)}`
    : `⏳ <b>PAIRING PAUSED</b>\nKeep the code private. Resume in WhatsApp before it expires.`;
  await bot.sendMessage(message.chat.id, response, { parse_mode: 'HTML' });
  try {
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: message.chat.id, message_id: message.message_id });
  } catch (error) {
    console.error('Pairing prompt update error:', error.message);
  }
});

bot.onText(/\/delpair(?:@\w+)?(?:\s+(.+))?/, async (msg, match) => {
  const chatId = msg.chat.id;
  if (msg.chat.type !== 'private') return bot.sendMessage(chatId, '🔒 Delete a session in a private chat with TALKLESS XMD.');

  const number = String(match[1] || '').trim();
  if (!number) {
    const mine = loadJSON('./database/paired.json', [])
      .filter((session) => session.userId === msg.from.id || isOwner(msg.from.id));
    if (!mine.length) return bot.sendMessage(chatId, '📭 No sessions to delete.');
    return bot.sendMessage(chatId, '🗑️ <b>DELETE A PAIR</b>\nTap the session to remove.', {
      parse_mode: 'HTML', reply_markup: sessionsInline(mine)
    });
  }

  return removePair(chatId, msg.from.id, number);
});

// ==================== SESSION ID IMPORT (pasted sessions) ====================
// Accepts any session ID a pairing site emits (TALKLESS!<base64>, fenced base64,
// raw creds JSON …) using the parser ported from TALKLESS ULTRA.
bot.onText(/^\/session(?:@\w+)?(?:\s+([\s\S]+))?$/i, async (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (msg.chat.type !== 'private') {
    return bot.sendMessage(chatId, '🔒 Send a session ID in a private chat with TALKLESS XMD.');
  }

  const rawInput = String(match[1] || '').trim();
  if (!rawInput) {
    return bot.sendMessage(chatId,
      `🆔 <b>SESSION ID</b>\nUse: <code>/session TALKLESS!eyJ...</code>\n` +
      `Paste the full session ID from the pairing site.`, { parse_mode: 'HTML' });
  }

  return acceptSessionId(chatId, userId, rawInput);
});

// ==================== WEBSITE / NEON STATUS ====================
bot.onText(/^\/webstatus(?:@\w+)?$/i, (msg) => {
  const chatId = msg.chat.id;
  if (!isOwner(msg.from.id)) return bot.sendMessage(chatId, '❌ Owner only!');

  let neon = null;
  try {
    neon = require('./helper/talkless-neon');
  } catch (error) {
    return bot.sendMessage(chatId,
      `🌐 <b>WEBSITE PAIRING</b>\n❌ Neon helper unavailable (${escapeHtml(error.message)}).`, { parse_mode: 'HTML' });
  }

  const status = neon.neonStatus();
  bot.sendMessage(chatId, [
    '🌐 <b>WEBSITE PAIRING (NEON)</b>',
    `Database: ${status.configured ? '✅ configured' : '❌ NEON_DATABASE_URL missing'}`,
    `Connection: ${status.connected ? '✅ connected' : '⚪ not verified yet'}`,
    status.host ? `Host: <code>${escapeHtml(status.host)}</code>` : '',
    `Website: ${escapeHtml(config.websiteUrl || 'not set')}`,
    `Pairing code: <code>${escapeHtml(config.pairingCode || 'WhatsApp default')}</code>`,
    status.lastError ? `Last error: <code>${escapeHtml(status.lastError)}</code>` : ''
  ].filter(Boolean).join('\n'), { parse_mode: 'HTML' });
});

bot.onText(/\/listpaired/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  // Reload sessions from file to get latest data
  const currentSessions = loadJSON('./database/paired.json', []);
  
  if (currentSessions.length === 0) return bot.sendMessage(chatId, '📭 No paired sessions.');
  let text = `📱 <b>ALL SESSIONS · ${currentSessions.length}</b>\n`;
  currentSessions.forEach((session, i) => {
    text += `${i + 1}. <code>${session.number}</code>  ${session.active ? '🟢' : '⚪'}  <code>${session.userId}</code>\n`;
  });
  bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
});

bot.onText(/\/listsessions/, (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  // Reload sessions from file to get latest data
  const currentSessions = loadJSON('./database/paired.json', []);
  const userSessions = currentSessions.filter(s => s.userId === userId);
  
  if (userSessions.length === 0) return bot.sendMessage(chatId, '📭 No linked sessions.');
  let text = `📱 <b>MY SESSIONS · ${userSessions.length}</b>\n`;
  userSessions.forEach((session, i) => {
    text += `${i + 1}. <code>${session.number}</code>  ${session.active ? '🟢' : '⚪'}\n`;
  });
  bot.sendMessage(chatId, text, { parse_mode: 'HTML' });
});

bot.onText(/\/addprem (.+)/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  const targetId = parseInt(match[1]);
  
  if (isNaN(targetId)) {
    return bot.sendMessage(chatId, '❌ Invalid ID. Use /addprem <code>user_id</code>.', { parse_mode: 'HTML' });
  }
  
  if (premiumUsers.includes(targetId)) {
    return bot.sendMessage(chatId, 'ℹ️ Already premium.');
  }
  
  premiumUsers.push(targetId);
  saveData();
  
  bot.sendMessage(chatId, `✅ Premium added: <code>${targetId}</code>`, { parse_mode: 'HTML' });
});

bot.onText(/\/delprem (.+)/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  const targetId = parseInt(match[1]);
  
  if (isNaN(targetId)) {
    return bot.sendMessage(chatId, '❌ Invalid user ID!');
  }
  
  const index = premiumUsers.indexOf(targetId);
  if (index === -1) {
    return bot.sendMessage(chatId, 'ℹ️ User is not premium.');
  }
  
  premiumUsers.splice(index, 1);
  saveData();
  
  bot.sendMessage(chatId, `✅ Premium removed: <code>${targetId}</code>`, { parse_mode: 'HTML' });
});

bot.onText(/\/premium (on|off)/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  const mode = match[1];
  settings.premiumOnly = mode === 'on';
  saveData();
  
  const status = mode === 'on' ? '🔒 ON' : '🔓 OFF';
  logSystem(`Premium Mode: ${status}`, 'success');
  bot.sendMessage(chatId, `✅ Premium mode: ${status}`);
});

bot.onText(/\/public (on|off)/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  const mode = match[1];
  settings.publicMode = mode === 'on';
  settings.selfMode = false;
  saveData();
  
  const status = mode === 'on' ? '🌍 PUBLIC' : '🔒 PRIVATE';
  logSystem(`Public Mode: ${status}`, 'success');
  bot.sendMessage(chatId, `✅ Bot mode: ${status}`);
});

bot.onText(/\/self (on|off)/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  
  if (!isOwner(userId)) {
    return bot.sendMessage(chatId, '❌ Owner only!');
  }
  
  const mode = match[1];
  settings.selfMode = mode === 'on';
  if (mode === 'on') {
    settings.publicMode = false;
  }
  saveData();
  
  const status = mode === 'on' ? '👤 SELF ONLY' : '🌍 PUBLIC';
  logSystem(`Self Mode: ${status}`, 'success');
  bot.sendMessage(chatId, `✅ Bot mode: ${status}`);
});

bot.onText(/^\/help(?:@\w+)?$/i, (msg) =>
  bot.sendMessage(msg.chat.id, telegramMenu(), { parse_mode: 'HTML', ...telegramMenuButtons })
);
bot.setMyCommands([
  { command: 'menu', description: 'Command menu' },
  { command: 'start', description: 'Start the bot' },
  { command: 'pair', description: 'Pair WhatsApp' },
  { command: 'session', description: 'Link with a session ID' },
  { command: 'cancel', description: 'Cancel a pending prompt' },
  { command: 'webstatus', description: 'Owner: website pairing status' },
  { command: 'delpair', description: 'Remove a session' },
  { command: 'listsessions', description: 'Your linked sessions' },
  { command: 'listpaired', description: 'Owner: all sessions' },
  { command: 'addprem', description: 'Owner: add premium user' },
  { command: 'delprem', description: 'Owner: remove premium user' },
  { command: 'premium', description: 'Owner: premium mode' },
  { command: 'public', description: 'Owner: public mode' },
  { command: 'self', description: 'Owner: self mode' },
  { command: 'ping', description: 'Ping and uptime' },
  { command: 'alive', description: 'Bot status' },
  { command: 'owner', description: 'Owner contact' },
  { command: 'myid', description: 'Your Telegram ID' },
  { command: 'waids', description: 'WhatsApp ID lookup commands' },
  { command: 'subscribe', description: 'Subscribe to updates' },
  { command: 'unsubscribe', description: 'Unsubscribe from updates' },
  { command: 'broadcast', description: 'Owner: preview update' },
  { command: 'broadcast_confirm', description: 'Owner: send update' },
  { command: 'broadcast_cancel', description: 'Owner: cancel update' },
  { command: 'help', description: 'Command menu' }
]).catch((e) => console.error('[Telegram] command menu setup:', e.message));
logBanner({ telegram: telegramConfigured, website: websiteConfigured });

if (telegramConfigured) {
  logSystem('Telegram Bot Online', 'success');
} else {
  logSystem('Telegram token missing — running in website-only mode (Neon pairing active).', 'info');
}
if (!websiteConfigured) {
  logSystem('NEON_DATABASE_URL missing — website pairing disabled; Telegram control only.', 'info');
}
logRainbow('   ⳹  System ready — talk less, build more.  ⳹');

// ==================== WEBSITE PAIRING BRIDGES (NEON) ====================
// The Neon connection itself lives in helper/talkless-neon.js and is unchanged
// from TALKLESS ULTRA; only these adapters map it onto XMD's session model.
function startWebsiteBridges() {
  const wa = require('./whatsapp');

  // Used by the pasted-session queue inside talkless-neon.
  global.__startWhatsApp = (phone, _chatId, _pairPhone, uid) =>
    wa.connectToWhatsApp(String(phone), uid || config.telegramOwner, { justPaired: true });

  // startWhatsApp(sessionId, chatId, pairPhone, uid, extra, stateHook) contract
  // expected by helper/web-session-import.js.
  const startWhatsAppAdapter = (phone, chatId, _pairPhone, uid, _extra, stateHook) =>
    wa.connectToWhatsApp(String(phone), uid || chatId || config.telegramOwner, {
      justPaired: true,
      onState: stateHook
    });

  let neon = null;
  try {
    neon = require('./helper/talkless-neon');
  } catch (error) {
    console.warn('[TALKLESS-NEON] disabled (install "pg" to enable):', error.message);
    return;
  }

  // Website pairing requests -> constant pairing code -> write code back.
  neon.startTalklessPairingLoop((phone) => wa.requestPairingCode(phone, config.telegramOwner));
  neon.startSessionSubmissionLoop();

  try {
    require('./helper/web-session-import').startWebSessionImportLoop({
      startWhatsApp: startWhatsAppAdapter,
      ownerChatId: config.telegramOwner
    });
  } catch (error) {
    console.warn('[WEB-IMPORT] disabled:', error.message);
  }
}

setTimeout(async () => {
  logSystem('Loading existing WhatsApp sessions...', 'info');
  const WAConnection = require('./whatsapp');
  await WAConnection.loadExistingSessions();
  startWebsiteBridges();
}, 3000);

module.exports = bot;
