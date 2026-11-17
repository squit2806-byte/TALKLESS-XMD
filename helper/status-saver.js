/**
 * Status saver for TALKLESS XMD.
 *
 *  .savestatus                 → latest status (image, video, voice note or text)
 *  .savestatus <number>        → latest status from that contact
 *  .savestatus list [number]   → numbered list of statuses received in the last 24 h
 *  .savestatus <index>         → the status with that number from the list
 *  .savestatus all [number]    → up to 10 recent statuses (optionally from one contact)
 *  (reply to a status)         → saves exactly that status
 *
 * Statuses are remembered per paired session and kept on disk, so they survive
 * a restart. Everything is delivered to the owner's own chat (never to the
 * contact's chat or a group), as real image/video/audio, with the file also
 * kept under database/sessions/<number>/saved-media.
 */
const fs = require("fs");
const path = require("path");
const pino = require("pino");
const baileys = require("@whiskeysockets/baileys");

const { downloadMediaMessage, getContentType } = baileys;
const BufferJSON = baileys.BufferJSON || {
  replacer: (_k, v) => (v?.type === "Buffer" && Array.isArray(v.data) ? { type: "Buffer", data: Buffer.from(v.data).toString("base64") } : v),
  reviver: (_k, v) => (v && v.type === "Buffer" && typeof v.data === "string" ? Buffer.from(v.data, "base64") : v)
};

const TTL = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 150;
const MAX_ALL = 10;
const KINDS = { imageMessage: "image", videoMessage: "video", audioMessage: "audio", conversation: "text", extendedTextMessage: "text" };

const memory = new Map();       // botNum -> entries[]
const writeTimers = new Map();

const digits = (jid) => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const cacheFile = (botNum) => `./database/sessions/${botNum}/status-cache.json`;

const unwrap = (msg) => {
  let cur = msg;
  for (let i = 0; i < 5 && cur; i++) {
    const inner = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message || cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message || cur.documentWithCaptionMessage?.message || cur.editedMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
};
const typeOf = (msg) => { try { return getContentType(msg) || ""; } catch { return ""; } };

// ------------------------------ storage ------------------------------

const load = (botNum) => {
  if (memory.has(botNum)) return memory.get(botNum);
  let list = [];
  try {
    if (fs.existsSync(cacheFile(botNum))) list = JSON.parse(fs.readFileSync(cacheFile(botNum), "utf8"), BufferJSON.reviver);
  } catch (error) { console.error("[status-saver] could not read cache:", error.message); }
  list = (Array.isArray(list) ? list : []).filter((e) => Date.now() - e.ts < TTL);
  memory.set(botNum, list);
  return list;
};

const persist = (botNum) => {
  clearTimeout(writeTimers.get(botNum));
  writeTimers.set(botNum, setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(cacheFile(botNum)), { recursive: true });
      fs.writeFileSync(cacheFile(botNum), JSON.stringify(load(botNum), BufferJSON.replacer));
    } catch (error) { console.error("[status-saver] could not write cache:", error.message); }
  }, 2000));
};

/** Called for every incoming status. Returns the stored entry, or null for unsupported kinds. */
function recordStatus(botNum, { key, content, ownerJid, pushName }) {
  const inner = unwrap(content);
  const type = typeOf(inner);
  const kind = KINDS[type];
  if (!kind || !key?.id || !ownerJid) return null;
  const list = load(botNum);
  if (list.some((e) => e.key?.id === key.id)) return null;
  const text = kind === "text" ? (inner.conversation || inner.extendedTextMessage?.text || "") : "";
  if (kind === "text" && !text.trim()) return null;
  const entry = { id: key.id, ts: Date.now(), ownerJid, name: pushName || "", kind, type, text, key, message: content };
  list.push(entry);
  while (list.length > MAX_ENTRIES) list.shift();
  const fresh = list.filter((e) => Date.now() - e.ts < TTL);
  memory.set(botNum, fresh);
  persist(botNum);
  return entry;
}

// newest first; statuses that arrive in the same millisecond keep their arrival order (later = newer)
const recent = (botNum, contact = "") => load(botNum)
  .map((entry, order) => ({ entry, order }))
  .filter(({ entry }) => Date.now() - entry.ts < TTL && (!contact || digits(entry.ownerJid) === contact))
  .sort((a, b) => b.entry.ts - a.entry.ts || b.order - a.order)
  .map(({ entry }) => entry);

// ------------------------------ delivery ------------------------------

const ago = (ts) => {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min ago`;
};
const label = (e) => `+${digits(e.ownerJid)}${e.name ? ` (${e.name})` : ""}`;

async function download(talkless, entry) {
  return downloadMediaMessage({ key: entry.key, message: entry.message }, "buffer", {}, {
    logger: pino({ level: "silent" }),
    reuploadRequest: talkless.updateMediaMessage
  });
}

const extFor = (entry, mimetype = "") =>
  entry.kind === "video" ? "mp4" : entry.kind === "audio" ? (/ogg|opus/.test(mimetype) ? "ogg" : "m4a") : /png/.test(mimetype) ? "png" : "jpg";

async function deliver(talkless, botNum, entry) {
  const selfJid = `${botNum}@s.whatsapp.net`;
  const head = `💾 *Status saved*\n👤 ${label(entry)}\n🕒 ${ago(entry.ts)}`;
  if (entry.kind === "text") {
    return talkless.sendMessage(selfJid, { text: `${head}\n\n${entry.text}` });
  }
  const buffer = await download(talkless, entry);
  if (!buffer?.length) throw new Error("empty media");
  const payload = unwrap(entry.message)?.[entry.type] || {};
  const mimetype = payload.mimetype || (entry.kind === "video" ? "video/mp4" : entry.kind === "audio" ? "audio/mp4" : "image/jpeg");
  try {
    const dir = `./database/sessions/${botNum}/saved-media`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `status-${digits(entry.ownerJid)}-${entry.id}.${extFor(entry, mimetype)}`), buffer);
  } catch (error) { console.error("[status-saver] could not keep a copy:", error.message); }
  const caption = [head, payload.caption ? `\n📝 ${String(payload.caption).slice(0, 700)}` : ""].join("");
  if (entry.kind === "image") return talkless.sendMessage(selfJid, { image: buffer, caption });
  if (entry.kind === "video") return talkless.sendMessage(selfJid, { video: buffer, caption, mimetype });
  await talkless.sendMessage(selfJid, { text: head });
  return talkless.sendMessage(selfJid, { audio: buffer, mimetype: mimetype.includes("ogg") ? "audio/ogg; codecs=opus" : mimetype, ptt: !!payload.ptt });
}

// ------------------------------ command ------------------------------

function entryFromReply(contextInfo = {}) {
  const quoted = contextInfo.quotedMessage;
  if (!quoted || contextInfo.remoteJid !== "status@broadcast") return null;
  const inner = unwrap(quoted);
  const type = typeOf(inner);
  const kind = KINDS[type];
  if (!kind) return null;
  const owner = contextInfo.participant || "";
  return {
    id: contextInfo.stanzaId || `reply-${Date.now()}`, ts: Date.now(), ownerJid: owner, name: "", kind, type,
    text: kind === "text" ? (inner.conversation || inner.extendedTextMessage?.text || "") : "",
    key: { remoteJid: "status@broadcast", id: contextInfo.stanzaId, fromMe: false, participant: owner },
    message: quoted
  };
}

async function runSaveStatus({ talkless, botNum, args = [], contextInfo = {}, isOwner, prefix = ".", say }) {
  if (!isOwner) return say("🔒 Only this paired session's owner can save statuses.");
  const tokens = args.map((a) => String(a).toLowerCase());
  const wantList = tokens.includes("list");
  const wantAll = tokens.includes("all");
  const numeric = args.map((a) => String(a).replace(/\D/g, "")).filter(Boolean);
  const contact = numeric.find((n) => n.length >= 7) || "";
  const short = numeric.find((n) => n.length <= 3);
  const index = !contact && short ? Number(short) : 0;

  const replied = !wantList && !wantAll && !index ? entryFromReply(contextInfo) : null;
  if (replied) {
    try { await deliver(talkless, botNum, replied); }
    catch (error) {
      console.error("status save failed:", error?.message || error);
      return say("❌ I couldn't save that status. It may have expired or WhatsApp no longer has the media.");
    }
    return;
  }

  const pool = recent(botNum, contact);
  if (!pool.length) {
    return say(`📭 No status ${contact ? `from +${contact} ` : ""}saved in the last 24 hours.\nStatuses are remembered from the moment this session receives them — reply to a status with ${prefix}savestatus to save an older one.`);
  }

  if (wantList) {
    const shown = pool.slice(0, 15).map((e, i) => `${i + 1}. ${label(e)} · ${e.kind} · ${ago(e.ts)}`);
    return say(`📋 *Recent statuses (${pool.length})*\n${shown.join("\n")}${pool.length > 15 ? "\n…and more" : ""}\n\nSave one: ${prefix}savestatus <number>\nSave all: ${prefix}savestatus all`);
  }

  const chosen = wantAll ? pool.slice(0, MAX_ALL) : index ? [pool[index - 1]].filter(Boolean) : [pool[0]];
  if (!chosen.length) return say(`❌ There is no status number ${index}. Use ${prefix}savestatus list.`);

  let saved = 0; let failed = 0;
  for (const entry of chosen) {
    try { await deliver(talkless, botNum, entry); saved++; }
    catch (error) { console.error("status save failed:", error?.message || error); failed++; }
  }
  if (!saved) return say("❌ I couldn't save that status. It may have expired or WhatsApp no longer has the media.");
  if (chosen.length > 1) return say(`✅ Saved ${saved} status${saved === 1 ? "" : "es"}${failed ? ` (${failed} failed)` : ""}.`);
}

module.exports = { recordStatus, recent, deliver, runSaveStatus, entryFromReply };
