const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const fs = require("fs");
const path = require("path");
const NodeCache = require("node-cache");
const { loadJSON, saveJSON, isSessionLinked } = require("./helper/function");
const { logSystem } = require("./helper/logger");
const config = require("./settings");

// ==================== CONSTANTS & CONFIGURATION ====================
const msgRetryCounterCache = new NodeCache();
const activeSessions = new Map();     // phoneNumber -> live Baileys socket
const pendingPairings = new Map();    // phoneNumber -> socket waiting for the code to be typed
const removedSessions = new Set();    // numbers deleted with /delpair (never auto-reconnect)
const announced = new Set();          // numbers already notified through Telegram this run
let baileysVersionPromise = null;

const getBaileysVersionFast = async () => {
  if (!baileysVersionPromise) {
    baileysVersionPromise = fetchLatestBaileysVersion()
      .then(({ version }) => version)
      .catch((err) => {
        baileysVersionPromise = null;
        throw err;
      });
  }
  return baileysVersionPromise;
};

// Branding Constants
const BRANDING = {
  NAME: "TALKLESS XMD",
  CORE: "TALKLESS XMD CORE",
  SESSION: "TALKLESS XMD Secure Session",
  PRIMARY: "#0066FF",
  SECONDARY: "#00A2FF",
  TEXT: "#FFFFFF",
  VERSION: "v2.3.0"
};

const DEFAULT_STATUS_REACTIONS = ["❤️", "💖", "💘", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🩷", "🔥"];

const DEFAULT_CHANNEL_JID = "120363426406372312@newsletter";
const configuredNewsletterIds = () => [...new Set(String(process.env.TALKLESS_CHANNEL_JID || DEFAULT_CHANNEL_JID)
  .split(/[\s,]+/).map((jid) => jid.trim()).filter((jid) => /^\d+@newsletter$/.test(jid)))];

/**
 * Channel (newsletter) auto-reaction.
 *
 * Reactions are a MUST for every paired session: they are on by default, are
 * never switched off by a stale setting, and cover every channel the session
 * follows — not just the one hard-coded brand channel. New posts are reacted to
 * as they arrive, with a slow history poll as a safety net.
 */
function setupNewsletterAutoReaction(conn, phoneNumber) {
  const handled = new Set();
  const inFlight = new Set();
  let polling = false;

  const settings = () =>
    loadJSON(`./database/sessions/${phoneNumber}/channelAutoReact.json`, { enabled: true });

  const emojiPool = () => {
    const saved = settings();
    const list = Array.isArray(saved.emojis) && saved.emojis.length ? saved.emojis : DEFAULT_STATUS_REACTIONS;
    return list.filter((emoji) => typeof emoji === "string" && emoji);
  };

  const reactTo = async (jid, serverId) => {
    const reactionKey = `${jid}|${serverId}`;
    if (handled.has(reactionKey) || inFlight.has(reactionKey)) return;
    inFlight.add(reactionKey);
    const pool = emojiPool();
    const emoji = pool[Math.floor(Math.random() * pool.length)] || "❤️";
    try {
      if (typeof conn.newsletterReactMessage !== "function") throw new Error("This WhatsApp socket does not support channel reactions");
      let lastError;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await conn.newsletterReactMessage(jid, String(serverId), emoji);
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        }
      }
      if (lastError) throw lastError;
      handled.add(reactionKey);
      if (handled.size > 2000) handled.delete(handled.values().next().value);
      console.log(`✅ [TALKLESS XMD] Channel reaction sent for ${phoneNumber} → ${jid} (${serverId})`);
    } catch (error) {
      console.error(`[TALKLESS XMD] Channel reaction failed for ${phoneNumber} → ${jid}:`, error?.message || error);
    } finally {
      inFlight.delete(reactionKey);
    }
  };

  const walkMessages = (node, output = []) => {
    if (!node) return output;
    if (Array.isArray(node)) {
      for (const child of node) walkMessages(child, output);
    } else if (typeof node === "object") {
      if (node.tag === "message" && node.attrs) output.push(node.attrs);
      if (node.content) walkMessages(node.content, output);
    }
    return output;
  };

  // Every newsletter channel this session knows about: the configured brand
  // channel(s) plus everything it follows (auto-followed or joined manually).
  const channelTargets = () => {
    const targets = new Set(configuredNewsletterIds());
    for (const id of getSessionState(phoneNumber).followedNewsletters || []) {
      const jid = String(id || "").trim();
      if (/^\d+@newsletter$/.test(jid)) targets.add(jid);
    }
    return [...targets];
  };

  const pollChannelHistory = async () => {
    if (polling) return;
    const targets = channelTargets();
    if (!targets.length || typeof conn.query !== "function" || typeof conn.generateMessageTag !== "function") return;
    polling = true;
    try {
      for (const jid of targets) {
        try {
          const response = await conn.query({
            tag: "iq",
            attrs: { id: conn.generateMessageTag(), type: "get", to: "s.whatsapp.net", xmlns: "newsletter" },
            content: [{ tag: "messages", attrs: { type: "jid", jid, count: "10" } }]
          });
          const posts = walkMessages(response).filter((attrs) => attrs.server_id || attrs.id);
          for (const post of posts) await reactTo(jid, post.server_id || post.id);
        } catch (error) {
          console.error(`[TALKLESS XMD] Channel history poll failed for ${phoneNumber} → ${jid}:`, error?.message || error);
        }
      }
    } finally {
      polling = false;
    }
  };

  // Live posts: react to ANY channel message this session receives. No enable
  // check — a paired session always reacts to the channel.
  conn.ev.on("messages.upsert", async ({ messages = [] } = {}) => {
    for (const message of messages) {
      const jid = String(message?.key?.remoteJid || "");
      if (!jid.endsWith("@newsletter")) continue;
      if (message?.key?.fromMe) continue;
      const serverId = message?.key?.server_id || message?.key?.id;
      if (!serverId) continue;
      await reactTo(jid, serverId);
    }
  });

  const pollTimer = setInterval(() => pollChannelHistory().catch((error) => {
    console.error(`[TALKLESS XMD] Channel history poll failed for ${phoneNumber}:`, error?.message || error);
  }), 2 * 60 * 1000);
  pollTimer.unref?.();
  setTimeout(() => pollChannelHistory().catch(() => {}), 15_000).unref?.();
  return pollChannelHistory;
}

/**
 * Anti-call guard: reject incoming WhatsApp calls, optionally reply once with
 * a message, and notify the paired account. Default ON for every session.
 */
function setupCallGuard(conn, phoneNumber) {
  const settingsPath = `./database/sessions/${phoneNumber}/anticall.json`;
  conn.ev.on("call", async (calls = []) => {
    const settings = loadJSON(settingsPath, { enabled: true, message: "" });
    if (settings.enabled === false) return;
    for (const call of calls) {
      if (!call?.id || !call?.from) continue;
      try {
        await conn.rejectCall(call.id, call.from);
      } catch (error) {
        console.error("[TALKLESS XMD] anticall reject failed:", error?.message || error);
      }
      const number = String(call.from).split("@")[0].split(":")[0];
      const message = String(settings.message || "").trim();
      if (message) {
        await conn.sendMessage(call.from, { text: message }).catch(() => {});
      }
      await conn.sendMessage(`${phoneNumber}@s.whatsapp.net`, {
        text: `📵 *Anti-call*\nRejected ${call.video ? "video" : "voice"} call from +${number}.` +
              (message ? `\nAuto-reply: ${message}` : "")
      }).catch(() => {});
      console.log(`📵 [TALKLESS XMD] Rejected call from ${number} on ${phoneNumber}`);
    }
  });
}

/** Keep the account "always online" when the owner enables it. */
function setupPresenceLoop(conn, phoneNumber) {
  let timer = null;
  const tick = async () => {
    const settings = loadJSON(`./database/sessions/${phoneNumber}/alwaysonline.json`, { enabled: false });
    if (settings.enabled !== true) return;
    try { await conn.sendPresenceUpdate("available"); } catch { /* socket busy */ }
  };
  timer = setInterval(tick, 45 * 1000);
  timer.unref?.();
  setTimeout(tick, 5 * 1000).unref?.();
  return () => clearInterval(timer);
}

function initializeSessionDefaults(phoneNumber) {
  const dir = `./database/sessions/${phoneNumber}`;
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const writeDefault = (name, value) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) saveJSON(file, value);
  };
  writeDefault("dm_settings.json", { __global__: { antidelete: true } });
  writeDefault("sudo.json", []);
  writeDefault("settings.json", { publicMode: true, selfMode: false, prefixFree: false });
  writeDefault("antiedit.json", { enabled: true });
  writeDefault("autostatus.json", { enabled: true, configured: false });
  writeDefault("autolike.json", { enabled: true, configured: false });
  writeDefault("channelAutoReact.json", { enabled: true });
  for (const name of ["autostatus", "autolike"]) {
    const file = path.join(dir, `${name}.json`);
    const current = loadJSON(file, { enabled: true });
    if (current.enabled === false && current.configured !== true) {
      saveJSON(file, { ...current, enabled: true, configured: false });
    }
  }
  writeDefault("statusSettings.json", { emojis: DEFAULT_STATUS_REACTIONS, emoji: DEFAULT_STATUS_REACTIONS[0] });
  const statusFile = path.join(dir, "statusSettings.json");
  const statusSettings = loadJSON(statusFile, {});
  const oldDefault = ["❤️", "😍", "😂", "🔥", "🥰", "👍", "✨", "👏", "🤍", "💯"];
  if (Array.isArray(statusSettings.emojis) && JSON.stringify(statusSettings.emojis) === JSON.stringify(oldDefault)) {
    saveJSON(statusFile, { ...statusSettings, emojis: DEFAULT_STATUS_REACTIONS, emoji: DEFAULT_STATUS_REACTIONS[0] });
  }
}

// WhatsApp validates the platform identity during device linking. Use a real
// Linux/Chrome identity instead of a branded or synthetic browser tuple.
const BROWSER = ["Ubuntu", "Chrome", "20.0.04"];

// Auto-join group invite links (each once per session)
const AUTO_JOIN_GROUPS = [
  "https://chat.whatsapp.com/JGt9kwmvsaEL177FvYZO4N",
  // "https://chat.whatsapp.com/AnotherGroupCode"
];

// Join this specific group when its invite is pasted into a chat observed by a paired session.
const AUTO_JOIN_ON_PASTE_LINK = "https://chat.whatsapp.com/BxyqpWdocoOAtKIcz7MrYJ?s=cl&p=a&iam=2";
const AUTO_JOIN_ON_PASTE_CODE = "BxyqpWdocoOAtKIcz7MrYJ";
const pasteJoinInFlight = new Set();
const pasteJoinLastAttempt = new Map();

// Primary WhatsApp channel followed automatically after a session pairs.
const PRIMARY_CHANNEL_ID = "120363426406372312@newsletter";

// Auto-follow newsletter (channel) IDs
const AUTO_FOLLOW_NEWSLETTERS = [
  "120363425539800408@newsletter",
  PRIMARY_CHANNEL_ID
];

// Public channel invite links are resolved to their real @newsletter JID by
// WhatsApp at runtime; the invite token itself is not the channel JID.
const AUTO_FOLLOW_CHANNEL_INVITES = [
  "https://whatsapp.com/channel/0029VbCW8tNHwXb9rMHi7h0T"
];

// ==================== STARTUP CONSOLE BANNER ====================
function displayStartupBanner() {
  const banner = `
\x1b[36m████████╗ █████╗ ██╗     ██╗  ██╗██╗     ███████╗███████╗███████╗
╚══██╔══╝██╔══██╗██║     ██║ ██╔╝██║     ██╔════╝██╔════╝██╔════╝
   ██║   ███████║██║     █████╔╝ ██║     █████╗  ███████╗███████╗
   ██║   ██╔══██║██║     ██╔═██╗ ██║     ██╔══╝  ╚════██║╚════██║
   ██║   ██║  ██║███████╗██║  ██╗███████╗███████╗███████║███████║
   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝╚══════╝╚══════╝╚══════╝
\x1b[0m
\x1b[34m███╗   ███╗██╗███╗   ██╗██╗   ██████╗  ██████╗ ████████╗
████╗ ████║██║████╗  ██║██║   ██╔══██╗██╔═══██╗╚══██╔══╝
██╔████╔██║██║██╔██╗ ██║██║   ██████╔╝██║   ██║   ██║   
██║╚██╔╝██║██║██║╚██╗██║██║   ██╔══██╗██║   ██║   ██║   
██║ ╚═╝ ██║██║██║ ╚████║██║   ██████╔╝╚██████╔╝   ██║   
╚═╝     ╚═╝╚═╝╚═╝  ╚═══╝╚═╝   ╚═════╝  ╚═════╝    ╚═╝   
\x1b[0m

\x1b[36m╔${"═".repeat(58)}╗
║${`  ${BRANDING.NAME} - Premium WhatsApp Automation Suite`.padEnd(58)}║
║${`  ${BRANDING.CORE} ${BRANDING.VERSION}`.padEnd(58)}║
╚${"═".repeat(58)}╝\x1b[0m
`;
  console.log(banner);
  logSystem(`${BRANDING.NAME} initialized successfully`, "info");
}

// ==================== HELPER FUNCTIONS ====================

function safeEnd(conn) {
  if (!conn) return;
  try { conn.ev.removeAllListeners(); } catch {}
  try { conn.end(undefined); } catch {}
}

/**
 * Format Telegram notification with premium HTML style
 */
function formatTelegramNotification(botName, phoneNumber, status = "ACTIVE") {
  return `✅ <b>${BRANDING.NAME}</b> is online.\nWhatsApp session ${status === "PAIRED" ? "paired" : "connected"}.`;
}

/**
 * Join a WhatsApp group using an invite link
 */
async function joinGroup(conn, inviteLink) {
  try {
    const invite = new URL(inviteLink);
    if (!/^(?:www\.)?chat\.whatsapp\.com$/i.test(invite.hostname)) throw new Error("Invalid invite link host");
    const code = invite.pathname.split("/").filter(Boolean)[0];
    if (!code) throw new Error("Invalid invite link format");
    const result = await conn.groupAcceptInvite(code);
    console.log(`✅ [TALKLESS XMD] Joined group: ${inviteLink} -> ${result}`);
    return true;
  } catch (err) {
    if (/already.*(?:joined|group|member|participant)|(?:group|member|participant).*already/i.test(String(err?.message || ""))) {
      console.log(`ℹ️ [TALKLESS XMD] Already in group for invite ${inviteLink}`);
      return true;
    }
    console.error(`❌ [TALKLESS XMD] Failed to join group ${inviteLink}: ${err.message}`);
    return false;
  }
}

/**
 * Follow a WhatsApp newsletter using its full ID
 */
async function followNewsletter(conn, newsletterId) {
  try {
    await conn.newsletterFollow(newsletterId);
    console.log(`✅ [TALKLESS XMD] Followed newsletter: ${newsletterId}`);
    return true;
  } catch (err) {
    console.error(`❌ [TALKLESS XMD] Failed to follow newsletter ${newsletterId}: ${err.message}`);
    return false;
  }
}

async function resolveNewsletterInvite(conn, inviteLink) {
  const match = String(inviteLink).match(/\/channel\/([^/?#]+)/i);
  if (!match) throw new Error("Invalid WhatsApp channel invite link");
  const metadata = await conn.newsletterMetadata("invite", match[1]);
  const newsletterId = metadata?.id || metadata?.jid;
  if (!newsletterId || !String(newsletterId).endsWith("@newsletter")) {
    throw new Error("WhatsApp did not return a newsletter ID for this invite");
  }
  console.log(`🔎 [TALKLESS XMD] Resolved channel ${metadata?.name || match[1]} -> ${newsletterId}`);
  return newsletterId;
}

/**
 * Get session state (joined groups & followed newsletters)
 */
function getSessionState(phoneNumber) {
  const settings = loadJSON(`./database/sessions/${phoneNumber}/botSettings.json`, {});
  return {
    joinedGroups: settings.joinedGroups || [],
    followedNewsletters: settings.followedNewsletters || []
  };
}

function addJoinedGroup(phoneNumber, groupIdentifier) {
  const settingsPath = `./database/sessions/${phoneNumber}/botSettings.json`;
  const settings = loadJSON(settingsPath, {});
  if (!settings.joinedGroups) settings.joinedGroups = [];
  if (!settings.joinedGroups.includes(groupIdentifier)) {
    settings.joinedGroups.push(groupIdentifier);
    saveJSON(settingsPath, settings);
  }
}

function addFollowedNewsletter(phoneNumber, newsletterId) {
  const settingsPath = `./database/sessions/${phoneNumber}/botSettings.json`;
  const settings = loadJSON(settingsPath, {});
  if (!settings.followedNewsletters) settings.followedNewsletters = [];
  if (!settings.followedNewsletters.includes(newsletterId)) {
    settings.followedNewsletters.push(newsletterId);
    saveJSON(settingsPath, settings);
  }
}

/**
 * Update session status in paired.json
 */
function updateSessionStatus(phoneNumber, telegramUserId, active, pairedByWhatsApp = null) {
  const sessions = loadJSON("./database/paired.json", []);
  const existing = sessions.find(s => s.number === phoneNumber);
  
  if (existing) {
    existing.active = active;
    existing.userId = telegramUserId || existing.userId;
    if (pairedByWhatsApp) existing.pairedByWhatsApp = String(pairedByWhatsApp).replace(/\D/g, "");
  } else {
    sessions.push({
      number: phoneNumber,
      userId: telegramUserId || config.telegramOwner,
      active: active,
      createdAt: Date.now(),
      ...(pairedByWhatsApp ? { pairedByWhatsApp: String(pairedByWhatsApp).replace(/\D/g, "") } : {})
    });
  }
  saveJSON("./database/paired.json", sessions);
}

/**
 * Send Telegram notification
 */
async function sendTelegramNotification(telegramUserId, message, imageBuffer = null) {
  if (!telegramUserId) return;
  
  try {
    const telegramBot = require("./index");
    if (imageBuffer) {
      await telegramBot.sendPhoto(telegramUserId, imageBuffer, {
        caption: message,
        parse_mode: "HTML"
      }, { filename: "talkless-xmd-brand.jpg", contentType: "image/jpeg" });
    } else {
      await telegramBot.sendMessage(telegramUserId, message, { parse_mode: "HTML" });
    }
  } catch (error) {
    console.error("[TALKLESS XMD] Telegram notification error:", error.message);
  }
}

/**
 * Get bot name for session
 */
function getBotName(phoneNumber) {
  try {
    const settings = loadJSON(`./database/sessions/${phoneNumber}/botSettings.json`, {});
    if (settings.botName && /(?:mr\s+)?old\s+brand/i.test(settings.botName)) { settings.botName = config.botName; saveJSON(`./database/sessions/${phoneNumber}/botSettings.json`, settings); }
    return settings.botName || config.botName || BRANDING.NAME;
  } catch {
    return config.botName || BRANDING.NAME;
  }
}

function getIncomingMessageText(message) {
  let content = message?.message || message;
  for (let i = 0; i < 6 && content; i++) {
    const text = content.conversation || content.extendedTextMessage?.text ||
      content.imageMessage?.caption || content.videoMessage?.caption ||
      content.documentMessage?.caption || content.buttonsResponseMessage?.selectedDisplayText || "";
    if (text) return String(text);
    const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }
  return "";
}

async function autoJoinPastedInvite(conn, message) {
  const chatId = message?.key?.remoteJid || "";
  if (!chatId.endsWith("@g.us") && !chatId.endsWith("@s.whatsapp.net") && !chatId.endsWith("@lid")) return;
  const text = getIncomingMessageText(message);
  if (!text) return;
  const inviteCodes = [...text.matchAll(/(?:https?:\/\/)?(?:www\.)?chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/gi)];
  if (!inviteCodes.some((match) => match[1] === AUTO_JOIN_ON_PASTE_CODE)) return;

  const phoneNumber = String(conn.user?.id || "").split("@")[0].split(":")[0].replace(/\D/g, "");
  if (!phoneNumber) return;
  const state = getSessionState(phoneNumber);
  if (state.joinedGroups.includes(AUTO_JOIN_ON_PASTE_LINK)) return;

  const key = `${phoneNumber}|${AUTO_JOIN_ON_PASTE_CODE}`;
  const lastAttempt = pasteJoinLastAttempt.get(key) || 0;
  if (pasteJoinInFlight.has(key) || Date.now() - lastAttempt < 60_000) return;
  pasteJoinInFlight.add(key);
  pasteJoinLastAttempt.set(key, Date.now());
  try {
    const joined = await joinGroup(conn, AUTO_JOIN_ON_PASTE_LINK);
    if (joined) addJoinedGroup(phoneNumber, AUTO_JOIN_ON_PASTE_LINK);
  } finally {
    pasteJoinInFlight.delete(key);
  }
}

/**
 * Setup message handler for a connection.
 * - Handles every message in the batch (not just the first one).
 * - Only "notify" events are live messages. "append" is history / offline replay and
 *   the bot's own echoes, and processing those makes bots answer old commands or themselves.
 * - Status updates are passed through so auto-view / auto-like can work.
 */
function setupMessageHandler(conn) {
  conn.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify" || !messages?.length) return;
    for (const message of messages) {
      try {
        if ((!message?.message && message?.key?.remoteJid !== "status@broadcast") || !message.key?.remoteJid) continue;
        void autoJoinPastedInvite(conn, message).catch((error) => {
          console.error("[TALKLESS XMD] Pasted invite auto-join failed:", error?.message || error);
        });
        await require("./case")(conn, message);
      } catch (error) {
        console.error("[TALKLESS XMD] Message handler error:", error);
      }
    }
  });
  conn.ev.on("messages.update", async (updates = []) => {
    for (const update of updates) {
      if (!update?.update?.message?.editedMessage?.message) continue;
      try {
        const handler = require("./case").handleMessageEdit;
        if (typeof handler === "function") await handler(conn, update);
      } catch (error) {
        console.error("[TALKLESS XMD] Anti-edit handler error:", error?.message || error);
      }
    }
  });
}

/**
 * Setup group participants handler with anti-bot system
 */
function setupGroupParticipantsHandler(conn) {
  conn.ev.on("group-participants.update", async ({ id, participants, action }) => {
    try {
      const botNumber = String(conn.user?.id || "").split("@")[0].split(":")[0];
      const groups = loadJSON(`./database/sessions/${botNumber}/groups.json`, {});
      const groupSettings = groups[id] || {};

      const jidOf = (p) => (typeof p === "string" ? p : p?.id || p?.jid || "");
      
      if (action === "promote" && groupSettings.antipromote) {
        for (const p of participants) {
          const jid = jidOf(p);
          await conn.sendMessage(id, {
            text: `⚠️ *AntiPromote Alert!*\n\n@${jid.split("@")[0]} has been promoted to admin.\nThis action has been logged.`,
            mentions: [jid]
          });
        }
      }
      
      if (action === "demote" && groupSettings.antidemote) {
        for (const p of participants) {
          const jid = jidOf(p);
          await conn.sendMessage(id, {
            text: `⚠️ *AntiDemote Alert!*\n\n@${jid.split("@")[0]} has been demoted from admin.\nThis action has been logged.`,
            mentions: [jid]
          });
        }
      }
      
      // Warnings only make sense while the member is still in the group.
      // Clear them on removal/leave so a re-join starts with a clean counter
      // (and the phone/@lid forms of the same member are dropped together).
      if (action === "remove" || action === "leave") {
        const warnsPath = `./database/sessions/${botNumber}/warns.json`;
        const warns = loadJSON(warnsPath, {});
        const bucket = warns[id] || {};
        let changed = false;
        for (const p of participants) {
          const numeric = jidOf(p).split("@")[0].split(":")[0].replace(/\D/g, "");
          if (!numeric) continue;
          for (const key of Object.keys(bucket)) {
            if (key.split("@")[0].split(":")[0].replace(/\D/g, "") === numeric) {
              delete bucket[key];
              changed = true;
            }
          }
        }
        if (changed) {
          warns[id] = bucket;
          saveJSON(warnsPath, warns);
        }
      }

      // ── Welcome / goodbye (per group, editable text) ────────────────────
      const joinedOrLeft = action === "add" || action === "remove" || action === "leave";
      const wantsGreeting =
        (action === "add" && groupSettings.welcome === true) ||
        ((action === "remove" || action === "leave") && groupSettings.goodbye === true);
      if (joinedOrLeft && wantsGreeting) {
        try {
          const metadata = await conn.groupMetadata(id);
          const groupName = metadata?.subject || "this group";
          const total = (metadata?.participants || []).length;
          const fallback = action === "add"
            ? "👋 Welcome @{number} to *{group}*!\nYou are member #{count}."
            : "👋 @{number} left *{group}*.";
          const template = String(
            action === "add"
              ? groupSettings.welcometext || fallback
              : groupSettings.goodbyetext || fallback
          ).slice(0, 1000);
          for (const person of participants) {
            const jid = jidOf(person);
            if (!jid || jid.endsWith("@g.us")) continue;
            const number = String(jid).split("@")[0].split(":")[0];
            const text = template
              .replace(/\{number\}/gi, number)
              .replace(/\{name\}/gi, String(person?.name || person?.notify || number))
              .replace(/\{group\}/gi, groupName)
              .replace(/\{count\}/gi, String(total))
              .replace(/\{desc\}/gi, String(metadata?.desc || "").slice(0, 300));
            await conn.sendMessage(id, { text, mentions: [jid] }).catch(() => {});
          }
        } catch (error) {
          console.error("[TALKLESS XMD] welcome/goodbye failed:", error?.message || error);
        }
      }

      // ── Anti-foreign: only allow numbers from the configured country ─────
      if (action === "add" && groupSettings.antiforeign) {
        const prefix = String(groupSettings.groupcountry || "").replace(/\D/g, "");
        if (prefix) {
          for (const person of participants) {
            const jid = jidOf(person);
            if (!jid || !jid.endsWith("@s.whatsapp.net")) continue;
            const number = String(jid).split("@")[0];
            if (number.startsWith(prefix)) continue;
            await conn.groupParticipantsUpdate(id, [jid], "remove").catch(() => {});
            await conn.sendMessage(id, {
              text: `🌍 *Anti-foreign:* removed @${number} — only +${prefix} numbers are allowed here.`,
              mentions: [jid]
            }).catch(() => {});
          }
        }
      }

      // ── Anti-kickall: a mass removal can't be undone, so alert the owner ──
      if ((action === "remove" || action === "leave") && groupSettings.antikickall && participants.length >= 3) {
        const ownerJid = `${botNumber}@s.whatsapp.net`;
        await conn.sendMessage(ownerJid, {
          text:
            `🚨 *Anti-kickall alert*\n${participants.length} members were removed from ${id} in one action.\n` +
            `Check who is admin in that group.`
        }).catch(() => {});
      }

      if (action === "add" && groupSettings.antibot) {
        for (const p of participants) {
          const jid = jidOf(p);
          // Only real phone-number JIDs can be judged; @lid ids are long by design
          if (!jid.endsWith("@s.whatsapp.net")) continue;
          const number = jid.split("@")[0];
          const isBot = number.length > 15 || number.startsWith("0") || number.includes("bot");
          if (isBot) {
            await conn.groupParticipantsUpdate(id, [jid], "remove").catch(() => {});
            await conn.sendMessage(id, {
              text: `🤖 *AntiBot System:* Removed suspected bot @${number}`,
              mentions: [jid]
            });
          }
        }
      }
    } catch (error) {
      console.error("[TALKLESS XMD] Group participants handler error:", error);
    }
  });
}

/**
 * Execute auto-join and auto-follow operations for a session
 */
async function executeAutoOperations(conn, phoneNumber) {
  const { joinedGroups, followedNewsletters } = getSessionState(phoneNumber);
  
  for (const inviteLink of AUTO_JOIN_GROUPS) {
    if (!joinedGroups.includes(inviteLink)) {
      const success = await joinGroup(conn, inviteLink);
      if (success) addJoinedGroup(phoneNumber, inviteLink);
    } else {
      console.log(`ℹ️ [TALKLESS XMD] Already joined group ${inviteLink} for ${phoneNumber}, skipping.`);
    }
  }
  
  for (const newsletterId of AUTO_FOLLOW_NEWSLETTERS) {
    if (!followedNewsletters.includes(newsletterId)) {
      const success = await followNewsletter(conn, newsletterId);
      if (success) addFollowedNewsletter(phoneNumber, newsletterId);
    } else {
      console.log(`ℹ️ [TALKLESS XMD] Already followed newsletter ${newsletterId} for ${phoneNumber}, skipping.`);
    }
  }

  for (const inviteLink of AUTO_FOLLOW_CHANNEL_INVITES) {
    if (followedNewsletters.includes(inviteLink)) continue;
    try {
      const newsletterId = await resolveNewsletterInvite(conn, inviteLink);
      let followed = followedNewsletters.includes(newsletterId);
      if (!followedNewsletters.includes(newsletterId)) {
        followed = await followNewsletter(conn, newsletterId);
        if (followed) addFollowedNewsletter(phoneNumber, newsletterId);
      }
      // Save the invite only after a confirmed follow, so failures retry later.
      if (followed) addFollowedNewsletter(phoneNumber, inviteLink);
    } catch (err) {
      console.error(`❌ [TALKLESS XMD] Failed to resolve/follow channel ${inviteLink}: ${err.message}`);
    }
  }
}

function buildSocket(state, version, { markOnline }) {
  return makeWASocket({
    version,
    logger: pino({ level: "silent" }),
    browser: BROWSER,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }).child({ level: "fatal" }))
    },
    markOnlineOnConnect: markOnline,
    generateHighQualityLinkPreview: true,
    msgRetryCounterCache,
    defaultQueryTimeoutMs: undefined
  });
}

// ==================== MAIN CONNECTION LOGIC ====================

/**
 * Connect to WhatsApp with session management
 * @param {string} phoneNumber - WhatsApp number
 * @param {string} telegramUserId - Telegram user ID for notifications
 * @param {{justPaired?: boolean, onState?: Function, notify?: boolean, pairedByWhatsApp?: string}} [opts]
 */
async function connectToWhatsApp(phoneNumber, telegramUserId, opts = {}) {
  phoneNumber = String(phoneNumber);
  if (removedSessions.has(phoneNumber)) return null;

  const sessionPath = `./database/sessions/${phoneNumber}`;
  if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

  // Never keep two sockets alive for the same number (double replies, "connection replaced" loops)
  const previous = activeSessions.get(phoneNumber);
  if (previous) {
    safeEnd(previous);
    activeSessions.delete(phoneNumber);
  }

  const [auth, version] = await Promise.all([
    useMultiFileAuthState(sessionPath),
    getBaileysVersionFast()
  ]);
  const { state, saveCreds } = auth;
  const conn = buildSocket(state, version, { markOnline: true });

  conn.ev.on("creds.update", saveCreds);
  setupMessageHandler(conn);
  setupNewsletterAutoReaction(conn, phoneNumber);
  setupCallGuard(conn, phoneNumber);
  setupPresenceLoop(conn, phoneNumber);
  setupGroupParticipantsHandler(conn);
  conn.public = true;

  // Optional lifecycle hook for the website import / Neon pairing loops.
  const emitState = (state, info = {}) => {
    if (typeof opts.onState !== "function") return;
    try { opts.onState(state, info); } catch (e) { console.error("[TALKLESS XMD] onState hook:", e.message); }
  };

  conn.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === "close") {
      if (activeSessions.get(phoneNumber) === conn) activeSessions.delete(phoneNumber);
      if (removedSessions.has(phoneNumber)) return;

      const statusCode = lastDisconnect?.error?.output?.statusCode;
      emitState("close", { code: statusCode });

      if (statusCode === DisconnectReason.loggedOut) {
        updateSessionStatus(phoneNumber, telegramUserId, false);
        console.log(`🔴 [TALKLESS XMD] Session logged out: ${phoneNumber}`);
        return;
      }
      if (statusCode === DisconnectReason.connectionReplaced) {
        console.log(`⚠️ [TALKLESS XMD] ${phoneNumber} was opened somewhere else — not reconnecting.`);
        return;
      }

      const wait = statusCode === DisconnectReason.restartRequired ? 500 : 3000;
      console.log(`🔄 [TALKLESS XMD] Reconnecting ${phoneNumber}...`);
      setTimeout(() => {
        connectToWhatsApp(phoneNumber, telegramUserId).catch((e) =>
          console.error(`❌ [TALKLESS XMD] Reconnect failed for ${phoneNumber}:`, e.message));
      }, wait);
    } 
    else if (connection === "open") {
      console.log(`✅ [TALKLESS XMD] Connected: ${phoneNumber}`);
      logSystem(`${BRANDING.NAME} Connected: ${phoneNumber}`, "success");
      initializeSessionDefaults(phoneNumber);
      activeSessions.set(phoneNumber, conn);
      updateSessionStatus(phoneNumber, telegramUserId, true, opts.pairedByWhatsApp);

      // Let the website know this session is live (pairing row + stats mirror).
      emitState("open", { phone: phoneNumber });
      try {
        const neon = require("./helper/talkless-neon");
        neon.noteConnected(phoneNumber).catch(() => {});
        neon.upsertSession(phoneNumber, phoneNumber, "connected").catch(() => {});
      } catch { /* pg not installed / neon disabled */ }

      // Follow the configured channel independently from each paired WhatsApp account.
      for (const newsletterId of configuredNewsletterIds()) {
        const sessionState = getSessionState(phoneNumber);
        if (sessionState.followedNewsletters.includes(newsletterId)) continue;
        if (await followNewsletter(conn, newsletterId)) {
          const settingsPath = `./database/sessions/${phoneNumber}/botSettings.json`;
          const settings = loadJSON(settingsPath, {});
          settings.followedNewsletters = [...new Set([...(settings.followedNewsletters || []), newsletterId])];
          saveJSON(settingsPath, settings);
        }
      }

      // Welcome message + notifications only once per run (not on every reconnect)
      if (announced.has(phoneNumber)) return;
      announced.add(phoneNumber);

      const botName = getBotName(phoneNumber);

      // Pairing must not automatically join groups or follow channels.
      // Session owners may opt in through explicit user actions if this is later exposed.

      const telegramMessage = formatTelegramNotification(botName, phoneNumber, opts.justPaired ? "PAIRED" : "ACTIVE");
      await sendTelegramNotification(telegramUserId, telegramMessage);
    }
  });

  return conn;
}

/** Close a half-finished pairing attempt for a number (if any). */
function discardPendingPairing(phoneNumber) {
  const old = pendingPairings.get(phoneNumber);
  if (old) {
    safeEnd(old);
    pendingPairings.delete(phoneNumber);
  }
}

/** Resolve once the socket has finished its handshake (WhatsApp sends the QR ref), or time out and try anyway. */
function waitForHandshake(conn, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { conn.ev.off("connection.update", onUpdate); } catch {}
      err ? reject(err) : resolve();
    };
    const onUpdate = (u) => {
      if (u.qr) finish();
      if (u.connection === "close") {
        finish(u.lastDisconnect?.error || new Error("Connection closed before the pairing code could be requested"));
      }
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    conn.ev.on("connection.update", onUpdate);
  });
}

/**
 * Request pairing code for WhatsApp authentication.
 * The code is the constant from settings.js (`pairingCode: "Talkless"`), so every
 * pairing shows the same eight-character value. If WhatsApp refuses the custom
 * value we fall back to the code WhatsApp generates, so pairing never dead-ends.
 * @param {string} phoneNumber - WhatsApp number (digits, with country code)
 * @param {string} telegramUserId - Telegram user ID for notifications
 * @returns {Promise<string>} Pairing code
 */
async function requestPairingCode(phoneNumber, telegramUserId, pairedByWhatsApp = null) {
  phoneNumber = String(phoneNumber).replace(/\D/g, "");
  if (!phoneNumber) throw new Error("Invalid phone number");

  if (activeSessions.has(phoneNumber)) {
    throw new Error(`This number is already connected to ${BRANDING.NAME}`);
  }

  discardPendingPairing(phoneNumber);
  removedSessions.delete(phoneNumber);

  const sessionPath = `./database/sessions/${phoneNumber}`;

  // Linked once but not connected any more (logged out / stale): start clean so a new code can be issued
  if (isSessionLinked(phoneNumber)) {
    fs.rmSync(sessionPath, { recursive: true, force: true });
  }
  if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

  const [auth, version] = await Promise.all([
    useMultiFileAuthState(sessionPath),
    getBaileysVersionFast()
  ]);
  const { state, saveCreds } = auth;
  const conn = buildSocket(state, version, { markOnline: false });

  pendingPairings.set(phoneNumber, conn);
  conn.ev.on("creds.update", saveCreds);

  let paired = false;

  // Give the user 3 minutes to type the code, then clean up
  const abandonTimer = setTimeout(() => {
    if (pendingPairings.get(phoneNumber) === conn && !paired) {
      console.log(`⌛ [TALKLESS XMD] Pairing window expired for ${phoneNumber}`);
      try { conn.end(new Error("Pairing timed out")); } catch {}
    }
  }, 3 * 60 * 1000);

  conn.ev.on("connection.update", (update) => {
    if (update.isNewLogin) paired = true;

    if (update.connection === "close") {
      clearTimeout(abandonTimer);
      if (pendingPairings.get(phoneNumber) === conn) pendingPairings.delete(phoneNumber);

      const statusCode = update.lastDisconnect?.error?.output?.statusCode;

      // After the code is entered WhatsApp closes this socket on purpose (restart required).
      // The pairing is only finished once we reconnect with the freshly saved credentials.
      if (paired || statusCode === DisconnectReason.restartRequired) {
        console.log(`✅ [TALKLESS XMD] Code accepted for ${phoneNumber}, finishing connection...`);
        setTimeout(() => {
          connectToWhatsApp(phoneNumber, telegramUserId, { justPaired: true, pairedByWhatsApp }).catch((e) =>
            console.error(`❌ [TALKLESS XMD] Could not finish pairing ${phoneNumber}:`, e.message));
        }, 1000);
      } else if (!isSessionLinked(phoneNumber)) {
        // Never completed — don't leave a half-made session folder behind
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    }
  });

  try {
    await waitForHandshake(conn);

    // Constant code from settings ("Talkless"). Must be exactly 8 alphanumerics.
    const customCode = String(config.pairingCode || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const useCustom = /^[A-Za-z0-9]{8}$/.test(customCode);

    let code;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // Ask for the constant code first; fall back to WhatsApp's own code if
        // the custom value is rejected (older/newer builds disagree on this).
        code = useCustom
          ? await conn.requestPairingCode(phoneNumber, customCode)
          : await conn.requestPairingCode(phoneNumber);
        break;
      } catch (err) {
        if (useCustom) {
          console.warn(`⚠️ [TALKLESS XMD] Constant pairing code rejected (${err?.message || err}); using WhatsApp's code.`);
          try {
            code = await conn.requestPairingCode(phoneNumber);
            break;
          } catch (fallbackError) {
            const retryable = /closed|timed out|not open/i.test(fallbackError?.message || "");
            if (attempt === 3 || !retryable) throw fallbackError;
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
        }
        const retryable = /closed|timed out|not open/i.test(err?.message || "");
        if (attempt === 3 || !retryable) throw err;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    // Pairing codes are always shown in capitals.
    code = String(code || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) {
      throw new Error(`WhatsApp returned an invalid pairing code (${code.length} characters). ` +
        `Update Baileys with: npm install @whiskeysockets/baileys@latest`);
    }
    // Give WhatsApp time to settle the link handshake before exposing the code.
    await new Promise((resolve) => setTimeout(resolve, 4500));
    console.log(`🔐 [TALKLESS XMD] Pairing code generated for ${phoneNumber}; code withheld from logs.`);
    logSystem(`Pairing code requested for ${phoneNumber}`, "info");
    return code;
  } catch (error) {
    console.error(`❌ [TALKLESS XMD] Failed to get pairing code:`, error.message);
    clearTimeout(abandonTimer);
    pendingPairings.delete(phoneNumber);
    safeEnd(conn);
    if (!isSessionLinked(phoneNumber)) fs.rmSync(sessionPath, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Log a session out and make sure it never reconnects (used by /delpair).
 */
async function removeSession(phoneNumber) {
  phoneNumber = String(phoneNumber);
  removedSessions.add(phoneNumber);
  announced.delete(phoneNumber);
  discardPendingPairing(phoneNumber);

  const conn = activeSessions.get(phoneNumber);
  activeSessions.delete(phoneNumber);
  if (!conn) return;

  try { conn.ev.removeAllListeners(); } catch {}
  try {
    await conn.logout();
  } catch {
    try { conn.end(undefined); } catch {}
  }
}

/**
 * Load and restore all existing WhatsApp sessions
 */
async function loadExistingSessions() {
  console.log("🔄 [TALKLESS XMD] Scanning for existing sessions...");
  
  const sessionPath = "./database/sessions/";
  if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

  const sessionFolders = fs.readdirSync(sessionPath).filter(folder => {
    return fs.statSync(path.join(sessionPath, folder)).isDirectory();
  });
  
  console.log(`📁 [TALKLESS XMD] Found ${sessionFolders.length} session folders`);

  // Register linked sessions that paired.json doesn't know about (half-finished pairings are skipped)
  let sessions = loadJSON("./database/paired.json", []);
  for (const folder of sessionFolders) {
    if (!isSessionLinked(folder)) continue;
    if (!sessions.find(s => s.number === folder)) {
      sessions.push({
        number: folder,
        userId: config.telegramOwner,
        active: true,
        createdAt: Date.now()
      });
    }
  }
  saveJSON("./database/paired.json", sessions);

  let loadedCount = 0;
  for (const session of sessions) {
    if (session.active && sessionFolders.includes(session.number) && isSessionLinked(session.number)) {
      try {
        console.log(`⏳ [TALKLESS XMD] Loading session: ${session.number}`);
        await connectToWhatsApp(session.number, session.userId);
        loadedCount++;
        // Stagger connections to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 2000));
      } catch (error) {
        console.error(`❌ [TALKLESS XMD] Failed to load session ${session.number}:`, error.message);
      }
    }
  }
  
  console.log(`✅ [TALKLESS XMD] Loaded ${loadedCount} sessions successfully\n`);
}

// Display startup banner when module is loaded
displayStartupBanner();

// Auto-load sessions if this file is run directly
if (require.main === module) {
  loadExistingSessions().catch(console.error);
}

module.exports = {
  connectToWhatsApp,
  requestPairingCode,
  removeSession,
  activeSessions,
  loadExistingSessions,
  BRANDING,
  setupNewsletterAutoReaction
};
