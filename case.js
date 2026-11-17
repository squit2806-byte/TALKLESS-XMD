const fs = require("fs");
const path = require("path");
const axios = require("axios");
const ytdl = require("@distube/ytdl-core");
const ytdlp = require("youtube-dl-exec");
const version = "V3.0.0";

const crypto = require("crypto");
const ffmpeg = require("fluent-ffmpeg");
const { PassThrough } = require("stream");
const baileys = require("@whiskeysockets/baileys");
const { getContentType } = baileys;
const sharp = require('sharp');
const { Sticker, StickerTypes, extractMetadata } = require("wa-sticker-formatter");
const { exec } = require("child_process");
const { loadJSON, saveJSON, runtime, formatBytes, isSessionLinked } = require("./helper/function");
const config = require("./settings");
const { requestPairingCode } = require("./whatsapp");
const { formatPairingCode } = require("./helper/generate");
const statusSaver = require("./helper/status-saver");
const { smart } = require("./helper/smart-reply");   // framed, smarter-looking replies
const { runImageCommand } = require("./helper/image-maker");
const groupAdmin = require("./helper/group-admin");   // admin-sensing group commands (add, kick, promote, mute, tagall …)
const moderation = require("./helper/group-moderation");   // shared admin sensing, warn counters, mention detection
const talklessCommands = require("./talkless");   // menu, ai, downloaders, settings … (see talkless.js)
const os = require("os");
const { downloadMediaMessage, generateWAMessageFromContent, proto, prepareWAMessageMedia } = require("@whiskeysockets/baileys");
const pino = require("pino");
const { askChatbot } = require("./helper/chatbot");
const yts = require("yt-search");
const { searchSong, resolveAudioUrl } = require("./helper/music");
const DEFAULT_STATUS_REACTIONS = ["❤️", "💖", "💘", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🩷", "🔥"];

const statusOwnerJid = (key = {}) => {
  const candidates = [key.participant, key.participantAlt, key.remoteJidAlt]
    .filter((jid) => typeof jid === "string" && jid.includes("@"));
  return candidates.find((jid) => jid.endsWith("@s.whatsapp.net")) || candidates[0] || null;
};

const statusReactionRecipients = (key, sock) => [...new Set([
  statusOwnerJid(key),
  sock?.user?.id
].filter((jid) => typeof jid === "string" && jid.includes("@")))];

// ========================== HELPERS =========================

// ─────────────────────────────────────────────────────────────────────────────
// STICKER COMMAND SYSTEM — STARTUP LOADER
// PLACEMENT: Near the very top of the file, before module.exports handler.
//
// Loads the sticker→command map from disk into memory so every incoming
// message can be matched instantly without a disk read per message.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strips domain, device suffix (:0, :2, etc.) and non-numeric chars.
 * "123456789:0@s.whatsapp.net" → "123456789"
 * "123456789@g.us"             → "123456789"
 * "123456789@s.whatsapp.net"   → "123456789"
 */
const normalizeJid = (jid = "") => {
  if (!jid || typeof jid !== "string") return "";
  return jid.split("@")[0].split(":")[0].replace(/[^0-9]/g, "");
};

const normalizeTriggeredCommand = (value = "") => {
  const commandName = String(value).trim().toLowerCase().replace(/^[.\/]/, "");
  return commandName.replace(/^kick\s+all$/, "kickall");
};

const jidToNumber = (jid) => {
  if (!jid || typeof jid !== "string") return "";
  return jid.split("@")[0].split(":")[0];
};

const ensureDir = (dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
};

const URL_REGEX = /(?:https?:\/\/|www\.|wa\.me\/|chat\.whatsapp\.com\/|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)/i;

// Commands whose whole point is a URL/media link. Antilink must not delete
// them for ordinary members, otherwise the bot's own downloaders stop working.
const LINK_COMMANDS = new Set([
  "play", "music", "song", "mp3", "ytmusic", "ytmp3", "video", "doc",
  "tiktok", "tt", "tkdl", "instagram", "ig", "igdl", "facebook", "fb", "fbdl",
  "mediafire", "mf", "mfdl", "ytsearch", "musicsearch", "search", "generate-song"
]);

// ========================== DATABASE ==========================
// paidUsers is now per-session — loaded inside handler after botPhoneNum is known
// Legacy global kept as empty fallback so nothing breaks before botPhoneNum resolves
const paidUsers = [];
const savePaidData = () => {};

// ── ANTI-DELETE MESSAGE CACHE ──────────────────────────────────────────────
// Stores recent messages keyed by session and message ID for anti-delete and anti-edit recovery
const messageCache = new Map();
// Short-lived references only; media is downloaded and saved only on an explicit owner request.
setInterval(() => {
  const cutoff = Date.now() - 20 * 60 * 1000; // keep 20 minutes for edit recovery
  for (const [id, data] of messageCache.entries()) {
    if (data.ts < cutoff) messageCache.delete(id);
  }
}, 60000);





const getBotName = (phoneNum) => {
  if (phoneNum) {
    const s = loadJSON(`./database/sessions/${phoneNum}/botSettings.json`, {});
    if (s.botName && /(?:mr\s+)?old\s+brand/i.test(s.botName)) { s.botName = config.botName; saveJSON(`./database/sessions/${phoneNum}/botSettings.json`, s); }
    if (s.botName) return s.botName;
  }
  return config.botName || "TALKLESS XMD";
};

const setBotName = (phoneNum, name) => {
  const dir = `./database/sessions/${phoneNum}`;
  ensureDir(dir);
  const p = `${dir}/botSettings.json`;
  const s = loadJSON(p, {});
  s.botName = name;
  saveJSON(p, s);
};

// Peel WhatsApp wrapper layers (ephemeral / view-once / doc-with-caption / edited) to reach the real content
const unwrapMessage = (msg) => {
  let cur = msg;
  for (let i = 0; i < 5 && cur; i++) {
    const inner =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.editedMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur;
};

// Return the media payload inside any WhatsApp view-once envelope.
const findViewOncePayload = (msg) => {
  let cur = msg;
  for (let i = 0; i < 6 && cur; i++) {
    const directType = contentTypeOf(cur);
    const directMedia = cur[directType];
    if (directMedia && (directMedia.viewOnce === true || directMedia.isViewOnce === true)) return cur;
    const payload = cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message;
    if (payload) return payload;
    cur = cur.ephemeralMessage?.message ||
      cur.editedMessage?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.message;
  }
  return null;
};

// getContentType skips "messageContextInfo" etc. — Object.keys(msg)[0] does not (that broke commands)
const contentTypeOf = (msg) => {
  try { return getContentType(msg) || ""; } catch { return ""; }
};

// Cache of sticker→command maps (re-read from disk only when the file changes)
const stickerCache = new Map();
const loadStickerCommands = (dbPath) => {
  try {
    const mtime = fs.existsSync(dbPath) ? fs.statSync(dbPath).mtimeMs : 0;
    const hit = stickerCache.get(dbPath);
    if (hit && hit.mtime === mtime) return hit.data;
    const data = mtime ? JSON.parse(fs.readFileSync(dbPath, "utf8") || "{}") : {};
    stickerCache.set(dbPath, { mtime, data });
    return data;
  } catch (e) {
    console.error("[StickerCmd] ❌ Failed to parse stickerCommands.json — using empty map:", e.message);
    return {};
  }
};

const getBody = (message) => {
  if (!message) return "";
  message = unwrapMessage(message);
  const type = contentTypeOf(message);
  try {
    if (type === "conversation") return message.conversation || "";
    if (type === "extendedTextMessage") return message.extendedTextMessage.text || "";
    if (type === "imageMessage") return message.imageMessage.caption || "";
    if (type === "videoMessage") return message.videoMessage.caption || "";
    if (type === "templateButtonReplyMessage") return message.templateButtonReplyMessage.selectedId || "";
    if (type === "buttonsResponseMessage") return message.buttonsResponseMessage.selectedButtonId || "";
    if (type === "listResponseMessage") return message.listResponseMessage.singleSelectReply?.selectedRowId || "";
    if (type === "interactiveResponseMessage") {
      const ir = message.interactiveResponseMessage;
      if (ir.nativeFlowResponseMessage?.paramsJson) {
        return JSON.parse(ir.nativeFlowResponseMessage.paramsJson).id || "";
      }
      return ir.body || "";
    }
  } catch (e) {
    return "";
  }
  return "";
};

const MEDIA_TYPES = new Set(["imageMessage", "videoMessage", "stickerMessage", "documentMessage"]);
const getQuotedMessage = (contextInfo = {}) => contextInfo.quotedMessage ? unwrapMessage(contextInfo.quotedMessage) : null;

const getMediaTarget = (message, contextInfo = {}) => {
  const quoted = getQuotedMessage(contextInfo);
  const quotedType = quoted ? contentTypeOf(quoted) : "";
  if (quoted && MEDIA_TYPES.has(quotedType)) {
    return { message: contextInfo.quotedMessage, content: quoted, type: quotedType, quoted: true };
  }
  const content = unwrapMessage(message) || message;
  const type = contentTypeOf(content);
  return MEDIA_TYPES.has(type) ? { message, content, type, quoted: false } : null;
};

const makeMediaDownloadMessage = (m, contextInfo, target) => {
  if (!target?.quoted) return m;
  return {
    ...m,
    key: {
      ...m.key,
      fromMe: false,
      id: contextInfo.stanzaId || `quoted-${Date.now()}`,
      participant: contextInfo.participant || m.key.participant
    },
    message: target.message
  };
};

const downloadTargetMedia = async (talkless, m, contextInfo, target) => {
  if (!target) throw new Error("Reply to an image, video, sticker, or document.");
  return downloadMediaMessage(makeMediaDownloadMessage(m, contextInfo, target), "buffer", {}, {
    logger: pino({ level: "silent" }),
    reuploadRequest: talkless.updateMediaMessage
  });
};

const parseStickerOptions = (args, botName) => {
  const raw = args.join(" ").trim();
  const [pack, author] = raw.split("|").map(v => v.trim());
  return {
    packname: (pack || botName || "TALKLESS XMD").slice(0, 50),
    author: (author || "TALKLESS XMD").slice(0, 50)
  };
};

const imageToSticker = async (buffer, crop = false) => sharp(buffer, { animated: true })
  .resize(512, 512, { fit: crop ? "cover" : "inside", withoutEnlargement: !crop })
  .webp({ quality: 78 })
  .toBuffer();

const videoToSticker = async (buffer, crop = false) => {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const input = path.join(os.tmpdir(), `talklessxmd-sticker-input-${stamp}.mp4`);
  const output = path.join(os.tmpdir(), `talklessxmd-sticker-output-${stamp}.webp`);
  try {
    fs.writeFileSync(input, buffer);
    await new Promise((resolve, reject) => {
      ffmpeg(input)
        .frames(1)
        .outputOptions(["-vf", crop ? "scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512" : "scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos", "-vcodec", "libwebp"])
        .format("webp")
        .on("end", resolve)
        .on("error", reject)
        .save(output);
    });
    return fs.readFileSync(output);
  } finally {
    try { fs.rmSync(input, { force: true }); } catch {}
    try { fs.rmSync(output, { force: true }); } catch {}
  }
};

const mediaToSticker = async (buffer, type, crop = false, options = {}) => {
  if (!["imageMessage", "videoMessage", "stickerMessage"].includes(type)) {
    throw new Error("Only image, video, or sticker media can be converted.");
  }
  return new Sticker(buffer, {
    pack: options.packname || "TALKLESS XMD",
    author: options.author || "TALKLESS XMD",
    type: crop ? StickerTypes.CROPPED : StickerTypes.DEFAULT,
    categories: ["✨"],
    quality: 78
  }).toBuffer();
};

const saveMediaFile = (botPhoneNum, buffer, type, fileName = "saved-media") => {
  const dir = `./database/sessions/${botPhoneNum}/saved-media`;
  ensureDir(dir);
  const ext = type === "stickerMessage" ? "webp" : type === "videoMessage" ? "mp4" : type === "documentMessage" ? "bin" : "png";
  const safeName = String(fileName).replace(/[^a-z0-9_-]/gi, "_").slice(0, 40) || "saved-media";
  const filePath = path.join(dir, `${Date.now()}-${safeName}.${ext}`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
};

const toRealPhoneNumber = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const domain = raw.includes("@") ? raw.split("@").pop().toLowerCase() : "";
  if (domain && !["s.whatsapp.net", "c.us", "whatsapp.net", "hosted"].includes(domain)) return "";
  const number = raw.split("@")[0].split(":")[0].replace(/\D/g, "");
  return number.length >= 7 ? number : "";
};

const pickTargetNumber = async (m, text, participants = [], sock) => {
  const _content = unwrapMessage(m.message);
  const _ctx = _content?.[contentTypeOf(_content)]?.contextInfo || {};
  const mentioned = _ctx.mentionedJid || [];
  const quoted = _ctx.participant;
  const targetJid = mentioned[0] || quoted;
  if (!targetJid) return toRealPhoneNumber(text);

  const directNumber = toRealPhoneNumber(targetJid);
  if (directNumber) return directNumber;

  const targetIdentity = normalizeJid(targetJid);
  const participant = participants.find((entry) =>
    [entry?.id, entry?.jid, entry?.lid].filter(Boolean).some((identity) => normalizeJid(identity) === targetIdentity)
  );
  for (const candidate of [participant?.phoneNumber, participant?.jid, participant?.id]) {
    const number = toRealPhoneNumber(candidate);
    if (number) return number;
  }

  const contactMap = sock?.store?.contacts || sock?.contacts || {};
  const contact = contactMap[targetJid] || contactMap[targetJid.replace(/:\d+(?=@)/, "")] || {};
  for (const candidate of [contact.phoneNumber, contact.phone, contact.jid]) {
    const number = toRealPhoneNumber(candidate);
    if (number) return number;
  }

  if (/@(?:hosted\.)?lid$/i.test(targetJid)) {
    try {
      const mappedJid = await sock?.signalRepository?.lidMapping?.getPNForLID?.(targetJid);
      return toRealPhoneNumber(mappedJid);
    } catch (error) {
      console.error("LID-to-phone lookup failed:", error?.message || error);
    }
  }
  return "";
};

// Group metadata cache (avoids a WhatsApp query on every single message → rate limits)
const groupMetaCache = new Map();
// Per-group throttles for moderation: re-reading the bot role and telling the
// group it lacks admin rights must not happen on every offending message.
const botRoleRefreshAt = new Map();
const moderationNoticeAt = new Map();
const spamTracker = new Map();   // chat|sender → [timestamps]
const getGroupMetadataCached = async (sock, jid, { force = false } = {}) => {
  const cacheKey = `${jidToNumber(sock?.user?.id)}|${jid}`;
  const hit = groupMetaCache.get(cacheKey);
  if (!force && hit && Date.now() - hit.ts < 60000) return hit.data;
  const data = await sock.groupMetadata(jid);
  groupMetaCache.set(cacheKey, { ts: Date.now(), data });
  return data;
};

const getCachedContactName = (sock, jid, message, cached = {}) => {
  const contacts = sock?.store?.contacts || sock?.contacts || {};
  const contact = contacts[jid] || contacts[jid?.replace(/:\d+(?=@)/, "")] || {};
  return String(
    contact.name || contact.notify || contact.verifiedName || contact.username ||
    cached.senderName || cached.senderUsername || message?.pushName || message?.key?.pushName || ""
  ).trim();
};
setInterval(() => {
  const cutoff = Date.now() - 5 * 60 * 1000;
  for (const [k, v] of groupMetaCache.entries()) if (v.ts < cutoff) groupMetaCache.delete(k);
  const throttleCutoff = Date.now() - 30 * 60 * 1000;
  for (const [k, ts] of botRoleRefreshAt.entries()) if (ts < throttleCutoff) botRoleRefreshAt.delete(k);
  for (const [k, ts] of moderationNoticeAt.entries()) if (ts < throttleCutoff) moderationNoticeAt.delete(k);
}, 120000);

// ========== PENDING SONG STORE (in-memory, expires after 2 minutes) ==========
const songRequests = new Map();
const fetchAudioBuffer = async (url) => {
  const response = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 60000,
    maxContentLength: 80 * 1024 * 1024,
    maxBodyLength: 80 * 1024 * 1024,
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  const buffer = Buffer.from(response.data);
  if (!buffer.length) throw new Error("The audio server returned an empty file");
  return buffer;
};
const toYoutubeUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)/i.test(raw)) return raw;
  const id = raw.match(/(?:[?&]v=|youtu\.be\/)([A-Za-z0-9_-]{6,})/)?.[1];
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
};

const normalizeMusicResult = (item, query) => {
  if (!item || typeof item !== "object") return null;
  const rawUrl = item.url || item.urlPath || item.webpage_url || item.webpageUrl || item.link;
  const url = toYoutubeUrl(rawUrl) || (item.id ? `https://www.youtube.com/watch?v=${item.id}` : null);
  if (!url) return null;
  return {
    title: item.title || item.name || query,
    url,
    author: { name: item.author?.name || item.uploaderName || item.uploader || item.channel?.name || "Unknown" },
    timestamp: item.timestamp || item.duration?.timestamp || (Number.isFinite(Number(item.duration))
      ? `${Math.floor(Number(item.duration) / 60)}:${String(Number(item.duration) % 60).padStart(2, "0")}` : ""),
    views: item.views || item.viewCount || 0
  };
};

const searchMusicVideo = async (query) => {
  try {
    const result = await searchSong(query);
      if (result) return { ...result, author: { name: result.author || "Unknown" }, timestamp: result.duration };
  } catch (error) {
    console.error("music search API failed:", error.message);
  }
  const instances = ["https://pipedapi.adminforge.de", "https://pipedapi.kavin.rocks"];
  for (const base of instances) {
    try {
      const { data } = await axios.get(`${base}/search`, {
        params: { q: query, filter: "videos" }, timeout: 5000,
        headers: { "User-Agent": "TALKLESS XMD-Music/1.0" }
      });
      // Piped has returned both a bare array and { items: [...] } over time.
      const candidates = Array.isArray(data)
        ? data
        : [data?.items, data?.results, data?.data, data?.videos].find(Array.isArray) || [];
      const item = candidates.find(v => v && (v.url || v.urlPath || v.webpage_url || v.id));
      const hit = normalizeMusicResult(item, query);
      if (hit) return hit;
    } catch (error) {
      console.error(`Piped search failed (${base}):`, error.message);
    }
  }
  return null;
};
const downloadYouTubeAudioDirect = (videoUrl) => new Promise((resolve, reject) => {
  if (!ytdl.validateURL(videoUrl)) return reject(new Error("Invalid YouTube video URL"));
  const chunks = [];
  let total = 0;
  const stream = ytdl(videoUrl, { quality: "highestaudio", filter: "audioonly", highWaterMark: 1 << 20 });
  stream.on("data", (chunk) => {
    total += chunk.length;
    if (total > 80 * 1024 * 1024) {
      stream.destroy(new Error("Audio file is too large for WhatsApp"));
      return;
    }
    chunks.push(chunk);
  });
  stream.once("end", () => total ? resolve(Buffer.concat(chunks)) : reject(new Error("YouTube returned an empty audio stream")));
  stream.once("error", reject);
});
let youtubeiClientPromise = null;
const downloadYouTubeAudioInnerTube = async (videoUrl) => {
  const videoId = String(videoUrl).match(/[?&]v=([A-Za-z0-9_-]{6,})|youtu\.be\/([A-Za-z0-9_-]{6,})/)?.[1]
    || String(videoUrl).match(/[?&]v=([A-Za-z0-9_-]{6,})|youtu\.be\/([A-Za-z0-9_-]{6,})/)?.[2];
  if (!videoId) throw new Error("Could not read the YouTube video ID");
  if (!youtubeiClientPromise) {
    youtubeiClientPromise = import("youtubei.js")
      .then(({ Innertube }) => Innertube.create({ generate_session_locally: true }))
      .catch((err) => { youtubeiClientPromise = null; throw err; });
  }
  const client = await youtubeiClientPromise;
  const stream = await client.download(videoId, { type: "audio", quality: "best", format: "mp4" });
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > 80 * 1024 * 1024) throw new Error("Audio file is too large for WhatsApp");
    chunks.push(buffer);
  }
  if (!total) throw new Error("InnerTube returned an empty audio stream");
  return Buffer.concat(chunks);
};
const downloadYouTubeAudioYtDlp = async (videoUrl) => {
  const output = path.join(os.tmpdir(), `talklessxmd-audio-${process.pid}-${Date.now()}.mp3`);
  try {
    await ytdlp(videoUrl, {
      output,
      format: "bestaudio[ext=m4a]/bestaudio/best",
      extractAudio: true,
      audioFormat: "mp3",
      audioQuality: "5",
      noPlaylist: true,
      noWarnings: true,
      preferFreeFormats: true,
      noCheckCertificates: true,
      geoBypass: true,
      retries: 3,
      fragmentRetries: 3,
      concurrentFragments: 1,
      socketTimeout: 30000
      ,extractorArgs: "youtube:player_client=android,web"
    });
    const buffer = fs.readFileSync(output);
    if (!buffer.length) throw new Error("yt-dlp returned an empty audio file");
    if (buffer.length > 80 * 1024 * 1024) throw new Error("Audio file is too large for WhatsApp");
    return buffer;
  } finally {
    try { fs.rmSync(output, { force: true }); } catch {}
  }
};
const downloadYouTubeAudio = async (videoUrl) => {
  try {
    return await downloadYouTubeAudioYtDlp(videoUrl);
  } catch (ytDlpErr) {
    console.error("yt-dlp audio failed:", ytDlpErr.message);
  }
  try {
    return await downloadYouTubeAudioDirect(videoUrl);
  } catch (directErr) {
    console.error("Direct YouTube audio failed:", directErr.message);
    return downloadYouTubeAudioInnerTube(videoUrl);
  }
};

const normalizeAudioForWhatsApp = async (buffer) => {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Audio buffer is empty");
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const input = path.join(os.tmpdir(), `talklessxmd-audio-input-${stamp}.bin`);
  const output = path.join(os.tmpdir(), `talklessxmd-audio-output-${stamp}.mp3`);
  try {
    fs.writeFileSync(input, buffer);
    await new Promise((resolve, reject) => {
      ffmpeg(input)
        .noVideo()
        .audioCodec("libmp3lame")
        .audioBitrate("128k")
        .format("mp3")
        .on("end", resolve)
        .on("error", reject)
        .save(output);
    });
    const normalized = fs.readFileSync(output);
    if (!normalized.length) throw new Error("FFmpeg returned an empty audio file");
    if (normalized.length > 80 * 1024 * 1024) throw new Error("Audio file is too large for WhatsApp");
    return normalized;
  } finally {
    try { fs.rmSync(input, { force: true }); } catch {}
    try { fs.rmSync(output, { force: true }); } catch {}
  }
};

const sendAudioBuffer = async (talkless, jid, buffer, quoted) => {
  const playableBuffer = await normalizeAudioForWhatsApp(buffer);
  const payload = {
    audio: playableBuffer,
    mimetype: "audio/mpeg",
    fileName: "TALKLESS XMD.mp3",
    ptt: false
  };
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await talkless.sendMessage(jid, payload, quoted ? { quoted } : undefined);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1200));
    }
  }
  throw lastError || new Error("WhatsApp rejected the audio message");
};

const friendlyMusicError = (error, fallback = "I could not play that song right now.") => {
  const message = String(error?.message || error || "").toLowerCase();
  if (/too large|file size/.test(message)) return "❌ That audio file is too large for WhatsApp. Try a shorter version.";
  if (/403|429|rate limit|temporarily unavailable|timed out|timeout|econn|socket|unavailable/.test(message)) {
    return "❌ The music service is temporarily unavailable. Please try again in a few seconds.";
  }
  if (/invalid data|empty audio|empty file|no download|not a playable/.test(message)) {
    return "❌ That result did not contain playable audio. Try another song title or a direct YouTube link.";
  }
  return `❌ ${fallback}`;
};

setInterval(() => {
  const now = Date.now();
  for (const [jid, data] of songRequests.entries()) {
    if (now - data.timestamp > 120000) songRequests.delete(jid);
  }
}, 30000);

// ========================== MAIN HANDLER ==========================
module.exports = async (talkless, m) => {
  let commandReactionTarget = null;
  try {
    const eventSender = m?.key?.remoteJid;
    if (!m.message && eventSender === "status@broadcast") {
      if (m.key.fromMe) return;
      const statusBotPhone = jidToNumber(talkless.user?.id);
      const statusDir = `./database/sessions/${statusBotPhone}`;
      const viewEnabled = loadJSON(`${statusDir}/autostatus.json`, { enabled: true }).enabled !== false;
      const likeEnabled = loadJSON(`${statusDir}/autolike.json`, { enabled: true }).enabled !== false;
      if (viewEnabled) await talkless.readMessages([m.key]).catch(() => {});
      const statusJidList = statusReactionRecipients(m.key, talkless);
      if (likeEnabled && statusOwnerJid(m.key) && statusJidList.length > 1) {
        const statusSettings = loadJSON(`${statusDir}/statusSettings.json`, { emojis: DEFAULT_STATUS_REACTIONS });
        const emojis = Array.isArray(statusSettings.emojis) && statusSettings.emojis.length ? statusSettings.emojis : DEFAULT_STATUS_REACTIONS;
        const emoji = emojis[Math.floor(Math.random() * emojis.length)];
        try {
          await talkless.sendMessage("status@broadcast", { react: { text: emoji, key: m.key } }, { statusJidList });
        } catch (error) {
          console.error("[TALKLESS XMD] status reaction failed:", error?.message || error);
        }
      }
      return;
    }
    if (!m.message) return;
    const message = m.message;
    const content = unwrapMessage(message) || message;   // real content, wrappers removed
    const type = contentTypeOf(content);
    const body = getBody(message).trim();
    const budy = getBody(message);
    const sender = m.key.remoteJid;
    if (!sender || typeof sender !== "string") return;

    // ── ANTI-DELETE: detect revoke protocol messages ─────────────────────
    if (type === "protocolMessage" && content.protocolMessage?.type === 0) {
      const revokedKey = content.protocolMessage.key;
      const sessionPhone = jidToNumber(talkless.user?.id);
      const cachedKey = revokedKey?.id ? `${sessionPhone}|${revokedKey.id}` : null;
      const cached = cachedKey ? messageCache.get(cachedKey) : null;
      if (cached) {
        const isGroup2 = sender.endsWith("@g.us");
        try {
          const _sessDir = `./database/sessions`;
          const _num = sessionPhone;

          const _ctx = {};

          const { chatId, senderJid, senderNum: _sNum, msgObj, caption } = cached;
          const _mt = msgObj ? contentTypeOf(msgObj) : null;
          let _groupName = "";
          if (isGroup2) {
            try {
              const _groupMeta = await getGroupMetadataCached(talkless, chatId);
              _groupName = String(_groupMeta?.subject || _groupMeta?.name || "").trim();
            } catch (e) {
              console.error("AntiDelete group metadata error:", e?.message);
            }
          }
          const _privateNumber = _sNum || jidToNumber(senderJid) || senderJid;
          const _privateName = !isGroup2
            ? (getCachedContactName(talkless, senderJid, m, cached) || "Unknown contact")
            : "";

          // Determine a human-readable media type label
          const _mediaLabel = _mt === "imageMessage" ? "🖼️ Image"
            : _mt === "videoMessage" ? "🎥 Video"
            : _mt === "audioMessage" ? (msgObj.audioMessage?.ptt ? "🎤 Voice Note" : "🎵 Audio")
            : _mt === "stickerMessage" ? "🩹 Sticker"
            : _mt === "documentMessage" ? "📄 Document"
            : _mt === "conversation" || _mt === "extendedTextMessage" ? `💬 Text: ${caption}`
            : "📎 Media";

          const notice =
            `🗑️ *Anti-Delete Alert*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            (isGroup2
              ? `👥 *Group:* ${_groupName || "Unknown group"}\n🆔 *Group JID:* ${chatId}\n`
              : `💬 *Chat:* Private\n📱 *Number:* +${_privateNumber}\n👤 *Name/Username:* ${_privateName}\n`) +
            `📌 *Type:* ${_mediaLabel}\n` +
            (caption && _mt !== "conversation" && _mt !== "extendedTextMessage" ? `📝 *Caption:* ${caption}\n` : "") +
            `⏰ *Time:* ${new Date().toLocaleString()}\n` +
            `━━━━━━━━━━━━━━━━━━━━`;

          // Helper: forward deleted media + notice to a destination DM JID
          const forwardToDM = async (destJid) => {
            // Anti-delete is intentionally private: never echo deleted content
            // to the original chat or to a group. The paired owner DM is the
            // only allowed destination.
            if (!destJid || !String(destJid).endsWith("@s.whatsapp.net")) return;
            if (isGroup2 && destJid === sender) return;
            try {
              const _fakeKey = { remoteJid: chatId, fromMe: false, id: revokedKey.id, participant: senderJid };
              if (_mt === "imageMessage") {
                try {
                  const _buf = await downloadMediaMessage(
                    { key: _fakeKey, message: msgObj }, "buffer", {},
                    { logger: pino({ level: "silent" }), reuploadRequest: talkless.updateMediaMessage }
                  );
                  await talkless.sendMessage(destJid, { image: _buf, caption: notice, contextInfo: _ctx });
                } catch { await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx }); }

              } else if (_mt === "videoMessage") {
                try {
                  const _buf = await downloadMediaMessage(
                    { key: _fakeKey, message: msgObj }, "buffer", {},
                    { logger: pino({ level: "silent" }), reuploadRequest: talkless.updateMediaMessage }
                  );
                  await talkless.sendMessage(destJid, { video: _buf, caption: notice, contextInfo: _ctx });
                } catch { await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx }); }

              } else if (_mt === "audioMessage") {
                try {
                  const _buf = await downloadMediaMessage(
                    { key: _fakeKey, message: msgObj }, "buffer", {},
                    { logger: pino({ level: "silent" }), reuploadRequest: talkless.updateMediaMessage }
                  );
                  await talkless.sendMessage(destJid, { audio: _buf, mimetype: "audio/mp4", ptt: !!msgObj.audioMessage?.ptt, contextInfo: _ctx });
                  await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx });
                } catch { await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx }); }

              } else if (_mt === "stickerMessage") {
                try {
                  const _buf = await downloadMediaMessage(
                    { key: _fakeKey, message: msgObj }, "buffer", {},
                    { logger: pino({ level: "silent" }), reuploadRequest: talkless.updateMediaMessage }
                  );
                  await talkless.sendMessage(destJid, { sticker: _buf, contextInfo: _ctx });
                  await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx });
                } catch { await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx }); }

              } else if (_mt === "documentMessage") {
                try {
                  const _buf = await downloadMediaMessage(
                    { key: _fakeKey, message: msgObj }, "buffer", {},
                    { logger: pino({ level: "silent" }), reuploadRequest: talkless.updateMediaMessage }
                  );
                  await talkless.sendMessage(destJid, {
                    document: _buf,
                    mimetype: msgObj.documentMessage?.mimetype || "application/octet-stream",
                    fileName: msgObj.documentMessage?.fileName || "deleted_file",
                    caption: notice,
                    contextInfo: _ctx
                  });
                } catch { await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx }); }

              } else {
                // text or other
                await talkless.sendMessage(destJid, { text: notice, contextInfo: _ctx });
              }
            } catch (e) { console.error("AntiDelete forwardToDM error:", e?.message); }
          };

          // Route only to this socket's local owner. Never scan or message another paired account.
          const _ownersList = loadJSON(`${_sessDir}/${_num}/owners.json`, []);
          const _ownerDigits = String(_ownersList[0] || _num).replace(/\D/g, "");
          const _ownerDmJid = _ownerDigits ? `${_ownerDigits}@s.whatsapp.net` : null;
          if (_ownerDmJid) {
            let enabled = true;
            if (isGroup2) {
              const _gFile = `${_sessDir}/${_num}/groups.json`;
              let _groups = {};
              if (fs.existsSync(_gFile)) {
                try { _groups = JSON.parse(fs.readFileSync(_gFile, "utf8") || "{}"); } catch { _groups = {}; }
              }
              enabled = (_groups[sender] || {}).antidelete !== false;
            } else {
              const _dmFile = `${_sessDir}/${_num}/dm_settings.json`;
              let _dmSettings = {};
              if (fs.existsSync(_dmFile)) {
                try { _dmSettings = JSON.parse(fs.readFileSync(_dmFile, "utf8") || "{}"); } catch { _dmSettings = {}; }
              }
              const _dmEntry = _dmSettings[sender] || _dmSettings["__global__"] || {};
              enabled = _dmEntry.antidelete !== false;
            }
            if (enabled) await forwardToDM(_ownerDmJid);
          }
        } catch (e) { console.error("AntiDelete resend error:", e?.message); }
        messageCache.delete(cachedKey);
      }
      return;
    }

    // ── CACHE this message for antidelete ────────────────────────────────
    if (m.key?.id && !m.key.fromMe && sender !== "status@broadcast") {
      const _isGrp = sender.endsWith("@g.us");
      const _sndr = _isGrp ? (m.key.participant || sender) : sender;
      const _sNum = _sndr.split("@")[0].split(":")[0].replace(/[^0-9]/g, "");
      const _mt = type;
      const _cap =
        content.conversation ||
        content.extendedTextMessage?.text ||
        content[_mt]?.caption || "";
      messageCache.set(`${jidToNumber(talkless.user?.id)}|${m.key.id}`, {
        ts: Date.now(),
        chatId: sender,
        senderJid: _sndr,
        senderNum: _sNum,
        senderName: String(m.pushName || m.key?.pushName || "").trim(),
        senderUsername: String(m.key?.participantAlt || m.key?.remoteJidAlt || "").trim(),
        msgObj: content,
        caption: _cap.slice(0, 200)
      });
    }

    const isGroup = sender.endsWith("@g.us");
    const contextInfo = (content && typeof content[type] === "object" && content[type]?.contextInfo) || {};

    // In a group the real sender is m.key.participant; in DMs it's the remoteJid itself
    const msgSender = isGroup ? (m.key.participant || sender) : sender;

    // Canonical numeric form of the sender (no domain, no device suffix)
    const senderNumber = normalizeJid(msgSender);
    const senderNum = normalizeJid(msgSender);
    const botJid    = normalizeJid(talkless.user?.id);           // pure digits, no suffix
     const botPhoneNum = jidToNumber(talkless.user?.id);          // digits only, string

    // Auto-read (owner switch). Marking read early also clears the unread badge.
    try {
      const autoRead = loadJSON(`./database/sessions/${botPhoneNum}/autoread.json`, { enabled: false });
      const stealth = loadJSON(`./database/sessions/${botPhoneNum}/stealth.json`, { enabled: false });
      if (autoRead.enabled === true && stealth.enabled !== true && !m.key.fromMe) {
        await talkless.readMessages([m.key]);
      }
    } catch (error) {
      console.error("autoread failed:", error?.message || error);
    }
    const botLid    = talkless.user?.lid ? normalizeJid(talkless.user.lid) : null;

    ensureDir(`./database/sessions/${botPhoneNum}`);

    // ═══════════════════════════════════════════════════════
    //  STATUS UPDATES: auto view & like (never reach the command logic)
    // ═══════════════════════════════════════════════════════
    if (sender === "status@broadcast") {
      if (m.key.fromMe) return;
      const _dir = `./database/sessions/${botPhoneNum}`;
      const _ownerJid = statusOwnerJid(m.key);
      if (_ownerJid) {
        const _entry = statusSaver.recordStatus(botPhoneNum, { key: m.key, content, ownerJid: _ownerJid, pushName: m.pushName });
        if (_entry && loadJSON(`${_dir}/autosavestatus.json`, { enabled: false }).enabled === true) {
          statusSaver.deliver(talkless, botPhoneNum, _entry).catch((e) => console.error("[TALKLESS XMD] auto-save status failed:", e.message));
        }
      }
        const _view = loadJSON(`${_dir}/autostatus.json`, { enabled: true }).enabled !== false;
        const _like = loadJSON(`${_dir}/autolike.json`, { enabled: true }).enabled !== false;
      if (_view) {
        try { await talkless.readMessages([m.key]); } catch (e) {}
      }
      const _statusOwner = statusOwnerJid(m.key);
      const _statusJids = statusReactionRecipients(m.key, talkless);
      if (_like && _statusOwner && _statusJids.length > 1) {
        const _ss = loadJSON(`${_dir}/statusSettings.json`, { emojis: DEFAULT_STATUS_REACTIONS, emoji: DEFAULT_STATUS_REACTIONS[0] });
        const _reactionEmojis = Array.isArray(_ss.emojis) && _ss.emojis.length ? _ss.emojis : DEFAULT_STATUS_REACTIONS;
        const _reaction = _reactionEmojis[Math.floor(Math.random() * _reactionEmojis.length)] || _ss.emoji || "❤️";
        try {
          await talkless.sendMessage("status@broadcast", {
            react: { text: _reaction, key: m.key }
          }, { statusJidList: _statusJids });
        } catch (e) {
          console.error("[TALKLESS XMD] status reaction failed:", e.message);
        }
      } else if (_like && !_statusOwner) {
        console.warn("[TALKLESS XMD] cannot react to status: owner JID missing", m.key?.id || "no-status-id");
      }
      return;
    }

    // ==================== OWNER DETECTION ====================
    // "owner" = the number linked to this bot session + any numbers in owners.json
    

    // The bot's own linked number is always an owner
    const botOwnerNumber = normalizeJid(talkless.user?.id);
    const configOwnerNumber = normalizeJid(String(config.whatsappOwner || ""));
    const ownersList = loadJSON(`./database/sessions/${botPhoneNum}/owners.json`, []).map(num => normalizeJid(String(num)));
    const ownerNumbers = [
      botOwnerNumber,
      configOwnerNumber,
      ...(botLid ? [botLid] : []),
      ...ownersList,
    ].filter(Boolean);

    // Every id this sender may appear under (phone JID, @lid, alt fields set by newer WhatsApp versions)
    const senderJids = [
      msgSender,
      m.key.participantAlt,
      m.key.remoteJidAlt,
      m.key.senderPn,
      m.key.participantPn,
      m.key.remoteJid,
      m.participant
    ]
      .filter(Boolean)
      .map(String);
    const senderIds = senderJids.map(normalizeJid).filter(Boolean);

    // When WhatsApp exposes only an @lid identity, use the paired session's
    // local mapping database so phone-based owner/sudo lists still work.
    const lidMapping = talkless.signalRepository?.lidMapping;
    if (typeof lidMapping?.getPNForLID === "function") {
      for (const jid of new Set(senderJids.filter((value) => /@(?:hosted\.)?lid$/i.test(value)))) {
        try {
          const phoneJid = await lidMapping.getPNForLID(jid);
          const phoneNumber = normalizeJid(phoneJid);
          if (phoneNumber && !senderIds.includes(phoneNumber)) senderIds.push(phoneNumber);
        } catch (error) {
          console.error("Sender LID lookup failed:", error?.message || error);
        }
      }
    }

    const sudoList = loadJSON(`./database/sessions/${botPhoneNum}/sudo.json`, []);
    const sudoNumbers = Array.isArray(sudoList) ? sudoList.map((num) => normalizeJid(String(num))).filter(Boolean) : [];
    const sessionIdentityIds = new Set([
      botPhoneNum,
      botOwnerNumber,
      botLid,
      talkless.user?.jid,
      talkless.user?.phoneNumber
    ].map((value) => normalizeJid(String(value || ""))).filter(Boolean));
    const isPairedSession = m.key.fromMe || senderIds.some((id) => sessionIdentityIds.has(id));
    const isSessionSudo = senderIds.some((id) => sudoNumbers.includes(id));
    
    const isOwner =
      m.key.fromMe ||                          // message sent by the bot itself
      senderIds.some((id) => ownerNumbers.includes(id));
    const isSudo = !isOwner && isSessionSudo;
    // Works for both groups (uses participant) and DMs (uses remoteJid)

    
    const STICKER_DB_PATH = `./database/sessions/${botPhoneNum}/stickerCommands.json`;
    const EMOJI_DB_PATH = `./database/sessions/${botPhoneNum}/emojiCommands.json`;
    let stickerCommands = loadStickerCommands(STICKER_DB_PATH);
    let emojiCommands = loadJSON(EMOJI_DB_PATH, { "😫": "hidetag" });
    if (!emojiCommands || typeof emojiCommands !== "object" || Array.isArray(emojiCommands)) emojiCommands = { "😫": "hidetag" };

     // sender's number is in owner list
    const settingsPath = `./database/sessions/${botPhoneNum}/settings.json`;
    // prefix handling
    const sessionSettings = loadJSON(`./database/sessions/${botPhoneNum}/settings.json`, {});
    const customPrefix = sessionSettings.customPrefix; // undefined = never set, "" = none mode, "x" = custom
    const noPrefixMode = customPrefix === "";           // explicitly set to none via .setprefix none
    const prefixFree = sessionSettings.prefixFree === true;

    let prefix = ".";
    let isCmd = false;
    let command = "";
    let args = [];

    if (noPrefixMode) {
      // No-prefix mode is private-chat only; in groups it would make every
      // paired bot treat the same ordinary message as a command.
      prefix = "";
      isCmd = !isGroup && budy.trim().length > 0;
      command = isCmd ? budy.trim().split(/ +/).shift().toLowerCase() : "";
      args = isCmd ? budy.trim().split(/ +/).slice(1) : [];
    } else if (customPrefix) {
      // Custom prefixes are exclusive: do not fall back to the default prefix,
      // otherwise two bots in one group would still execute the same command.
      const escaped = customPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`^${escaped}`).test(budy)) {
        prefix = customPrefix;
      } else {
        prefix = customPrefix;
      }
      isCmd = budy.length > 0 && budy.startsWith(prefix);
      command = isCmd ? budy.slice(prefix.length).trim().split(/ +/).shift().toLowerCase() : "";
      args = isCmd ? budy.slice(prefix.length).trim().split(/ +/).slice(1) : [];
    } else {
      // Default: use config.prefix regex or "." fallback
      prefix = config.prefix?.test?.(budy) ? budy.match(config.prefix)[0] : ".";
      isCmd = budy.length > 0 && budy.startsWith(prefix);
      command = isCmd ? budy.slice(prefix.length).trim().split(/ +/).shift().toLowerCase() : "";
      args = isCmd ? budy.slice(prefix.length).trim().split(/ +/).slice(1) : [];
    }

    // Bare commands work in private chats by default; groups require each
    // session's prefix unless that session explicitly enables prefix-free mode.
    const bareWords = budy.trim().split(/\s+/);
    const bareCommand = (bareWords.shift() || "").toLowerCase();
    const bareArgs = bareWords;
    const knownBareCommand = ["play", "music", "song", "mp3", "ytmusic", "doc", "audio", "cancel", "vv", "addsticker", "sticker", "s", "stiker", "tosticker", "take", "steal", "toimg", "toimage", "save", "savemedia", "savestatus", "pair", "delpair", "image", "img", "createimage", "genimage", "imagine"].includes(bareCommand) || groupAdmin.has(bareCommand) || talklessCommands.has(bareCommand);
    // No legacy brand aliases: only registered commands are accepted.
    if (!isCmd && knownBareCommand && (prefixFree || !isGroup)) {
      prefix = "";
      isCmd = true;
      command = bareCommand;
      args = bareArgs;
    }

    // Accept both `.kickall` and the natural `.kick all` spelling.
    if (isCmd && command === "kick" && String(args[0] || "").toLowerCase() === "all") {
      command = "kickall";
      args = args.slice(1);
    }

    const text = args.join(" ");

    const senderPureNumber = jidToNumber(msgSender);

    // ── PER-SESSION paidUsers ────────────────────────────────────────────
    const sessionPaidPath = `./database/sessions/${botPhoneNum}/paid.json`;
    const sessionPaidUsers = loadJSON(sessionPaidPath, []);
    const saveSessionPaid = () => saveJSON(sessionPaidPath, sessionPaidUsers);

    const isPaid =
      sessionPaidUsers.includes(msgSender) ||
      sessionPaidUsers.includes(senderPureNumber) ||
      sessionPaidUsers.includes(normalizeJid(msgSender)) ||
      isOwner || isSudo;

    const botName = getBotName(botPhoneNum);
    const reply = async (txt) => talkless.sendMessage(sender, { text: txt });

    // ==================== GROUP METADATA ====================
    // Hoisted so groupAdmins and participants are available everywhere below
    let isAdmin    = false;
    let isBotAdmin = false;
    let botRole    = "unknown";
    let botAdminKnown = false;
    let groupMetadataError = "";
    let groupAdmins    = [];
    let participants   = [];

    // Every identity the bot itself may be listed under (phone JID, @lid, device suffix).
    const botIdentityIds = moderation.identitySet(
      talkless.user?.id, talkless.user?.lid, talkless.user?.jid, talkless.user?.phoneNumber,
      botJid, botPhoneNum, botLid
    );

    const groupContextCommands = [
      ...groupAdmin.names,
      "mode", "antilink", "antisticker", "antiimage", "antitag", "antitagadmin",
      "antimentiongroup", "antiviewonce", "antipromote", "antidemote", "antibot",
      "antidelete", "antiedit", "chatbot", "addsticker", "add", "kick", "kickall", "promote", "demote", "pin", "unpin", "antiforward",
      "mute", "unmute", "tagall", "hidetag", "kickall", "link", "groupinfo", "members", "admins", "groupadmins", "tagadmins",
      "warn", "warnings", "listwarn", "warnlist", "resetwarn", "warnlimit", "botadmin", "botstatus",
      "setname", "setgroupname", "setdesc", "setgroupdesc", "revoke",
      "sudo", "sudolist", "listsudo", "addsudo", "sudoadd", "delsudo", "removesudo", "sudoremove"
    ];
    // Metadata is cached per session/group, so read it for every group message.
    // This keeps anti-mention/anti-forward checks accurate even when text such as
    // @everyone is interpreted as command-like input by the prefix parser.
    const needsGroupMetadata = isGroup;
    if (needsGroupMetadata) {
      try {
        const metadata = await getGroupMetadataCached(talkless, sender, { force: isCmd && (groupContextCommands.includes(command) || groupAdmin.has(command)) });
        participants = metadata.participants || [];

        // An admin can be listed by phone JID and/or @lid — collect every form
        groupAdmins = participants
          .filter(v => v.admin === true || v.admin === "admin" || v.admin === "superadmin")
          .flatMap(v => [v.id, v.jid, v.phoneNumber, v.lid])
          .filter(Boolean)
          .map(normalizeJid)
          .filter(Boolean);

        isAdmin    = senderIds.some((id) => groupAdmins.includes(id));
        // Sense the bot's own role from the live participant list. `known` tells
        // us whether the bot was actually found, so a stale list is not mistaken
        // for "not an admin".
        const sensedBot = moderation.botState(participants, botIdentityIds);
        isBotAdmin = sensedBot.isAdmin;
        botRole = sensedBot.role;
        botAdminKnown = sensedBot.known;
      } catch (e) {
        groupMetadataError = String(e?.message || e);
        console.error("groupMetadata error:", e.message);
      }
    }

    // ========== MODE SETTINGS (self / public) ==========
    
    const currentSettings = loadJSON(settingsPath, { publicMode: true, selfMode: false });
    // Normalize legacy files, but never let a stale publicMode=true override self mode.
    const selfMode = currentSettings.selfMode === true || currentSettings.mode === "self";
    const publicMode = !selfMode && (currentSettings.publicMode === true || currentSettings.mode === "public" || currentSettings.publicMode === undefined);
    // Private means silent for all ordinary incoming commands. Keep only the
    // paired owner’s explicit switch back to public available so the session
    // can be re-enabled without a restart; it replies only after PUBLIC is set.
    const switchesToPublic = isPairedSession && isCmd && (
      (command === "public") || (command === "mode" && String(args[0] || "").toLowerCase() === "public")
    );
    if (!publicMode && !switchesToPublic) return;

    // ========== TALKLESS XMD REPLY (plain bot reply) ==========
    const talklessreply = async (text) => {
    try {
        const chatId = sender; // ✅ validated JID (works in groups and private)
        await talkless.sendMessage(chatId, { text: smart(text) });
    } catch (err) {
        console.error("talklessreply error:", err);
        // ultimate fallback – raw text without any styling
        try {
            await talkless.sendMessage(sender, { text: text });
        } catch (e) {}
    }
};
const talklessreply2 = async (txt, { quoted = null, mentions = [] } = {}) => {
  const ctx = {
    externalAdReply: { title: botName.toUpperCase(), body: txt.slice(0, 60), sourceUrl: `https://wa.me/c/${botPhoneNum}`, mediaType: 1, showAdAttribution: true },
    mentionedJid: mentions,
    ...(quoted ? { stanzaId: quoted.key?.id, participant: quoted.key?.remoteJid, quotedMessage: quoted.message } : {}),
  };
  try {
    await talkless.sendMessage(sender, { text: txt, contextInfo: ctx }, { quoted });
  } catch {
    try { await talkless.sendMessage(sender, { text: txt }); } catch {}
  }
};
    const getMenuPic = () => {
      const customMenuPic = `./database/sessions/${botPhoneNum}/menu.jpg`;
      const defaultMenuPic = "./media/talkless-xmd-brand.jpg";
      return fs.existsSync(customMenuPic) ? customMenuPic : defaultMenuPic;
    };
    const sessionFile = (name) => `./database/sessions/${botPhoneNum}/${name}`;

    const getGroupSettings = (groupJid) => {
      const groups = loadJSON(sessionFile("groups.json"), {});
      return groups[groupJid] || {};
    };

    const setGroupSetting = (groupJid, key, value) => {
      const groups = loadJSON(sessionFile("groups.json"), {});
      if (!groups[groupJid]) groups[groupJid] = {};
      groups[groupJid][key] = value;
      saveJSON(sessionFile("groups.json"), groups);
    };

    const getWarns = (groupJid, userJid) => {
      const warns = loadJSON(sessionFile("warns.json"), {});
      return (warns[groupJid] && warns[groupJid][userJid]) || 0;
    };

    const addWarn = (groupJid, userJid) => {
      const warns = loadJSON(sessionFile("warns.json"), {});
      if (!warns[groupJid]) warns[groupJid] = {};
      // Keep the stored counter bounded so a member who keeps breaking the same
      // rule (and cannot be removed yet) does not accumulate a runaway count.
      const next = Math.min(moderation.MAX_WARN_LIMIT, (warns[groupJid][userJid] || 0) + 1);
      warns[groupJid][userJid] = next;
      saveJSON(sessionFile("warns.json"), warns);
      return next;
    };

    const resetWarn = (groupJid, userJid) => {
      const warns = loadJSON(sessionFile("warns.json"), {});
      if (warns[groupJid]) warns[groupJid][userJid] = 0;
      saveJSON(sessionFile("warns.json"), warns);
    };
    const listWarns = (groupJid) => {
      const warns = loadJSON(sessionFile("warns.json"), {});
      return Object.entries(warns[groupJid] || {}).filter(([, count]) => Number(count) > 0);
    };

    const getToggle = (name) => loadJSON(sessionFile(`${name}.json`), {
      enabled: ["autostatus", "autolike"].includes(name)
    });
    const setToggle = (name, enabled) => saveJSON(sessionFile(`${name}.json`), { enabled, configured: true });

    const getChatbotStatus = (chatId) => {
      const chatbot = loadJSON(sessionFile("chatbot.json"), {});
      return chatbot[chatId] || false;
    };

    const setChatbotStatus = (chatId, enabled) => {
      const chatbot = loadJSON(sessionFile("chatbot.json"), {});
      if (enabled) chatbot[chatId] = true;
      else delete chatbot[chatId];
      saveJSON(sessionFile("chatbot.json"), chatbot);
    };

    async function handleAutoTyping() {
      const cfg = getToggle("autotyping");
      if (!cfg.enabled || m.key.fromMe || !budy) return;
      try {
        await talkless.sendPresenceUpdate("composing", sender);
        setTimeout(() => talkless.sendPresenceUpdate("paused", sender).catch(() => {}), 10000);
      } catch (e) {}
    }

    async function showRecordingPresence(kind) {
      const cfg = getToggle(kind === "audio" ? "autorecord_audio" : "autorecord_video");
      if (!cfg.enabled || m.key.fromMe) return;
      try {
        await talkless.sendPresenceUpdate("recording", sender);
        setTimeout(() => talkless.sendPresenceUpdate("paused", sender).catch(() => {}), 10000);
      } catch (e) {}
    }

    const chatMemory = { messages: new Map(), userInfo: new Map() };
    const storySessions = new Map();
    const funnyStoryReply = (prompt, turn) => {
      const ideas = [
        `A brave chicken named Kevin heard “${prompt || "hello TALKLESS XMD"}” and immediately applied for a job as a spaceship captain.`,
        `Kevin pressed the big red button, but instead of launching the rocket, it ordered 400 bananas.`,
        `The bananas formed a tiny committee and voted Kevin “Most Likely to Panic Before Breakfast.”`,
        `Kevin gave a speech, slipped on a banana, and accidentally discovered the secret moon elevator.`,
        `On the moon, the aliens laughed so hard they made Kevin their official Minister of Funny Emergencies.`,
        `Kevin returned home with one rule: never trust a button that looks too confident. The end... for now!`
      ];
      return `😂 *Funny Story — Part ${turn}*\n\n${ideas[(turn - 1) % ideas.length]}\n\nReply with anything to continue the adventure!`;
    };
    function extractUserInfo(userMessage) {
      const info = {};
      const low = userMessage.toLowerCase();
      if (low.includes("my name is")) info.name = userMessage.split(/my name is/i)[1]?.trim().split(" ")[0];
      if (low.includes("i am") && low.includes("years old")) info.age = userMessage.match(/\d+/)?.[0];
      if (low.includes("i live in") || low.includes("i am from")) {
        info.location = userMessage.split(/(?:i live in|i am from)/i)[1]?.trim().split(/[.,!?]/)[0];
      }
      return info;
    }

    async function getAIResponse(userMessage, userContext) {
      try {
        return await askChatbot(userMessage, {
          botName,
          history: userContext.messages,
          userInfo: userContext.userInfo,
          timeoutMs: 10000
        });
      } catch (error) {
        console.error("chatbot provider failed:", error.message);
        return null;
      }
    }

    async function handleChatbotResponse() {
      if (m.key.fromMe || isCmd || !budy) return;


      const botJids = [
        botJid,
        botLid,
        botPhoneNum ? `${botPhoneNum}@s.whatsapp.net` : "",
        botPhoneNum ? `${botPhoneNum}@whatsapp.net` : ""
      ]
        .filter(Boolean)
        .map(normalizeJid);

      let shouldReply = !isGroup;
      let cleanedMessage = budy;

      if (isGroup) {
        const mentionedJid = contextInfo.mentionedJid || [];
        const quotedParticipant = contextInfo.participant;
        const isBotMentioned =
          mentionedJid.some((jid) => botJids.includes(normalizeJid(jid))) ||
          cleanedMessage.includes(`@${botPhoneNum}`);
        const isReplyToBot = quotedParticipant && botJids.includes(normalizeJid(quotedParticipant));
        shouldReply = isBotMentioned || isReplyToBot;
        cleanedMessage = cleanedMessage.replace(new RegExp(`@${botPhoneNum}`, "g"), "").trim();
      }

      if (!shouldReply || !cleanedMessage) return;

      if (storySessions.has(msgSender)) {
        const story = storySessions.get(msgSender);
        story.turn += 1;
        story.lastMessage = cleanedMessage;
        await talkless.sendMessage(sender, { text: funnyStoryReply(cleanedMessage, story.turn) });
        return;
      }

      if (!getChatbotStatus(sender)) return;

      if (!chatMemory.messages.has(msgSender)) {
        chatMemory.messages.set(msgSender, []);
        chatMemory.userInfo.set(msgSender, {});
      }

      const userInfo = extractUserInfo(cleanedMessage);
      if (Object.keys(userInfo).length) {
        chatMemory.userInfo.set(msgSender, {
          ...chatMemory.userInfo.get(msgSender),
          ...userInfo
        });
      }

      const messages = chatMemory.messages.get(msgSender);
      messages.push(cleanedMessage);
      if (messages.length > 20) messages.shift();

      try {
        await talkless.sendPresenceUpdate("composing", sender);
        if (!isOwner) await new Promise((r) => setTimeout(r, 400));
      } catch (e) {}

      const response = await getAIResponse(cleanedMessage, {
        messages: chatMemory.messages.get(msgSender),
        userInfo: chatMemory.userInfo.get(msgSender)
      });

      await talkless.sendMessage(sender, { text: response || "Hmm, I am having trouble replying right now." });
    }

    // Typing indicators are best-effort and must never hold up a response.
    handleAutoTyping().catch(() => {});

    // Auto-record is a visual recording-presence indicator for incoming audio/video.
    // It does not download or forward the sender's media.
    if (!m.key.fromMe && type === "audioMessage" && getToggle("autorecord_audio").enabled) {
      await showRecordingPresence("audio");
    }

    if (!m.key.fromMe && type === "videoMessage" && getToggle("autorecord_video").enabled) {
      await showRecordingPresence("video");
    }

    if (isGroup) {
      const gs = getGroupSettings(sender);
      const vOnce = findViewOncePayload(message);

      if (vOnce && gs.antiviewonce) {
        const vType = contentTypeOf(vOnce);
        try {
          // Keep the original envelope for Baileys media decryption; stripping
          // the view-once wrapper can make newer V2 media fail to download.
          const fakeMsg = { ...m, message };
          const buffer = await downloadMediaMessage(fakeMsg, "buffer", {}, {
            logger: pino({ level: "silent" }),
            reuploadRequest: talkless.updateMediaMessage
          });
          const caption = `👁️ *Anti-view-once repost*\nVisible repost for group moderation.\nFrom: @${senderNumber}`;

          if (vType === "imageMessage") {
            await talkless.sendMessage(sender, { image: buffer, caption, mentions: [msgSender] });
          } else if (vType === "videoMessage") {
            await talkless.sendMessage(sender, { video: buffer, caption, mentions: [msgSender] });
          } else if (vType === "audioMessage") {
            await talkless.sendMessage(sender, { audio: buffer, mimetype: "audio/mp4", ptt: false, mentions: [msgSender] });
          }
        } catch (e) {
          console.error("AntiViewOnce error:", e.message);
        }
      }

      // Anti-tag / anti-group-mention / antilink enforcement happens once, in the
      // unified block below — it shares one warn counter and one admin check.
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STICKER COMMAND SYSTEM — DETECTION MIDDLEWARE
    // PLACEMENT: Before the `if (!isCmd) return;` guard, so sticker-triggered
    //            commands reach the switch() block.
    //
    // How it works:
    //  1. Checks if the incoming message is a sticker (direct send).
    //  2. Extracts fileSha256 — the unique fingerprint of every WhatsApp sticker.
    //  3. Base64-encodes it so it is safe to use as a JSON object key.
    //  4. Looks it up in the current session's stickerCommands.json file.
    //  5. If a match is found, it overwrites `command` so the switch() block
    //     runs exactly as if the user had typed that command with the prefix.
    // ─────────────────────────────────────────────────────────────────────────
    if (content?.stickerMessage) {
        // fileSha256 uniquely identifies a sticker — base64 makes it a safe JSON key
        const rawSha = content.stickerMessage.fileSha256;
        if (rawSha) {
            stickerCommands = loadStickerCommands(STICKER_DB_PATH);
                    const mappedCommand = stickerCommands[Buffer.from(rawSha).toString("base64")];
            if (mappedCommand) {
                // Run the mapped command exactly as if it had been typed
                command = mappedCommand;
                isCmd = true;
            }
        }
    }

    // ═══════════════════════════════════════════════════════
    //  GROUP ANTI-ENFORCEMENT — antilink / antisticker / antiimage /
    //  antiforward / antitag / antitagadmin / antimentiongroup
    //
    //  One shared engine so every protection behaves the same way:
    //    off    → nothing
    //    delete → delete the message + a short notice
    //    warn   → delete + warn, remove the member on the LAST warning
    //    kick   → delete + remove immediately
    //  The warn threshold is per group (`.warnlimit`, default 3) and the bot
    //  senses its own admin role — refreshing the list once — before acting.
    // ═══════════════════════════════════════════════════════
    if (isGroup && !m.key.fromMe && !isOwner && !isAdmin) {
      const _gs = getGroupSettings(sender);
      const warnLimit = moderation.warnLimitOf(_gs);
      const warnStore = { getWarns, addWarn, resetWarn };
      // Verify against a fresh group list before giving up on moderation:
      // the bot may have been promoted within the metadata cache window.
      // At most one live check per group every 30s.
      const refreshBotRole = async () => {
        const lastCheck = botRoleRefreshAt.get(sender) || 0;
        if (Date.now() - lastCheck < 30 * 1000) return isBotAdmin;
        botRoleRefreshAt.set(sender, Date.now());
        try {
          const metadata = await getGroupMetadataCached(talkless, sender, { force: true });
          participants = metadata.participants || participants;
          const sensed = moderation.botState(participants, botIdentityIds);
          isBotAdmin = sensed.isAdmin;
          botRole = sensed.role;
          botAdminKnown = sensed.known;
        } catch (error) {
          console.error("bot admin re-check failed:", error?.message || error);
        }
        return isBotAdmin;
      };

      // Shared delete / warn / warn-limit / kick engine.
      const enforce = moderation.createEnforcer({
        chatId: sender,
        send: (payload) => talkless.sendMessage(sender, payload),
        messageKey: m.key,
        senderJid: msgSender,
        participants: () => participants,
        warnStore,
        warnLimit,
        removeMember: (jid) => talkless.groupParticipantsUpdate(sender, [jid], "remove"),
        isBotAdminNow: () => isBotAdmin,
        botRoleKnown: () => botAdminKnown,
        refreshBotRole,
        notifyOnce: (key) => {
          const cacheKey = `${sender}|${key}`;
          const last = moderationNoticeAt.get(cacheKey) || 0;
          if (Date.now() - last < 5 * 60 * 1000) return false;
          moderationNoticeAt.set(cacheKey, Date.now());
          return true;
        }
      });

      // ── ANTILINK (legacy boolean `true` = warn) ────────────
      const _antilinkMode = _gs.antilink === true ? "warn" : _gs.antilink;
      const _isLinkCommand = isCmd && LINK_COMMANDS.has(command);
      if (_antilinkMode && _antilinkMode !== "off" && !_isLinkCommand) {
        if (URL_REGEX.test(String(budy || ""))) {
          await enforce(_antilinkMode, "sending links");
          return;
        }
      }

      // ── ANTISTICKER ───────────────────────────────────────
      // A sticker mapped to a command via .addsticker keeps working.
      const _isCommandSticker = !!content.stickerMessage && isCmd && !!command;
      const _antistickerMode = _gs.antisticker;
      if (_antistickerMode && _antistickerMode !== "off" && _antistickerMode !== false && !_isCommandSticker) {
        if (content.stickerMessage) {
          await enforce(_antistickerMode, "sending stickers");
          return;
        }
      }

      // ── ANTIIMAGE ─────────────────────────────────────────
      const _antiimageMode = _gs.antiimage;
      if (_antiimageMode && _antiimageMode !== "off" && _antiimageMode !== false) {
        if (content.imageMessage && !content.imageMessage?.gifPlayback) {
          await enforce(_antiimageMode, "posting images");
          return;
        }
      }

      // ── ANTIFORWARD ───────────────────────────────────────
      const _antiforwardMode = _gs.antiforward === true ? "warn" : _gs.antiforward;
      const _forwardContext = { ...(content.messageContextInfo || {}), ...(contextInfo || {}) };
      const _isForwarded = _forwardContext.isForwarded === true || Number(_forwardContext.forwardingScore || 0) > 0;
      if (_antiforwardMode && _antiforwardMode !== "off" && _isForwarded) {
        await enforce(_antiforwardMode, "forwarding messages");
        return;
      }

      // ── ANTIAUDIO / ANTIGIF / ANTIVIDEO (media type rules) ──
      const _antiaudioMode = _gs.antiaudio === true ? "warn" : _gs.antiaudio;
      if (_antiaudioMode && _antiaudioMode !== "off" && _antiaudioMode !== false) {
        if (content.audioMessage) { await enforce(_antiaudioMode, "audio messages"); return; }
      }
      const _antigifMode = _gs.antigif === true ? "warn" : _gs.antigif;
      if (_antigifMode && _antigifMode !== "off" && _antigifMode !== false) {
        const isGif = (content.videoMessage && content.videoMessage.gifPlayback) ||
                      (content.imageMessage && content.imageMessage.gifPlayback);
        if (isGif) { await enforce(_antigifMode, "GIFs"); return; }
      }
      const _antivideoMode = _gs.antivideo === true ? "warn" : _gs.antivideo;
      if (_antivideoMode && _antivideoMode !== "off" && _antivideoMode !== false) {
        if (content.videoMessage && !content.videoMessage.gifPlayback) { await enforce(_antivideoMode, "videos"); return; }
      }

      // ── ANTICONTACT (shared contact cards) ────────────────
      const _anticontactMode = _gs.anticontact === true ? "warn" : _gs.anticontact;
      if (_anticontactMode && _anticontactMode !== "off" && _anticontactMode !== false) {
        if (content.contactMessage || content.contactsArrayMessage) { await enforce(_anticontactMode, "contact cards"); return; }
      }

      // ── ANTIBADWORD (per-group banned words) ──────────────
      const _antibadwordMode = _gs.antibadword === true ? "warn" : _gs.antibadword;
      if (_antibadwordMode && _antibadwordMode !== "off" && _antibadwordMode !== false) {
        const banned = loadJSON(`./database/sessions/${botPhoneNum}/badwords.json`, {})[sender] || [];
        const body = String(budy || "").toLowerCase();
        const hit = banned.find((word) => word && body.includes(String(word).toLowerCase()));
        if (hit) { await enforce(_antibadwordMode, `banned words (${hit})`); return; }
      }

      // ── ANTISPAM (burst rate limit) ───────────────────────
      const _antispamMode = _gs.antispam === true ? "warn" : _gs.antispam;
      if (_antispamMode && _antispamMode !== "off" && _antispamMode !== false && !isCmd) {
        const key = `${sender}|${msgSender}`;
        const now = Date.now();
        const burst = (spamTracker.get(key) || []).filter((ts) => now - ts < 8000);
        burst.push(now);
        spamTracker.set(key, burst);
        if (burst.length > 6) {
          spamTracker.set(key, []);
          await enforce(_antispamMode, "spamming");
          return;
        }
      }

      // ── Mentions used by anti-tag rules ───────────────────
      const _mentioned = new Set(
        (Array.isArray(contextInfo.mentionedJid) ? contextInfo.mentionedJid : [])
          .map(moderation.digits).filter(Boolean)
      );

      // ── ANTITAG (5+ mentions = mass tagging) ──────────────
      const _antitagMode = _gs.antitag === true ? "warn" : _gs.antitag;
      if (_antitagMode && _antitagMode !== "off" && _mentioned.size >= 5) {
        await enforce(_antitagMode, "mass-tagging");
        return;
      }

      // ── ANTITAGADMIN ──────────────────────────────────────
      const _antitagAdminMode = _gs.antitagadmin === true ? "warn" : _gs.antitagadmin;
      if (_antitagAdminMode && _antitagAdminMode !== "off") {
        const admins = moderation.adminJids(participants);
        if (admins.some((id) => _mentioned.has(id))) {
          await enforce(_antitagAdminMode, "tagging admins");
          return;
        }
      }

      // ── ANTIGROUP MENTION (@everyone / group mention / mass mention) ──
      const _antimentionMode = _gs.antimentiongroup === true ? "warn" : _gs.antimentiongroup;
      if (_antimentionMode && _antimentionMode !== "off" && _antimentionMode !== false) {
        const signal = moderation.groupMentionSignals({ text: budy, contextInfo, content, participants });
        if (signal.detected) {
          await enforce(_antimentionMode, moderation.mentionReasonLabel(signal.reason));
          return;
        }
      }
    }

    // Moderation ran first, so the bot never answers a message it is about to
    // delete or act on.
    await handleChatbotResponse();

    // Emoji command triggers are exact-match, persisted per bot session. The
    // default 😫 trigger performs a hidden group-wide tag; admins can remap it
    // with .addemoji 😫 kickall (or another registered command).
    const emojiTrigger = budy.trim();
    if (!isCmd && emojiTrigger && emojiCommands[emojiTrigger]) {
      command = normalizeTriggeredCommand(emojiCommands[emojiTrigger]);
      args = [];
      isCmd = true;
      prefix = "";
    }

    if (!isCmd) return;

    // Menu aliases that point at an existing implementation.
    const COMMAND_ALIASES = {
      play2: "play", video2: "video", video3: "video", igs: "instagram", igsc: "instagram",
      translate2: "translate", ipstalk: "iplookup", uguu: "tourl", viewonce: "vv",
      autodownloadstatus: "autosavestatus", setprofile: "setbotpp", all: "tagall",
      antitagadmins: "antitagadmin", myactivity: "myactivity"
    };
    if (COMMAND_ALIASES[command]) command = COMMAND_ALIASES[command];

    // Commands implemented directly in the switch below + everything in talkless.js
    const INLINE_COMMANDS = ["play", "music", "song", "mp3", "ytmusic", "doc", "audio", "cancel", "vv", "addsticker", "addemoji", "sticker", "s", "stiker", "tosticker", "take", "steal", "toimg", "toimage", "save", "savemedia", "savestatus", "pair", "delpair", "image", "img", "createimage", "genimage", "imagine"];
    if (!INLINE_COMMANDS.includes(command) && !groupAdmin.has(command) && !talklessCommands.has(command)) return;   // not one of ours → ignore quietly

    // Owner can switch individual commands off for this session (.disable <cmd>).
    const disabledCommands = loadJSON(`./database/sessions/${botPhoneNum}/disabled.json`, []);
    if (Array.isArray(disabledCommands) && disabledCommands.includes(command)) return;

    const ownerControlledGroupCommands = new Set([
      ...groupAdmin.names,
      "mode", "private", "public", "antilink", "antisticker", "antiimage", "antitag", "antitagadmin",
      "antimentiongroup", "antiviewonce", "antipromote", "antidemote", "antibot", "antidelete", "antiedit",
      "chatbot", "add", "kick", "kickall", "promote", "demote", "pin", "unpin", "mute", "unmute",
      "tagall", "tagadmins", "hidetag", "link", "groupinfo", "members", "admins", "warn", "warnings",
      "resetwarn", "warnlimit", "botadmin", "botstatus", "setname", "setdesc", "revoke", "lock", "unlock", "del"
    ]);
    // Group-scoped commands are delegated to the handlers, which sense the live
    // group admin list for the sender and the bot. Bot-wide switches stay with
    // the paired session so a group admin cannot reconfigure the bot itself.
    const groupScopedCommands = new Set([
      ...groupAdmin.names,
      "antilink", "antisticker", "antiimage", "antiforward", "antitag", "antitagadmin",
      "antimentiongroup", "antiviewonce", "antipromote", "antidemote", "antibot",
      "antiall", "antiaudio", "antigif", "antivideo", "anticontact", "antispam", "antibadword",
      "antiforeign", "antikickall", "antibody", "welcome", "goodbye", "setwelcome", "setgoodbye",
      "setcountry", "addbadword", "delbadword", "badwords"
    ]);
    const allowedAsGroupAdmin = isGroup && !isPairedSession && isAdmin && !groupMetadataError && groupScopedCommands.has(command);
    if (isGroup && ownerControlledGroupCommands.has(command) && !isPairedSession && !allowedAsGroupAdmin) {
      const refusal = groupScopedCommands.has(command)
        ? (groupMetadataError
            ? "⚠️ I couldn't read this group's admin list, so I can't check your admin rights right now. Please try again in a moment."
            : "🛡️ Admins only — ask a group admin to change this setting.")
        : "Sorry, my owner has to give me permission.";
      return talkless.sendMessage(sender, { text: refusal }, { quoted: m }).catch(() => {});
    }
    // Show the requested processing reaction, then replace it when dispatch finishes.
    commandReactionTarget = { sender, key: m.key };
    const reactToCommand = (emoji) => talkless.sendMessage(sender, {
      react: { text: emoji, key: m.key }
    }).catch(() => {});
    await reactToCommand("👣");

    // ========== COMMANDS ==========
    const startTime = Date.now();
    const songKey = `${botPhoneNum}|${sender}|${msgSender}`;   // one pending song per person, even inside groups

    // Everything a talkless.js command may need
    const getGroupTargets = (rawArgs = args) => {
      const ids = [
        ...(contextInfo.mentionedJid || []),
        ...(contextInfo.participant ? [contextInfo.participant] : []),
        ...rawArgs.map((value) => {
          const cleaned = String(value || "").replace(/[^0-9]/g, "");
          return cleaned.length >= 7 ? `${cleaned}@s.whatsapp.net` : null;
        })
      ].filter(Boolean);
      return [...new Set(ids)];
    };

    const commandCtx = {
      talkless, m, sender, msgSender, senderNumber, isGroup, isOwner, isSudo, canControl: isOwner || isSudo, isAdmin, isBotAdmin, groupMetadataError,
      groupAdmins, participants, text, args, prefix, command, botName, botPhoneNum, startTime,
      botRole, botAdminKnown, getWarnLimit: () => moderation.warnLimitOf(getGroupSettings(sender)),
      contextInfo, getGroupTargets,
      // download the replied-to (or attached) media if it is one of the wanted kinds; null otherwise
      getMediaBuffer: async (kinds = ["imageMessage", "stickerMessage"]) => {
        const target = getMediaTarget(message, contextInfo);
        if (!target || !kinds.includes(target.type)) return null;
        if (target.type === "documentMessage") {
          const mime = String(target.content?.documentMessage?.mimetype || "");
          if (!(mime.startsWith("image/") || mime.startsWith("video/"))) return null;
        }
        return downloadTargetMedia(talkless, m, contextInfo, target);
      },
      groupParticipantsUpdate: (...params) => talkless.groupParticipantsUpdate(...params),
      groupSettingUpdate: (...params) => talkless.groupSettingUpdate(...params),
      groupInviteCode: (...params) => talkless.groupInviteCode(...params),
      reply, talklessreply, talklessreply2, getMenuPic, sessionFile,
      getToggle, setToggle, getGroupSettings, setGroupSetting, getWarns, addWarn, resetWarn, listWarns, getChatbotStatus, setChatbotStatus,
      loadJSON, saveJSON, setBotName,
      addOwner: (num) => { const file = sessionFile("owners.json"); const list = loadJSON(file, []); if (!list.includes(num)) { list.push(num); saveJSON(file, list); } },
      delOwner: (num) => { const file = sessionFile("owners.json"); const list = loadJSON(file, []); const idx = list.indexOf(num); if (idx >= 0) { list.splice(idx, 1); saveJSON(file, list); } },
      pickTargetNumber: (message, value) => pickTargetNumber(message, value, participants, talkless),
    };

    const saveLatestStatus = () => statusSaver.runSaveStatus({
      talkless, botNum: botPhoneNum, args, contextInfo, isOwner, prefix: prefix || ".",
      // always answer in the owner's own chat so a contact's chat or a group never sees saved statuses
      say: (txt) => talkless.sendMessage(`${botPhoneNum}@s.whatsapp.net`, { text: smart(txt) })
    });

    const runCommand = async () => {
    switch (command) {
      case "pair": {
        if (!isOwner) return talklessreply("⛔ Sorry — only this paired session's owner can request a pairing code.");
        if (isGroup) return talklessreply("🔒 Request pairing codes in the bot's private chat only.");
        const targetNumber = String(args[0] || "").replace(/\D/g, "");
        if (targetNumber.length < 7 || targetNumber.length > 15) return talklessreply(`Usage: ${prefix}pair <country-code number>`);
        if (targetNumber === botPhoneNum) return talklessreply("ℹ️ This number is already the current paired session.");
        const sessions = loadJSON("./database/paired.json", []);
        if (sessions.some((session) => session.number === targetNumber) || isSessionLinked(targetNumber)) {
          return talklessreply("⚠️ That number already has a linked session. Remove its existing pair first.");
        }
        try {
          const rawCode = await requestPairingCode(targetNumber, config.telegramOwner, botPhoneNum);
          const code = formatPairingCode(rawCode);
          if (!code) throw new Error("WhatsApp returned an invalid code.");
          return talklessreply(`📱 *PAIRING CODE* · +${targetNumber}\n\`${code}\`\nWhatsApp → Linked devices → Link a device → Link with phone number instead.\n⏳ Temporary. Enter it on that number's WhatsApp; keep it private.`);
        } catch (error) {
          console.error("WhatsApp pair command failed:", error.message);
          return talklessreply("❌ I couldn't create a pairing code. Check the number and try again.");
        }
      }
      case "delpair": {
        if (!isOwner) return talklessreply("⛔ Sorry — only this paired session's owner can delete a pair.");
        if (isGroup) return talklessreply("🔒 Delete paired sessions in the bot's private chat only.");
        const targetNumber = String(args[0] || "").replace(/\D/g, "");
        if (targetNumber.length < 7 || targetNumber.length > 15) return talklessreply(`Usage: ${prefix}delpair <country-code number>`);
        const sessions = loadJSON("./database/paired.json", []);
        const globalOwner = senderIds.includes(configOwnerNumber);
        const index = sessions.findIndex((session) => session.number === targetNumber &&
          (globalOwner || String(session.pairedByWhatsApp || "") === botPhoneNum));
        if (index < 0) return talklessreply("❌ Pair not found, or this session did not create it.");
        try { await require("./whatsapp").removeSession(targetNumber); }
        catch (error) { console.error("remove paired session failed:", error.message); }
        fs.rmSync(`./database/sessions/${targetNumber}`, { recursive: true, force: true });
        sessions.splice(index, 1);
        saveJSON("./database/paired.json", sessions);
        return talklessreply(`✅ Removed the pair for +${targetNumber}.`);
      }
      case "savestatus":
        return saveLatestStatus();
      // ------------------- PLAY (with interactive format choice) -------------------
      

      // ------------------- SIMPLE MENU -------------------
case "sticker":
case "s":
case "stiker":
case "sticker2":
case "cropsticker":
case "tosticker":
case "take":
case "steal": {
  const target = getMediaTarget(message, contextInfo);
  const documentType = target?.type === "documentMessage" ? String(target.content?.documentMessage?.mimetype || "") : "";
  const supportedDocument = documentType.startsWith("image/") || documentType.startsWith("video/");
  if (!target || (target.type === "documentMessage" && !supportedDocument)) return talklessreply(`🩹 Reply to an image, video, or sticker with ${prefix}${command}.\nOptional pack format: ${prefix}${command} Pack Name | Author`);
  try {
    await talklessreply("⏳ Making sticker…");
    const buffer = await downloadTargetMedia(talkless, m, contextInfo, target);
    const options = parseStickerOptions(args, botName);
    const mediaType = target.type === "documentMessage" ? (documentType.startsWith("video/") ? "videoMessage" : "imageMessage") : target.type;
    const stickerBuffer = await mediaToSticker(buffer, mediaType, command === "cropsticker", options);
    await talkless.sendMessage(sender, {
      sticker: stickerBuffer,
      mimetype: "image/webp"
    }, { quoted: m });
  } catch (error) {
    console.error(`${command} error:`, error.message);
    await talklessreply("❌ Sticker creation failed. Reply to an image or short video and retry.");
  }
  break;
}

case "stickerinfo": {
  const target = getMediaTarget(message, contextInfo);
  if (!target || target.type !== "stickerMessage") return talklessreply(`ℹ️ Reply to a sticker with ${prefix}stickerinfo.`);
  try {
    const buffer = await downloadTargetMedia(talkless, m, contextInfo, target);
    const metadata = await extractMetadata(buffer).catch(() => null);
    const info = target.content.stickerMessage || {};
    const pack = metadata?.["sticker-pack-name"] || info.packname || "Unknown pack";
    const author = metadata?.["sticker-pack-publisher"] || metadata?.["sticker-author-name"] || info.author || "Unknown creator";
    const animated = typeof info.isAnimated === "boolean" ? (info.isAnimated ? "Animated sticker" : "Static sticker") : "Type not detected";
    return talklessreply(`🧩 *STICKER INFO*\n📦 ${pack}\n✍️ ${author}\n🎞️ ${animated}`);
  } catch (error) {
    console.error("stickerinfo error:", error.message);
    return talklessreply("❌ I couldn't read this sticker's metadata. Try again with the original sticker.");
  }
}
case "toimg":
case "toimage": {
  const target = getMediaTarget(message, contextInfo);
  if (!target || target.type !== "stickerMessage") return talklessreply(`🖼️ Reply to a sticker with ${prefix}${command}.`);
  try {
    const buffer = await downloadTargetMedia(talkless, m, contextInfo, target);
    const image = await sharp(buffer).png().toBuffer();
    await talkless.sendMessage(sender, { image, mimetype: "image/png", caption: "🖼️ Sticker converted to PNG." }, { quoted: m });
  } catch (error) {
    console.error(`${command} error:`, error.message);
    await talklessreply("❌ I could not convert that sticker to an image.");
  }
  break;
}

case "save":
case "savemedia": {
  if (command === "save" && String(args[0] || "").toLowerCase() === "status") {
    args = args.slice(1);
    await saveLatestStatus();
    break;
  }
  const target = getMediaTarget(message, contextInfo);
  if (!target) return talklessreply(`💾 Reply to an image, video, sticker, or document with ${prefix}${command}.`);
  try {
    const buffer = await downloadTargetMedia(talkless, m, contextInfo, target);
    const filePath = saveMediaFile(botPhoneNum, buffer, target.type, args.join(" ") || "saved-media");
    const media = target.content?.[target.type] || {};
    const mimetype = media.mimetype || (target.type === "stickerMessage" ? "image/webp" : target.type === "videoMessage" ? "video/mp4" : "image/png");
    await talkless.sendMessage(sender, {
      document: buffer,
      mimetype,
      fileName: path.basename(filePath),
      caption: `💾 Saved media\n📁 ${path.basename(filePath)}`
    }, { quoted: m });
  } catch (error) {
    console.error(`${command} error:`, error.message);
    await talklessreply(`❌ Could not save that media: ${error.message || "download failed"}`);
  }
  break;
}

case "play":
case "music":
case "song":
case "mp3":
case "ytmusic":
case "ytmp3": {
  if (!text) return talklessreply(`*Example:* ${prefix + command} Faded by Alan Walker`);
  try {
    const ytRegex = /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\/.+$/i;
    let video;
    let videoUrl;
    if (ytRegex.test(text)) {
      videoUrl = text;
    } else {
      const search = await yts(text);
      video = search.videos[0];
      if (!video) {
        return talklessreply(`*No results found for:* ${text}`);
      }
      videoUrl = video.url;
    }
    if (video) {
      const body = `🎵 *${video.title}*\n👤 ${video.author?.name || "YouTube"}\n⏱ ${video.timestamp || "—"}  •  👁 ${video.views || "—"}\n🔗 ${videoUrl}\n\n> TALKLESS XMD`;
	      await talkless.sendMessage(sender, {
        image: { url: video.thumbnail },
        caption: body
      }, { quoted: m });
    }
    const apiUrl = `https://eliteprotech-apis.zone.id/download/ytmp3?url=${encodeURIComponent(videoUrl)}`;
    const { data } = await axios.get(apiUrl, {
      timeout: 120000
    });
    if (!data?.status || !data?.download?.downloadUrl) {
      return talklessreply("*❌ Failed to fetch the song! Try again later.*");
    }
    const title = data.download.title || video?.title || "TALKLESS XMD Audio";
    const fileName = `${title.replace(/[\\/:*?"<>|]/g, "")}.mp3`;
    const audioResponse = await axios.get(data.download.downloadUrl, {
      responseType: "arraybuffer",
      timeout: 120000,
      maxContentLength: 50 * 1024 * 1024,
      maxBodyLength: 50 * 1024 * 1024
    });
    const audioBuffer = Buffer.from(audioResponse.data);
    await talkless.sendMessage(sender, {
      audio: audioBuffer,
      mimetype: "audio/mpeg",
      fileName,
      ptt: false
    }, { quoted: m });
  } catch (error) {
    console.error("Play command error:", error);
    return talklessreply("_*An error occurred while downloading the song.*_");
  }
}
break;
case "doc": {
  const pending = songRequests.get(songKey);
  if (!pending) return talklessreply(`⏳ No pending song. Use \`${prefix}play <song>\` first.`);
  try {
    const audioBuffer = pending.downloadUrl
      ? await fetchAudioBuffer(pending.downloadUrl).catch(() => downloadYouTubeAudio(pending.sourceUrl))
      : await downloadYouTubeAudio(pending.sourceUrl);
    const playableBuffer = await normalizeAudioForWhatsApp(audioBuffer);
    await talkless.sendMessage(sender, {
      document: playableBuffer,
      mimetype: "audio/mpeg",
      fileName: `${pending.title}.mp3`,
      caption: `📄 *${pending.title}*\n📺 ${pending.channel}\n⏱ ${pending.duration}`
    }, { quoted: m });
    songRequests.delete(songKey);
  } catch (error) {
    console.error("doc audio delivery error:", error.message);
    talklessreply(friendlyMusicError(error, "Failed to download the song. Try the command again so I can fetch a fresh link."));
  }
  break;
}

case "audio": {
  let pending = songRequests.get(songKey);
  if (!pending && text) {
    try {
      const video = await Promise.race([searchMusicVideo(text), new Promise((_, reject) => setTimeout(() => reject(new Error("search timeout")), 8000))]);
      if (video) {
        let downloadUrl = null;
        try { downloadUrl = await resolveAudioUrl(video.url, { timeout: 7000 }); }
        catch (apiError) { console.error("Audio API resolution failed; using local fallbacks:", apiError.message); }
        pending = { downloadUrl, sourceUrl: video.url, title: video.title, channel: video.author?.name || "Unknown", duration: video.timestamp };
        songRequests.set(songKey, { ...pending, timestamp: Date.now() });
      }
    } catch (e) { console.error("audio search error:", e.message); }
  }
  if (!pending) return talklessreply(`⏳ No song found. Use \`${prefix}audio <song>\`.`);
  try {
    const audioBuffer = pending.downloadUrl
      ? await fetchAudioBuffer(pending.downloadUrl).catch(() => downloadYouTubeAudio(pending.sourceUrl))
      : await downloadYouTubeAudio(pending.sourceUrl);
    await sendAudioBuffer(talkless, sender, audioBuffer, m);
    songRequests.delete(songKey);
  } catch (e) {
    console.error("audio delivery error:", e.message);
    talklessreply(friendlyMusicError(e, "Audio is temporarily unavailable. The search worked; please try .audio <song> again."));
  }
  break;
}

case "cancel": {
  songRequests.has(songKey)
    ? (songRequests.delete(songKey), talklessreply("❌ Request cancelled."))
    : talklessreply("⏳ No pending request to cancel.");
  break;
}

case "vv": {
  const quotedMessage = contextInfo.quotedMessage;
  const quotedViewOnce = findViewOncePayload(quotedMessage);
  if (!quotedViewOnce) {
    return talklessreply(`👁️ Reply to a view-once image, video, or audio with ${prefix}vv.`);
  }
  const vType = contentTypeOf(quotedViewOnce);
  const fakeMsg = {
    key: {
      remoteJid: contextInfo.remoteJid || sender,
      id: contextInfo.stanzaId || `vv-${Date.now()}`,
      fromMe: false,
      participant: contextInfo.participant
    },
    message: quotedMessage
  };
  try {
    const buffer = await downloadMediaMessage(fakeMsg, "buffer", {}, {
      logger: pino({ level: "silent" }),
      reuploadRequest: talkless.updateMediaMessage
    });
    const caption = `👁️ *Anti-view-once repost*\nVisible repost requested with ${prefix}vv.`;
    if (vType === "imageMessage") await talkless.sendMessage(sender, { image: buffer, caption });
    else if (vType === "videoMessage") await talkless.sendMessage(sender, { video: buffer, caption });
    else if (vType === "audioMessage") await talkless.sendMessage(sender, { audio: buffer, mimetype: "audio/mp4", ptt: false });
    else return talklessreply("❌ That view-once type cannot be reposted.");
  } catch (e) {
    console.error("vv repost error:", e.message);
    return talklessreply("❌ I could not open that view-once media. Try replying directly with .vv again.");
  }
  break;
}
      // ------------------- OTHER COMMANDS (add your own here) -------------------
      
      // ───────────────────────────────────────────────────────────────────────
      // STICKER COMMAND SYSTEM — addsticker CASE
      // PLACEMENT: Inside the switch(command) block, alongside your other cases.
      //
      // Usage (owner only):
      //   1. Send/forward a sticker into the chat.
      //   2. Reply to that sticker with:  .addsticker menu
      //   3. The bot extracts the sticker's fileSha256, base64-encodes it,
      //      stores the mapping  { <id>: "menu" }  in memory AND on disk,
      //      and confirms to the owner.
      //   4. From that point on, anyone who sends that sticker triggers .menu
      //      automatically via the detection middleware above switch().
      //
      // Supports both:
      //   • Quoted stickers  — owner sends text, quoting an earlier sticker.
      //   • Sticker replies  — owner replies with text to a sticker message.
      // ───────────────────────────────────────────────────────────────────────
      case "addemoji": {
        if (!isOwner && !isSudo) return talklessreply("❌ Owner or sudo access required.");
        const emoji = (args[0] || "").trim();
        const mappedCommand = normalizeTriggeredCommand(args.slice(1).join(" "));
        if (!emoji || !mappedCommand) return talklessreply(`Usage: ${prefix}addemoji 😫 hidetag\nThis changes the command triggered by an exact emoji message.`);
        if (!talklessCommands.has(mappedCommand) && !groupAdmin.has(mappedCommand) && !["addsticker", "sticker"].includes(mappedCommand)) {
          return talklessreply(`❌ Unknown command: ${mappedCommand}`);
        }
        emojiCommands[emoji] = mappedCommand;
        saveJSON(EMOJI_DB_PATH, emojiCommands);
        return talklessreply(`✅ Emoji *${emoji}* now triggers *.${mappedCommand}* when sent alone.`);
      }

      case "addsticker": {
        // Owner and per-session sudo users may manage this session's sticker map.
        if (!isOwner && !isSudo) {
            return talklessreply("❌ Owner or sudo access required.");
        }

        // Resolve the quoted/replied-to sticker message.
        // Baileys places the replied message in contextInfo.quotedMessage.
        const quotedMsg = unwrapMessage(contextInfo.quotedMessage) || contextInfo.quotedMessage;

        // Also handle the case where the incoming message itself is a sticker
        // (user sends sticker at the same time they include a caption — rare but possible)
        const targetSticker =
            quotedMsg?.stickerMessage ||          // reply to a sticker (most common)
            content?.stickerMessage;               // direct sticker with .addsticker as caption (rare)

        if (!targetSticker) {
            return talklessreply(
                "⚠️ *Reply to a sticker* with this command.\n\n" +
                "Example:\n" +
                "  1️⃣ Send any sticker\n" +
                "  2️⃣ Reply to it with: *.addsticker menu*"
            );
        }

        // The mapped command name (everything after .addsticker)
        const cmd = text.trim().toLowerCase();
        if (!cmd) {
            return talklessreply(
                "⚠️ Provide the command name to map.\n\nExample: *.addsticker menu*"
            );
        }

        // fileSha256 uniquely identifies a sticker across all WhatsApp sessions.
        // It is a Uint8Array/Buffer — base64-encode it for safe JSON key storage.
        const rawSha = targetSticker.fileSha256;
        if (!rawSha) {
            console.error("[StickerCmd] ❌ addsticker: fileSha256 is null/undefined — sticker may be malformed.");
            return talklessreply("❌ Could not read sticker ID. Try a different sticker.");
        }

        const stickerId = Buffer.from(rawSha).toString("base64");

        console.log(`[StickerCmd] 💾 Saving sticker mapping: ID="${stickerId}" → command="${cmd}"`);

        // Update only this WhatsApp session's in-memory map.
        const wasAlreadyMapped = !!stickerCommands[stickerId];
        stickerCommands[stickerId] = cmd;

        // Persist to disk — write is synchronous so callers always see the new state
        try {
            if (!fs.existsSync("./database")) fs.mkdirSync("./database", { recursive: true });
            fs.writeFileSync(STICKER_DB_PATH, JSON.stringify(stickerCommands, null, 2), "utf8");
            console.log(`[StickerCmd] ✅ Saved to ${STICKER_DB_PATH}`);
            console.log("[StickerCmd] 📂 Updated database:", JSON.stringify(stickerCommands, null, 2));
        } catch (saveErr) {
            console.error("[StickerCmd] ❌ Failed to write stickerCommands.json:", saveErr.message);
            return talklessreply("❌ Sticker mapped in memory but could not save to disk: " + saveErr.message);
        }

        const overwriteNote = wasAlreadyMapped ? " *(previous mapping overwritten)*" : "";
        await talklessreply(
            `✅ *Sticker mapped!*${overwriteNote}\n\n` +
            `📌 *Command:* .${cmd}\n` +
            `🆔 *Sticker ID:* \`${stickerId.slice(0, 12)}…\`\n\n` +
            `Anyone who sends that sticker will now trigger *.${cmd}* automatically.`
        );
        break;
      }
      // ------------------- image creation (prompt + requested name) -------------------
      case "image":
      case "img":
      case "createimage":
      case "genimage":
      case "imagine": {
        await runImageCommand(commandCtx);
        break;
      }

      // ------------------- group commands (admin-sensing) -------------------
      case "add": case "kick": case "kickall": case "promote": case "demote":
      case "mute": case "unmute": case "lock": case "unlock":
      case "tagall": case "hidetag": case "tagadmins":
      case "link": case "revoke": case "pin": case "unpin": case "del": case "delete":
      case "setname": case "setgroupname": case "setdesc": case "setgroupdesc":
      case "groupinfo": case "members": case "admins": case "groupadmins":
      case "warn": case "warnings": case "listwarn": case "warnlist": case "resetwarn":
      case "warnlimit": case "botadmin": case "botstatus": {
        await groupAdmin.run(command, commandCtx);
        break;
      }

      // ------------------- talkless.js commands (menu, gpt, downloaders, settings …) -------------------
      default: {
        // Any group command (including its aliases) lives in helper/group-admin.js.
        if (groupAdmin.has(command)) await groupAdmin.run(command, commandCtx);
        else await talklessCommands.run(command, commandCtx);
        break;
      }

      // ------------------- SIMPLE MENU -------------------
      
      










     
      
      
      
      
      


    }
    };
    await runCommand();
    try {
      const activityFile = sessionFile("activity.json");
      const activity = loadJSON(activityFile, {});
      const userKey = jidToNumber(msgSender) || String(msgSender);
      activity[userKey] = activity[userKey] || {};
      activity[userKey][command] = (activity[userKey][command] || 0) + 1;
      saveJSON(activityFile, activity);
    } catch (error) {
      console.error("activity log failed:", error?.message || error);
    }
    await reactToCommand("✅");
    commandReactionTarget = null;

  } catch (error) {
    if (commandReactionTarget) {
      await talkless.sendMessage(commandReactionTarget.sender, {
        react: { text: "❌", key: commandReactionTarget.key }
      }).catch(() => {});
      commandReactionTarget = null;
    }
    console.error('WhatsApp message handler error:', error);
  }
};

module.exports.handleMessageEdit = async (talkless, update) => {
  try {
    const sessionPhone = jidToNumber(talkless.user?.id);
    const chatId = update?.key?.remoteJid;
    const messageId = update?.key?.id;
    const revised = update?.update?.message?.editedMessage?.message;
    if (!sessionPhone || !chatId || !messageId || !revised) return;
    const settings = loadJSON(`./database/sessions/${sessionPhone}/antiedit.json`, { enabled: true });
    if (settings.enabled === false) return;

    const cacheKey = `${sessionPhone}|${messageId}`;
    const original = messageCache.get(cacheKey);
    const messageText = (value) => {
      if (!value) return "[message content unavailable]";
      const clean = unwrapMessage(value) || value;
      const text = String(getBody(clean) || "").trim();
      if (text) return text.slice(0, 1800);
      const type = contentTypeOf(clean);
      const label = ({ imageMessage: "Image", videoMessage: "Video", audioMessage: "Audio/voice note", stickerMessage: "Sticker", documentMessage: "Document" })[type];
      return label ? `[${label}${clean[type]?.caption ? `: ${String(clean[type].caption).slice(0, 500)}` : ""}]` : "[non-text message]";
    };
    const editedByJid = original?.senderJid || update.key.participant || chatId;
    const editedBy = original?.senderName || `+${jidToNumber(editedByJid) || "unknown"}`;
    const chatLabel = chatId.endsWith("@g.us") ? `Group ${chatId}` : "Private chat";
    const before = original ? messageText(original.msgObj) : "[Original message is not in this session's recent-message cache]";
    const after = messageText(revised);
    const selfJid = `${sessionPhone}@s.whatsapp.net`;
    await talkless.sendMessage(selfJid, {
      text: `✏️ *EDITED MESSAGE*\nChat: ${chatLabel}\nFrom: ${editedBy}\nMessage ID: ${messageId}\n\n*Before*\n${before}\n\n*After*\n${after}`
    });
  } catch (error) {
    console.error("[TALKLESS XMD] Anti-edit send failed:", error?.message || error);
  }
};

let file = require.resolve(__filename);

fs.watchFile(file, () => {
  fs.unwatchFile(file);

  console.log(`Updated ${__filename}`);

  delete require.cache[file];

  require(file);
});
