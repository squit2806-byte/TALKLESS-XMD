// ============================================================================
//  TALKLESS XMD — command pack
//  Loaded by case.js. Every command below is registered in ONE table, so the
//  .menu is always generated from what really exists.
// ============================================================================
const axios = require("axios");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { promisify } = require("util");
const config = require("./settings");
const { runtime, formatBytes } = require("./helper/function");
const { askChatbot } = require("./helper/chatbot");
const { searchSong, generateSongLyrics } = require("./helper/music");
const { downloadMediafire } = require("./helper/mediafire");
const { sendInteractiveMessage } = require("./helper/interactive-buttons");
const { runImageCommand, PRESETS } = require("./helper/image-maker");
const execFileAsync = promisify(execFile);

const WA_MEDIA_LIMIT = 60 * 1024 * 1024; // WhatsApp rejects big media; above this we send as a document

// ------------------------------- small helpers -------------------------------

const parseOnOff = (v) => {
  if (/^(on|enable|enabled|true|1|yes)$/i.test(v || "")) return true;
  if (/^(off|disable|disabled|false|0|no)$/i.test(v || "")) return false;
  return null;
};

/** Find the first http(s) download link in whatever shape the API answered with. */
const pickDownloadUrl = (data) => {
  const KEYS = ["download", "download_url", "downloadUrl", "url", "video", "play", "wmplay", "hdplay", "nowm", "no_watermark", "hd", "link", "media", "images"];
  const seen = new Set();
  const walk = (node, depth) => {
    if (node == null || depth > 4 || seen.has(node)) return null;
    if (typeof node === "string") return /^https?:\/\//i.test(node) ? node : null;
    if (typeof node !== "object") return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = walk(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    for (const k of KEYS) {
      if (k in node) {
        const hit = walk(node[k], depth + 1);
        if (hit) return hit;
      }
    }
    for (const k of ["result", "data", "results"]) {
      if (k in node) {
        const hit = walk(node[k], depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(data, 0);
};

const validateSocialLink = (platform, input) => {
  let url;
  try { url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`); }
  catch { throw new Error("unsupported URL"); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("unsupported URL");
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const allowed = {
    tiktok: ["tiktok.com"],
    instagram: ["instagram.com", "instagr.am"],
    facebook: ["facebook.com", "fb.watch", "fb.com"]
  }[platform] || [];
  if (!allowed.some((domain) => host === domain || host.endsWith(`.${domain}`))) throw new Error("unsupported URL");
  url.username = "";
  url.password = "";
  return url.toString();
};

/** Send a remote file. Tries the URL first, then downloads it ourselves (some hosts block WhatsApp's fetch). */
const sendRemoteMedia = async (ctx, url, { kind, caption, fileName, mimetype }) => {
  const { talkless, sender, m } = ctx;
  const build = (payload) => {
    if (kind === "document") {
      return { document: payload, fileName: fileName || "file", mimetype: mimetype || "application/octet-stream", caption };
    }
    return { [kind]: payload, caption, ...(mimetype ? { mimetype } : {}) };
  };

  try {
    await talkless.sendMessage(sender, build({ url }), { quoted: m });
    return;
  } catch (firstErr) {
    console.error("[send by url failed]", firstErr.message);
  }

  const res = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 60000,
    maxContentLength: 200 * 1024 * 1024,
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  const buffer = Buffer.from(res.data);
  const responseMime = String(res.headers?.["content-type"] || mimetype || "application/octet-stream").split(";")[0].trim();
  const actualKind = kind === "video" && responseMime.startsWith("image/") ? "image" : kind;
  if (kind !== "document" && buffer.length > WA_MEDIA_LIMIT) {
    return talkless.sendMessage(
      sender,
      { document: buffer, fileName: fileName || "media", mimetype: mimetype || "application/octet-stream", caption: `${caption || ""}\n\n📦 ${formatBytes(buffer.length)} — sent as a file because it is large.` },
      { quoted: m }
    );
  }
  const finalPayload = actualKind === kind ? build(buffer) : { [actualKind]: buffer, mimetype: responseMime, caption };
  return talkless.sendMessage(sender, finalPayload, { quoted: m });
};

const downloadWithYtDlp = async (url, kind = "video") => {
  const binary = require.resolve("youtube-dl-exec").replace(/\/src\/index\.js$/, "/bin/yt-dlp");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-talklessxmd-media-"));
  const output = path.join(dir, "media.%(ext)s");
  try {
    const args = [url, "--no-playlist", "--no-warnings", "--no-check-certificates", "--geo-bypass", "-o", output];
    if (kind === "audio") args.push("-x", "--audio-format", "mp3");
    else args.push("--format", "best[ext=mp4]/best");
    await execFileAsync(binary, args, { timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
    const file = fs.readdirSync(dir).map((name) => path.join(dir, name)).find((candidate) => fs.statSync(candidate).isFile());
    if (!file) throw new Error("local downloader returned no file");
    return { buffer: fs.readFileSync(file), fileName: path.basename(file), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
};

const sendLocalMedia = async (ctx, buffer, { kind, caption, fileName, mimetype }) => {
  if (kind !== "document" && buffer.length > WA_MEDIA_LIMIT) {
    return ctx.talkless.sendMessage(ctx.sender, {
      document: buffer, fileName: fileName || "media", mimetype: mimetype || "application/octet-stream",
      caption: `${caption || ""}\n\n📦 ${formatBytes(buffer.length)} — sent as a file because it is large.`
    }, { quoted: ctx.m });
  }
  const payload = kind === "document"
    ? { document: buffer, fileName: fileName || "media", mimetype: mimetype || "application/octet-stream", caption }
    : { [kind]: buffer, caption, ...(mimetype ? { mimetype } : {}) };
  return ctx.talkless.sendMessage(ctx.sender, payload, { quoted: ctx.m });
};

const explainDownloadFailure = (error, platform) => {
  const message = String(error?.message || error || "").toLowerCase();
  if (/private|sign.?in|login|403|forbidden|deleted|removed|unavailable video/.test(message)) {
    return `🔒 I couldn't access that ${platform} post. Check that it is public and the link is still active.`;
  }
  if (/unsupported url|invalid url|not a valid url|no suitable extractor|unsupported site/.test(message)) {
    return `🔗 That doesn't look like a supported ${platform} link. Send a direct post or video link and try again.`;
  }
  if (/429|rate.?limit|timed? ?out|timeout|econn|network|503|502|temporarily unavailable/.test(message)) {
    return `⏳ The ${platform} download service is busy right now. Please try again shortly.`;
  }
  return `⚠️ I couldn't fetch that ${platform} media. Try a fresh public link; if it keeps failing, try again later.`;
};

/** Factory for the "paste a link → get the media" commands. */
const makeDownloader = ({ endpoint, param = "url", emoji, label, kind = "video", example, fileName, mimetype }) =>
  async (ctx) => {
    const { text, prefix, talklessreply } = ctx;
    if (!text) return talklessreply(`❌ Please provide ${label}.\nExample: ${prefix}${ctx.command} ${example}`);
    try {
      await talklessreply(`⏳ Downloading ${label.replace(/^an? /, "").replace(/ link$/, "")}…`);
      let downloadUrl = null;
      const sourceUrl = ["tiktok", "instagram", "facebook"].includes(endpoint)
        ? validateSocialLink(endpoint, text.trim())
        : text.trim();
      const input = encodeURIComponent(sourceUrl);
      const platformProviders = {
        tiktok: [
          `https://www.tikwm.com/api/?url=${input}&hd=1`,
          `https://www.sankavollerei.web.id/download/tiktok?apikey=planaai&url=${input}`,
          `https://www.sankavollerei.web.id/download/tiktok-hd?apikey=planaai&url=${input}`
        ],
        instagram: [
          `https://www.sankavollerei.web.id/download/instagram?apikey=planaai&url=${input}`,
          `https://api.siputzx.my.id/api/d/igdl?url=${input}`,
          `https://api-faa.my.id/faa/igdl?url=${input}`
        ],
        facebook: [
          `https://www.sankavollerei.web.id/download/facebook?apikey=planaai&url=${input}`,
          `https://api.siputzx.my.id/api/d/facebook?url=${input}`,
          `https://api-faa.my.id/faa/fbdl?url=${input}`
        ]
      };
      const templates = [
        process.env.DOWNLOADER_API_URL ? process.env.DOWNLOADER_API_URL.replaceAll("{input}", input) : null,
        ...(platformProviders[endpoint] || []),
        `https://api.drexapp.space/downloader/${endpoint}?${param}=${input}`,
        `https://api.agatz.xyz/api/${endpoint}?${param}=${input}`
      ].filter(Boolean);
      // Race independent providers instead of waiting 15 seconds for each one.
      // The first usable URL wins; slower requests are cancelled afterwards.
      const controller = new AbortController();
      const providerRequests = [...new Set(templates)].map(async (template) => {
        const apiUrl = template.replaceAll("{input}", encodeURIComponent(sourceUrl));
        const { data } = await axios.get(apiUrl, {
          timeout: 9000,
          signal: controller.signal,
          headers: { Accept: "application/json", "User-Agent": "TALKLESS XMD-Media/2.1" }
        });
        const url = pickDownloadUrl(data);
        if (!url) throw new Error("provider returned no media URL");
        return url;
      });
      try {
        downloadUrl = await Promise.any(providerRequests);
        controller.abort();
      } catch (providerError) {
        const reasons = providerError?.errors?.map((e) => e.message).filter(Boolean).join("; ") || "all providers failed";
        console.error(`${ctx.command} providers failed:`, reasons);
      }
      const name = typeof fileName === "function" ? fileName(text) : fileName;
      if (downloadUrl) {
        try {
          await sendRemoteMedia(ctx, downloadUrl, { kind, caption: `${emoji} ${botFooter(ctx)}`, fileName: name, mimetype });
          return;
        } catch (error) {
          console.error(`${ctx.command} provider media URL failed; trying yt-dlp:`, error.message);
        }
      }
      const local = await downloadWithYtDlp(sourceUrl, kind === "audio" ? "audio" : "video");
      try {
        const imageFile = /\.(?:jpe?g|png|webp|gif)$/i.test(local.fileName);
        const localKind = kind === "video" && imageFile ? "image" : kind;
        await sendLocalMedia(ctx, local.buffer, {
          kind: localKind, caption: `${emoji} ${botFooter(ctx)}`, fileName: name || local.fileName,
          mimetype: mimetype || (imageFile ? "image/jpeg" : undefined)
        });
      } finally { local.cleanup(); }
    } catch (err) {
      console.error(`${ctx.command} error:`, err.message);
      await talklessreply(explainDownloadFailure(err, endpoint));
    }
  };

const botFooter = () => "TALKLESS XMD • Done ✅";

// ------------------------------- AI chat (gpt/chat) -------------------------------

const gpt = async (ctx) => {
  const { text, prefix, talkless, sender, talklessreply } = ctx;
  if (!text) return talklessreply(`Example: ${prefix}gpt Hello`);
  try { await talkless.sendPresenceUpdate("composing", sender); } catch {}
  try {
    const answer = await askChatbot(text, { botName: ctx.botName, timeoutMs: 10000 });
    return talklessreply(answer);
  } catch (error) {
    console.error("gpt endpoint failed:", error.message);
    return talklessreply("❌ Chat is temporarily unavailable. Please try again in a moment.");
  }
};

const chat = async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}chat Hello, how are you?`);
  try {
    await ctx.talkless.sendPresenceUpdate("composing", ctx.sender);
    const answer = await askChatbot(ctx.text, { botName: ctx.botName, timeoutMs: 10000 });
    return ctx.talklessreply(answer);
  } catch (error) {
    console.error("chat command failed:", error.message);
    return ctx.talklessreply("❌ Chat is temporarily unavailable. Please try again in a moment.");
  }
};

// Provider aliases use the same resilient helper so all of them keep working
// when one public AI endpoint is unavailable.
const ai = gpt;
const chatgpt = gpt;
const gemini = chat;

const translate = async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}translate en|Bonjour tout le monde\nOr: ${ctx.prefix}translate Bonjour tout le monde to English`);
  let target = "en";
  let sourceText = ctx.text.trim();
  const pipe = sourceText.match(/^([a-z]{2,5})\s*\|\s*([\s\S]+)$/i);
  const toLanguage = sourceText.match(/^([\s\S]+?)\s+to\s+([a-z][a-z -]{1,30})$/i);
  if (pipe) { target = pipe[1].toLowerCase(); sourceText = pipe[2].trim(); }
  else if (toLanguage) { target = toLanguage[2].trim().toLowerCase(); sourceText = toLanguage[1].trim(); }
  try {
    const { data } = await axios.get("https://translate.googleapis.com/translate_a/single", {
      params: { client: "gtx", sl: "auto", tl: target, dt: "t", q: sourceText }, timeout: 15000
    });
    const translated = Array.isArray(data?.[0]) ? data[0].map((part) => part?.[0] || "").join("").trim() : "";
    if (!translated) throw new Error("empty translation");
    return ctx.talklessreply(`🌐 *Translation (${target})*\n${translated}`);
  } catch (error) {
    console.error("translate command failed:", error.message);
    return ctx.talklessreply("❌ Translation is temporarily unavailable. Try again shortly.");
  }
};

// ----------------------------- guards for settings -----------------------------

const ownerOnly = (ctx) => {
  if (ctx.isOwner || ctx.isSudo) return false;
  ctx.talklessreply("❌ Owner or sudo access required.");
  return true;
};

const rootOnly = (ctx) => {
  if (ctx.isOwner) return false;
  ctx.talklessreply("❌ Only the owner can manage owners and sudo access.");
  return true;
};

const groupAdminOnly = (ctx) => {
  if (!ctx.isGroup) { ctx.talklessreply("❌ This command only works in groups."); return true; }
  if (ctx.groupMetadataError) { ctx.talklessreply("⚠️ I couldn't verify current group admin roles. Please try again."); return true; }
  if (!ctx.isOwner && !ctx.isAdmin) { ctx.talklessreply("❌ Only group admins can use this command."); return true; }
  return false;
};

const botAdminNote = (ctx) =>
  ctx.groupMetadataError || ctx.botAdminKnown === false
    ? "\n\n⚠️ I couldn't verify my own admin role in this group, so enforcement may not run until that check succeeds."
    : ctx.isBotAdmin ? "" : "\n\n⚠️ I'm not an admin in this group yet — make me admin so I can delete messages and remove members.";

// ------------------------- group protections (settings) -------------------------

// on / off switches stored per group in groups.json
const GROUP_TOGGLES = {
  antiviewonce:     "view-once media (re-posts it)",
  antipromote:      "alerts when someone is promoted",
  antidemote:       "alerts when someone is demoted",
  antibot:          "removes suspected bot accounts on join"
};

// off / delete / warn / kick modes stored per group in groups.json
const GROUP_MODES = {
  antilink:         "links",
  antisticker:      "stickers",
  antiimage:        "images",
  antiforward:      "forwarded messages",
  antitag:          "mass-tagging (5+ mentions)",
  antitagadmin:     "tagging admins",
  antimentiongroup: "@everyone / group-wide mentions"
};

const makeGroupToggle = (key, what) => async (ctx) => {
  if (groupAdminOnly(ctx)) return;
  const v = parseOnOff(ctx.args[0]);
  const current = !!ctx.getGroupSettings(ctx.sender)[key];
  if (v === null) return ctx.talklessreply(`ℹ️ *${key}* is currently *${current ? "ON" : "OFF"}* (${what}).\nUsage: ${ctx.prefix}${key} on/off`);
  if (v && key === "antibot") {
    if (ctx.groupMetadataError) return ctx.talklessreply("⚠️ I couldn't verify my current group admin role. Try again when group info is available.");
    if (!ctx.isBotAdmin) return ctx.talklessreply(`❌ Promote TALKLESS XMD to group admin before enabling *${key}*.`);
  }
  ctx.setGroupSetting(ctx.sender, key, v);
  return ctx.talklessreply(`${v ? "✅" : "🚫"} *${key}* is now *${v ? "ON" : "OFF"}* — ${what}.${v ? botAdminNote(ctx) : ""}`);
};

const makeGroupMode = (key, what) => async (ctx) => {
  if (groupAdminOnly(ctx)) return;
  const raw = (ctx.args[0] || "").toLowerCase();
  // `on` is the safe default: delete the message and warn, removing the member
  // on the last warning (per-group limit, see .warnlimit).
  const mode = parseOnOff(raw) === true ? "warn" : parseOnOff(raw) === false ? "off" : raw;
  const current = ctx.getGroupSettings(ctx.sender)[key];
  const currentLabel = !current || current === "off" ? "off" : current === true ? "warn" : current;
  if (!["off", "delete", "warn", "kick"].includes(mode)) {
    return ctx.talklessreply(
      `ℹ️ *${key}* is currently *${currentLabel}*.\n\nUsage: ${ctx.prefix}${key} off | delete | warn | kick\n` +
      `• delete — remove the ${what}\n• warn — delete + warn (removed on the last warning, ${ctx.getWarnLimit ? ctx.getWarnLimit() : 3} by default)\n• kick — delete and remove the sender immediately\n` +
      `Set how many warnings with ${ctx.prefix}warnlimit <1-10>.`
    );
  }
  if (mode !== "off") {
    if (ctx.groupMetadataError) return ctx.talklessreply("⚠️ I couldn't verify my current group admin role. Try again when group info is available.");
    if (!ctx.isBotAdmin) return ctx.talklessreply(`❌ Promote TALKLESS XMD to group admin before enabling *${key}* moderation.`);
  }
  ctx.setGroupSetting(ctx.sender, key, mode);
  const warnNote = mode === "warn"
    ? `\n🔢 Removal on warning ${ctx.getWarnLimit ? ctx.getWarnLimit() : 3} — change it with ${ctx.prefix}warnlimit <1-10>.`
    : "";
  return ctx.talklessreply(`${mode === "off" ? "🚫" : "✅"} *${key}* mode: *${mode}*${mode === "off" ? "" : warnNote + botAdminNote(ctx)}`);
};

// -------------------------------- the registry --------------------------------

const COMMANDS = {};
const add = (names, category, usage, desc, handler) => {
  const list = Array.isArray(names) ? names : [names];
  const entry = { name: list[0], category, usage, desc, handler };
  for (const n of list) COMMANDS[n] = entry;
};

// ── General
add(["menu", "help", "commands"], "GENERAL", "menu", "Show this menu", async (ctx) => {
  const { talkless, sender, m, getMenuPic } = ctx;
  const caption = buildMenu(ctx);
  const menuButtons = [
    { id: `${ctx.prefix || "."}ping`, text: "🏓 PING" },
    { id: `${ctx.prefix || "."}uptime`, text: "⏱️ UPTIME" }
  ];
  if (!ctx.isGroup) {
    // Send the complete private-chat menu as one plain-text WhatsApp message.
    // No image, chunking, or shortcut buttons in private chats.
    await talkless.sendMessage(sender, { text: caption }, { quoted: m });
  } else {
    let menuSent = false;
    try {
      const pic = getMenuPic();
      if (pic && fs.existsSync(pic)) {
        await sendInteractiveMessage(talkless, sender, {
          image: fs.readFileSync(pic), title: "TALKLESS XMD",
          text: caption, buttons: menuButtons, quoted: m
        });
        menuSent = true;
      }
    } catch (e) {
      console.error("menu image error:", e.message);
    }
    if (!menuSent) await sendInteractiveMessage(talkless, sender, {
      text: caption, buttons: menuButtons, quoted: m
    });
  }

  const menuWelcome = "./media/talkless-welcome.mp3";
  if (fs.existsSync(menuWelcome)) {
    try {
      await talkless.sendMessage(sender, {
        audio: fs.readFileSync(menuWelcome),
        mimetype: "audio/mpeg",
        fileName: "TALKLESS XMD Welcome.mp3",
        ptt: false
      }, { quoted: m });
    } catch (e) {
      console.error("menu welcome audio error:", e.message);
    }
  }
});

add("ping", "GENERAL", "ping", "Check bot speed", async (ctx) => {
  const receivedAt = Number(ctx.startTime || Date.now());
  const latency = Math.max(0, Date.now() - receivedAt);
  const quality = latency < 500 ? "Excellent" : latency < 1500 ? "Good" : "Busy but online";
  return ctx.talklessreply(`🏓 *PONG*  •  ${latency} ms\n🟢 ${quality}  •  ⏱️ ${runtime(process.uptime()) || "0 seconds"}`);
});

add(["alive", "runtime", "uptime"], "GENERAL", "alive", "Bot status & uptime", async (ctx) =>
  ctx.talklessreply(
    `🟢 *${ctx.botName} is online*\n` +
    `⏱️ *Uptime:* ${runtime(process.uptime()) || "0 seconds"}\n` +
    `⌨️ *Prefix:* ${ctx.prefix || "none"}`
  )
);

add("owner", "GENERAL", "owner", "Show the owner contact card", async (ctx) => {
  const num = String(config.whatsappOwner || "").replace(/\D/g, "");
  if (!num) return ctx.talklessreply("❌ Owner contact is not configured.");
  const sessionProfile = ctx.loadJSON(ctx.sessionFile("ownerprofile.json"), {});
  const contactName = String(sessionProfile.name || config.owner || `${ctx.botName} Owner`).replace(/[\r\n]/g, " ").trim();
  const vcard = [
    "BEGIN:VCARD", "VERSION:3.0", `FN:${contactName}`, "ORG:TALKLESS XMD;",
    `TEL;type=CELL;type=VOICE;waid=${num}:+${num}`, "END:VCARD"
  ].join("\n");
  await ctx.talkless.sendMessage(ctx.sender, {
    contacts: { displayName: contactName, contacts: [{ displayName: contactName, vcard }] }
  }, { quoted: ctx.m });
  return sendInteractiveMessage(ctx.talkless, ctx.sender, {
    text: `👑 *TALKLESS XMD OWNER*`,
    footer: "TALKLESS XMD",
    buttons: [{ name: "cta_url", text: "💬 Message owner", url: `https://wa.me/${num}?text=${encodeURIComponent("Hi, I need help with TALKLESS XMD.")}` }],
    quoted: ctx.m
  });
});

const PRIME_QUOTES = [
  "Small steps still move you forward.",
  "Build quietly. Let the results speak.",
  "Consistency turns ideas into power.",
  "Stay focused, stay curious, keep moving."
];

add("quote", "GENERAL", "quote", "Get a motivational quote", async (ctx) => {
  const quote = PRIME_QUOTES[Math.floor(Math.random() * PRIME_QUOTES.length)];
  return ctx.talklessreply(`✨ *TALKLESS XMD QUOTE*\n\n_${quote}_`);
});

add("joke", "GENERAL", "joke", "Get a quick bot joke", async (ctx) =>
  ctx.talklessreply("🤖 Why did the bot go to school?\n\nTo improve its *net* working skills.")
);

add(["time", "clock"], "GENERAL", "time", "Show the current server time", async (ctx) => {
  const now = new Date();
  return ctx.talklessreply(`🕒 *SERVER TIME*\n\n${now.toLocaleString()}\n🌍 Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
});

add("about", "GENERAL", "about", "Show bot information", async (ctx) =>
  ctx.talklessreply(
    `⚡ *TALKLESS XMD*\n\n` +
    `🚀 Fast • Smart • Powerful\n` +
    `🧩 WhatsApp automation command center\n` +
    `🛠️ Developed by ${config.owner}`
  )
);

add("id", "GENERAL", "id", "Show the current chat ID", async (ctx) =>
  ctx.talklessreply(`🆔 *CHAT ID*\n\`${ctx.sender}\``)
);

add("choose", "GENERAL", "choose red|blue|green", "Choose one option randomly", async (ctx) => {
  const options = ctx.text.split(/[|,]/).map((v) => v.trim()).filter(Boolean);
  if (options.length < 2) return ctx.talklessreply(`Usage: ${ctx.prefix}choose red | blue | green`);
  return ctx.talklessreply(`🎯 I choose: *${pick(options)}*`);
});

add("reverse", "GENERAL", "reverse <text>", "Reverse text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}reverse <text>`);
  return ctx.talklessreply(`🔁 ${Array.from(ctx.text).reverse().join("")}`);
});

add("calc", "GENERAL", "calc 2+2", "Calculate a basic expression", async (ctx) => {
  if (!/^[0-9+\-*/().%\s]+$/.test(ctx.text)) return ctx.talklessreply(`Usage: ${ctx.prefix}calc 12 * (4 + 2)`);
  try {
    const result = Function(`"use strict"; return (${ctx.text})`)();
    if (!Number.isFinite(result)) throw new Error("not finite");
    return ctx.talklessreply(`🧮 *Result:* ${result}`);
  } catch {
    return ctx.talklessreply("❌ I could not calculate that expression.");
  }
});

add("trivia", "GENERAL", "trivia", "Get a quick trivia question", async (ctx) =>
  ctx.talklessreply(`🧠 *TRIVIA*\n\n${pick([
    "What is the largest planet in our solar system? — Jupiter.",
    "How many sides does a hexagon have? — Six.",
    "What gas do plants absorb? — Carbon dioxide.",
    "What is the fastest land animal? — The cheetah."
  ])}`)
);

// ── Reliable offline utilities and creative chat
add("upper", "UTILITIES", "upper <text>", "Convert text to uppercase", async (ctx) =>
  ctx.text ? ctx.talklessreply(ctx.text.toUpperCase()) : ctx.talklessreply(`Usage: ${ctx.prefix}upper <text>`)
);
add("lower", "UTILITIES", "lower <text>", "Convert text to lowercase", async (ctx) =>
  ctx.text ? ctx.talklessreply(ctx.text.toLowerCase()) : ctx.talklessreply(`Usage: ${ctx.prefix}lower <text>`)
);
add("count", "UTILITIES", "count <text>", "Count characters and words", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}count <text>`);
  return ctx.talklessreply(`🔢 Characters: *${ctx.text.length}*\n📝 Words: *${ctx.text.trim().split(/\s+/).length}*`);
});
add("base64", "UTILITIES", "base64 <text>", "Encode text as Base64", async (ctx) =>
  ctx.text ? ctx.talklessreply(Buffer.from(ctx.text, "utf8").toString("base64")) : ctx.talklessreply(`Usage: ${ctx.prefix}base64 <text>`)
);
add("unbase64", "UTILITIES", "unbase64 <text>", "Decode Base64 text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}unbase64 <base64>`);
  return ctx.talklessreply(Buffer.from(ctx.text.trim(), "base64").toString("utf8"));
});
add("password", "UTILITIES", "password [length]", "Generate a random password", async (ctx) => {
  const length = Math.min(32, Math.max(8, Number(ctx.args[0]) || 14));
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  let out = "";
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return ctx.talklessreply(`🔐 *Generated password:*\n\`${out}\``);
});
add("uuid", "UTILITIES", "uuid", "Generate a unique ID", async (ctx) =>
  ctx.talklessreply(`🆔 \`${require("crypto").randomUUID()}\``)
);
add("random", "UTILITIES", "random <a|b|c>", "Choose a random item", async (ctx) => {
  const items = ctx.text.split(/[|,]/).map(v => v.trim()).filter(Boolean);
  return items.length > 1 ? ctx.talklessreply(`🎲 *${items[Math.floor(Math.random() * items.length)]}*`) : ctx.talklessreply(`Usage: ${ctx.prefix}random red | blue | green`);
});
add(["hash", "sha256"], "UTILITIES", "hash <text>", "Create a SHA-256 hash", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}hash hello`);
  return ctx.talklessreply(`🔐 SHA-256:\n${crypto.createHash("sha256").update(ctx.text).digest("hex")}`);
});
add("binary", "UTILITIES", "binary <text>", "Encode text as binary", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}binary hello`);
  return ctx.talklessreply(`🔢 ${[...Buffer.from(ctx.text, "utf8")].map(byte => byte.toString(2).padStart(8, "0")).join(" ")}`);
});
add("unbinary", "UTILITIES", "unbinary <bits>", "Decode binary text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}unbinary 01101000 01101001`);
  try {
    const bytes = ctx.text.trim().split(/\s+/).map(bit => {
      if (!/^[01]{8}$/.test(bit)) throw new Error("Each byte must contain exactly 8 bits.");
      return parseInt(bit, 2);
    });
    return ctx.talklessreply(`🔤 ${Buffer.from(bytes).toString("utf8")}`);
  } catch (error) { return ctx.talklessreply(`❌ ${error.message}`); }
});
add("json", "UTILITIES", "json <text>", "Format JSON text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}json {"name":"TALKLESS XMD"}`);
  try { return ctx.talklessreply(`🧾\n${JSON.stringify(JSON.parse(ctx.text), null, 2)}`); }
  catch { return ctx.talklessreply("❌ That is not valid JSON."); }
});
add("percentage", "UTILITIES", "percentage <value> <total>", "Calculate a percentage", async (ctx) => {
  const value = Number(ctx.args[0]);
  const total = Number(ctx.args[1]);
  if (!Number.isFinite(value) || !Number.isFinite(total) || total === 0) return ctx.talklessreply(`Example: ${ctx.prefix}percentage 25 200`);
  return ctx.talklessreply(`📊 ${((value / total) * 100).toFixed(2)}%`);
});
add(["randomnum", "randnum"], "UTILITIES", "randomnum <min> <max>", "Generate a random number", async (ctx) => {
  const min = Number(ctx.args[0]);
  const max = Number(ctx.args[1]);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) return ctx.talklessreply(`Example: ${ctx.prefix}randomnum 1 100`);
  return ctx.talklessreply(`🎲 ${Math.floor(Math.random() * (max - min + 1)) + min}`);
});
add("timestamp", "UTILITIES", "timestamp", "Show Unix time", async (ctx) =>
  ctx.talklessreply(`🕒 Unix: ${Math.floor(Date.now() / 1000)}\n📅 ${new Date().toISOString()}`)
);
add("fancy", "UTILITIES", "fancy <text>", "Decorate text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Example: ${ctx.prefix}fancy hello`);
  return ctx.talklessreply(`『 ${ctx.text} 』\n╰┈➤ ${ctx.text.split("").reverse().join("")}`);
});
add("story", "AI", "story <idea>", "Create a short story from an idea", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}story a cat that found a map`);
  if (ctx.startFunnyStory) return ctx.talklessreply(ctx.startFunnyStory(ctx.text.trim()));
  return ctx.talklessreply(`📖 *${ctx.botName} STORY*\n\nOn a quiet day, ${ctx.text.trim()}. At first it seemed impossible, but one brave choice changed everything. By sunset, the mystery had become a lesson: curiosity opens doors that fear keeps closed.`);
});
add("compliment", "GENERAL", "compliment", "Get a positive message", async (ctx) =>
  ctx.talklessreply("✨ You are doing better than you think. Keep going — your effort matters.")
);
add("support", "GENERAL", "support", "Show help for common failures", async (ctx) =>
  ctx.talklessreply(`🛠️ Try ${ctx.prefix}menu, ${ctx.prefix}ping, ${ctx.prefix}chat hello, ${ctx.prefix}play <song>, or ${ctx.prefix}story <idea>.`)
);

const ENCOURAGEMENTS = [
  "🌟 You do not need to have everything figured out today. Take one steady step, and let progress build your confidence.",
  "💪 Keep going — the effort you make quietly is still shaping your future. A difficult moment is not the end of your story.",
  "✨ You have made it through hard days before, and you can make it through this one too. Be patient with yourself and keep moving forward.",
  "🌱 Small progress is real progress. Celebrate the next good choice you make, even if nobody else sees it yet.",
  "☀️ Your ideas, kindness, and persistence matter. Rest when you need to, then return with a little more courage than yesterday."
];
add("encouragement", "AI", "encouragement", "Receive a varied encouragement message", async (ctx) =>
  ctx.talklessreply(pick(ENCOURAGEMENTS))
);

// ── Games (offline and instant) ─────────────────────────────────────────────
const guessGames = new Map();
const pick = (items) => items[Math.floor(Math.random() * items.length)];
const gameStateKey = (ctx) => `${ctx.botPhoneNum || "unlinked"}|${ctx.sender || ""}|${ctx.msgSender || ctx.sender || ""}`;

const TETROMINOES = [
  [[1, 1, 1, 1]], [[1, 1], [1, 1]], [[0, 1, 0], [1, 1, 1]],
  [[1, 0, 0], [1, 1, 1]], [[0, 0, 1], [1, 1, 1]],
  [[0, 1, 1], [1, 1, 0]], [[1, 1, 0], [0, 1, 1]]
];
const TETRIS_WIDTH = 10;
const TETRIS_HEIGHT = 20;
const tetrisGames = new Map();
const clonePiece = (piece) => piece.map(row => [...row]);
const rotatePiece = (piece) => piece[0].map((_, x) => piece.map(row => row[x]).reverse());
const newTetrisGame = () => ({ board: Array.from({ length: TETRIS_HEIGHT }, () => Array(TETRIS_WIDTH).fill(0)), piece: clonePiece(pick(TETROMINOES)), x: 3, y: 0, score: 0, lines: 0 });
const tetrisCollision = (game, piece = game.piece, x = game.x, y = game.y) => piece.some((row, dy) => row.some((cell, dx) => cell && (x + dx < 0 || x + dx >= TETRIS_WIDTH || y + dy >= TETRIS_HEIGHT || (y + dy >= 0 && game.board[y + dy][x + dx]))));
const tetrisMerge = (game) => game.piece.forEach((row, dy) => row.forEach((cell, dx) => { if (cell && game.y + dy >= 0) game.board[game.y + dy][game.x + dx] = 1; }));
const tetrisLock = (game) => {
  tetrisMerge(game);
  const remaining = game.board.filter(row => row.some(cell => !cell));
  const cleared = TETRIS_HEIGHT - remaining.length;
  game.board = Array.from({ length: cleared }, () => Array(TETRIS_WIDTH).fill(0)).concat(remaining);
  game.lines += cleared;
  game.score += [0, 100, 300, 500, 800][cleared] || 0;
  game.piece = clonePiece(pick(TETROMINOES)); game.x = 3; game.y = 0;
  return tetrisCollision(game);
};
const renderTetris = (game) => {
  const board = game.board.map(row => [...row]);
  game.piece.forEach((row, dy) => row.forEach((cell, dx) => { if (cell && game.y + dy >= 0 && game.y + dy < TETRIS_HEIGHT && game.x + dx >= 0 && game.x + dx < TETRIS_WIDTH) board[game.y + dy][game.x + dx] = 1; }));
  return board.map(row => `│${row.map(cell => cell ? "🟦" : "⬛").join("")}│`).join("\n");
};
add("tetris", "GAMES", "tetris start|left|right|rotate|down|drop|end", "Play Tetris in chat", async (ctx) => {
  const key = gameStateKey(ctx);
  const tetrisReply = async (text) => {
    const button = (action, label) => ({ id: `${ctx.prefix}tetris ${action}`, text: label });
    await sendInteractiveMessage(ctx.talkless, ctx.sender, {
      text,
      footer: "TALKLESS XMD Tetris controls",
      buttons: [button("left", "⬅️ Left"), button("rotate", "⬆️ Rotate"), button("right", "➡️ Right")],
      quoted: ctx.m
    });
    return sendInteractiveMessage(ctx.talkless, ctx.sender, {
      text: "More Tetris controls:",
      footer: "TALKLESS XMD Tetris controls",
      buttons: [button("down", "⬇️ Down"), button("drop", "⏬ Drop"), button("end", "⏹️ End")],
      quoted: ctx.m
    });
  };
  const action = (ctx.args[0] || "start").toLowerCase();
  if (["start", "new", "restart"].includes(action)) tetrisGames.set(key, newTetrisGame());
  if (["quit", "stop", "end"].includes(action)) { tetrisGames.delete(key); return ctx.talklessreply("🧱 Tetris ended. Start again with .tetris start."); }
  const game = tetrisGames.get(key) || newTetrisGame();
  tetrisGames.set(key, game);
  if (action === "left" && !tetrisCollision(game, game.piece, game.x - 1, game.y)) game.x -= 1;
  if (action === "right" && !tetrisCollision(game, game.piece, game.x + 1, game.y)) game.x += 1;
  if (action === "rotate") { const rotated = rotatePiece(game.piece); if (!tetrisCollision(game, rotated, game.x, game.y)) game.piece = rotated; }
  if (action === "drop") {
    while (!tetrisCollision(game, game.piece, game.x, game.y + 1)) game.y += 1;
    if (tetrisLock(game)) { tetrisGames.delete(key); return tetrisReply("🧱 *GAME OVER*\nStart a new game with .tetris start."); }
  } else if (action === "down" && !tetrisCollision(game, game.piece, game.x, game.y + 1)) {
    game.y += 1;
  } else if (action === "down") {
    if (tetrisLock(game)) { tetrisGames.delete(key); return tetrisReply("🧱 *GAME OVER*\nStart a new game with .tetris start."); }
  }
  return tetrisReply(`🧱 *TETRIS*  Score: ${game.score} | Lines: ${game.lines}\n╭────────────╮\n${renderTetris(game)}\n╰────────────╯\nTap the visible buttons below to control the piece.`);
});

add(["dice", "roll"], "GAMES", "dice", "Roll a six-sided die", async (ctx) =>
  ctx.talklessreply(`🎲 You rolled *${1 + Math.floor(Math.random() * 6)}*.`)
);

add(["coin", "coinflip"], "GAMES", "coin", "Flip a coin", async (ctx) =>
  ctx.talklessreply(`🪙 The coin landed on *${pick(["HEADS", "TAILS"])}*.`)
);

add("rps", "GAMES", "rps rock|paper|scissors", "Play rock paper scissors", async (ctx) => {
  const user = (ctx.args[0] || "").toLowerCase();
  const choices = ["rock", "paper", "scissors"];
  if (!choices.includes(user)) return ctx.talklessreply(`Usage: ${ctx.prefix}rps rock | paper | scissors`);
  const bot = pick(choices);
  const win = (user === "rock" && bot === "scissors") || (user === "paper" && bot === "rock") || (user === "scissors" && bot === "paper");
  const result = user === bot ? "DRAW" : win ? "YOU WIN" : "I WIN";
  return ctx.talklessreply(`✊ *RPS*\nYou: ${user}\nTALKLESS XMD: ${bot}\n\n🏆 *${result}*`);
});

add(["8ball", "eightball"], "GAMES", "8ball <question>", "Ask the magic 8-ball", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Ask a question. Example: ${ctx.prefix}8ball will I win?`);
  return ctx.talklessreply(`🎱 *${pick(["Yes — definitely.", "No — not today.", "Ask again later.", "The signs look good.", "It is very likely.", "I cannot say yet."])}*`);
});

add("guess", "GAMES", "guess [1-10]", "Guess a number from 1 to 10", async (ctx) => {
  const key = gameStateKey(ctx);
  let game = guessGames.get(key);
  if (!game) {
    game = { answer: 1 + Math.floor(Math.random() * 10), tries: 0 };
    guessGames.set(key, game);
  }
  const guess = Number(ctx.args[0]);
  if (!Number.isInteger(guess) || guess < 1 || guess > 10) return ctx.talklessreply(`🎯 Guess a whole number from 1 to 10. Example: ${ctx.prefix}guess 7`);
  game.tries += 1;
  if (guess === game.answer) {
    guessGames.delete(key);
    return ctx.talklessreply(`🎉 Correct! You found *${game.answer}* in ${game.tries} attempt(s).`);
  }
  return ctx.talklessreply(`${guess < game.answer ? "⬆️ Higher" : "⬇️ Lower"}. Try again.`);
});

// ── AI
add("gpt", "AI", "gpt <question>", "Chat with AI", gpt);
add(["chat", "ai", "ask"], "AI", "chat <message>", "Chat with TALKLESS XMD", chat);
add("chatgpt", "AI", "chatgpt <question>", "Chat with ChatGPT", chatgpt);
add("gemini", "AI", "gemini <question>", "Chat with Gemini", gemini);
add("translate", "AI", "translate <lang>|<text>", "Translate text", translate);
// image, imagine, flux, neon, anime, realistic, 3d, turbo, cyberpunk, watercolor … (see PRESETS in helper/image-maker.js)
for (const preset of Object.values(PRESETS)) {
  add(preset.names, "AI", `${preset.names[0]} <what to draw> | <name>`, preset.desc, runImageCommand);
}

// ── Downloaders  (play / doc / audio / cancel live in case.js)
add(["search", "musicsearch", "ytsearch"], "DOWNLOADERS", "search <song>", "Search YouTube audio", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`🎵 Example: ${ctx.prefix}search faded`);
  try {
    const result = await searchSong(ctx.text);
    if (!result) return ctx.talklessreply("❌ No audio result found.");
    return ctx.talklessreply(`🎵 *${result.title}*\n👤 ${result.author}\n⏱ ${result.duration || "unknown"}\n🔗 ${result.url}\n\n▶️ Play it with: ${ctx.prefix}play ${result.url}`);
  } catch (error) {
    console.error("audio search command error:", error.message);
    return ctx.talklessreply("❌ Audio search is temporarily unavailable. Try a more specific title.");
  }
});
add(["sonu", "songlyrics", "generate-song"], "AI", "sonu <song prompt>", "Generate song lyrics with Sonu ultra", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`🎼 Example: ${ctx.prefix}sonu Sad song`);
  try {
    const result = await generateSongLyrics(ctx.text);
    return ctx.talklessreply(`🎼 *${result.prompt}*\n\n${result.lyrics}\n\n_Generated by ${result.source}. This endpoint returns lyrics, not an audio file._`);
  } catch (error) {
    console.error("Sonu lyrics error:", error.message);
    return ctx.talklessreply(`❌ Song generation failed: ${error.message}`);
  }
});
add(["tiktok", "tt", "tkdl"], "DOWNLOADERS", "tiktok <link>", "TikTok video", makeDownloader({
  endpoint: "tiktok", emoji: "🎵", label: "a TikTok video link", example: "https://vm.tiktok.com/..." }));
add(["facebook", "fb", "fbdl"], "DOWNLOADERS", "facebook <link>", "Facebook video", makeDownloader({
  endpoint: "facebook", emoji: "📘", label: "a Facebook video link", example: "https://fb.watch/..." }));
add(["instagram", "ig", "igdl"], "DOWNLOADERS", "instagram <link>", "Instagram media", makeDownloader({
  endpoint: "instagram", emoji: "📸", label: "an Instagram link", example: "https://www.instagram.com/p/..." }));
add(["mediafire", "mf", "mfdl"], "DOWNLOADERS", "mediafire <link>", "Download a Mediafire file", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`📦 Example: ${ctx.prefix}mediafire https://www.mediafire.com/file/...`);
  try {
    const result = await downloadMediafire(ctx.text);
    const sizeMb = (result.size / (1024 * 1024)).toFixed(1);
    return ctx.talkless.sendMessage(ctx.sender, {
      document: result.buffer,
      fileName: result.fileName,
      mimetype: result.mimetype,
      caption: `📦 *MEDIAFIRE FILE*\n${result.fileName} • ${sizeMb} MB`
    }, { quoted: ctx.m });
  } catch (error) {
    console.error("Mediafire download error:", error.message);
    return ctx.talklessreply(`❌ ${error.message || "Mediafire download failed."}`);
  }
});
add("video", "DOWNLOADERS", "video <link>", "Video from a link", makeDownloader({
  endpoint: "video", emoji: "🎬", label: "a video link (YouTube, etc.)", example: "https://youtu.be/..." }));
add("npm", "DOWNLOADERS", "npm <package>", "NPM package file", makeDownloader({
  endpoint: "npm", param: "package", emoji: "📦", label: "an NPM package name", example: "axios",
  kind: "document", mimetype: "application/gzip", fileName: (t) => `${t.trim().replace(/[^\w.@-]/g, "_")}.tgz` }));
add("github", "DOWNLOADERS", "github <repo link>", "GitHub repo as zip", makeDownloader({
  endpoint: "github", emoji: "🐙", label: "a GitHub repository link", example: "https://github.com/user/repo",
  kind: "document", mimetype: "application/zip",
  fileName: (t) => `${(t.trim().split("/").filter(Boolean).pop() || "repo").replace(/\.git$/, "")}.zip` }));

// ── Owner settings
add(["mode", "private", "public"], "OWNER", "mode public|private", "Choose who can control the bot", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const requested = (ctx.args[0] || "").toLowerCase();
  const v = ctx.command === "private" ? "private" : ctx.command === "public" ? "public" : requested === "self" ? "private" : requested;
  const file = ctx.sessionFile("settings.json");
  const s = ctx.loadJSON(file, { publicMode: true, selfMode: false });
  if (!["public", "private"].includes(v)) {
    return ctx.talklessreply(`ℹ️ Current mode: *${s.selfMode || s.mode === "private" ? "PRIVATE" : "PUBLIC"}*\nUsage: ${ctx.prefix}private mode\n       ${ctx.prefix}public mode`);
  }
  s.mode = v;
  s.publicMode = v === "public";
  s.selfMode = v === "private";
  ctx.saveJSON(file, s);
  return ctx.talklessreply(v === "private" ? "🔒 *PRIVATE mode enabled* — only the owner and this session's sudo users can control TALKLESS XMD." : "🌍 *PUBLIC mode enabled* — everyone can control TALKLESS XMD.");
});

add("setprefix", "OWNER", "setprefix <symbol|unique|none|reset>", "Set this session's command prefix", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const p = ctx.args[0];
  const file = ctx.sessionFile("settings.json");
  const s = ctx.loadJSON(file, { publicMode: true, selfMode: false });
  if (!p) return ctx.talklessreply(`ℹ️ Prefix: *${s.customPrefix === "" ? "none" : s.customPrefix || "default (. and other symbols)"}*\nUsage: ${ctx.prefix}setprefix unique | ! | none | reset`);
  if (p.toLowerCase() === "unique") {
    const suffix = crypto.createHash("sha256").update(String(ctx.botPhoneNum || ctx.sender || "unlinked")).digest("hex").slice(0, 8);
    s.customPrefix = `!${suffix}`;
    ctx.saveJSON(file, s);
    return ctx.talklessreply(`✅ This session's prefix is *${s.customPrefix}*. In a shared group, use the prefix shown by the bot you want to control.`);
  }
  if (p.toLowerCase() === "reset") delete s.customPrefix;
  else if (p.toLowerCase() === "none") s.customPrefix = "";
  else s.customPrefix = p;
  ctx.saveJSON(file, s);
  return ctx.talklessreply(
    p.toLowerCase() === "reset" ? "✅ Prefix reset to default."
    : p.toLowerCase() === "none" ? "✅ No-prefix mode ON in private chats. Group commands still require a prefix to keep paired bots separate."
    : `✅ Prefix set to *${p}* for this session. Use a different prefix for each bot in a shared group.`
  );
});

add("prefixfree", "OWNER", "prefixfree on|off", "Allow recognized commands without a prefix in this session", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const value = parseOnOff(ctx.args[0]);
  if (value === null) return ctx.talklessreply(`Usage: ${ctx.prefix}prefixfree on|off`);
  const file = ctx.sessionFile("settings.json");
  const settings = ctx.loadJSON(file, { publicMode: true, selfMode: false });
  settings.prefixFree = value;
  ctx.saveJSON(file, settings);
  return ctx.talklessreply(value
    ? "✅ Prefix-free commands are ON for this session. Recognized commands work without a prefix. For isolation, enable this in private chat if other bots share the group."
    : "✅ Prefix-free commands are OFF for this session. Use this bot's prefix in groups.");
});

add("setbotname", "OWNER", "setbotname <name>", "Rename the bot", async (ctx) => {
  if (ownerOnly(ctx)) return;
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}setbotname <new name>`);
  ctx.setBotName(ctx.botPhoneNum, ctx.text.trim().slice(0, 40));
  return ctx.talklessreply(`✅ Bot name changed to *${ctx.text.trim().slice(0, 40)}*`);
});

const makeOwnerToggle = (name, desc) => async (ctx) => {
  if (ownerOnly(ctx)) return;
  const v = parseOnOff(ctx.args[0]);
  const cur = ctx.getToggle(name).enabled;
  if (v === null) return ctx.talklessreply(`ℹ️ *${name}* is *${cur ? "ON" : "OFF"}* (${desc}).\nUsage: ${ctx.prefix}${name} on/off`);
  ctx.setToggle(name, v);
  return ctx.talklessreply(`${v ? "✅" : "🚫"} *${name}* is now *${v ? "ON" : "OFF"}* — ${desc}.`);
};

add("autotyping", "OWNER", "autotyping on|off", "Show 'typing…' before replies", makeOwnerToggle("autotyping", "shows typing before replies"));
add(["autostatus", "autoviewstatus"], "OWNER", "autoviewstatus on|off", "Auto-view statuses", makeOwnerToggle("autostatus", "views contacts' statuses automatically"));

add(["autolike", "autoreactstatus"], "OWNER", "autoreactstatus on|off [emoji]", "React to statuses automatically", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const v = parseOnOff(ctx.args[0]);
  const cur = ctx.getToggle("autolike").enabled;
  if (v === null) return ctx.talklessreply(`ℹ️ *autoreactstatus* ${cur ? "ON" : "OFF"}\nUsage: ${ctx.prefix}autoreactstatus on|off [emoji …]`);
  ctx.setToggle("autolike", v);
  if (v && ctx.args[1]) {
    const file = ctx.sessionFile("statusSettings.json");
    const ss = ctx.loadJSON(file, { emojis: ["❤️", "💖", "💘", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🩷", "🔥"] });
    ss.emojis = ctx.args.slice(1).join(" ").split(/[|,\s]+/).filter(Boolean).slice(0, 12);
    ss.emoji = ss.emojis[0] || "❤️";
    ctx.saveJSON(file, ss);
  }
  const ss = ctx.loadJSON(ctx.sessionFile("statusSettings.json"), { emojis: ["❤️", "💖", "💘", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🩷", "🔥"] });
  return ctx.talklessreply(`${v ? "✅" : "🚫"} *autoreactstatus* ${v ? "ON" : "OFF"}${v ? `\n🎲 ${(ss.emojis || []).join(" ")}` : ""}`);
});

add("autorecord", "OWNER", "autorecord on|off [audio|video]", "Show recording presence without sending media", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const first = (ctx.args[0] || "").toLowerCase();
  const second = (ctx.args[1] || "").toLowerCase();
  const combined = parseOnOff(first);
  const kind = ["audio", "video"].includes(first) ? first : ["audio", "video"].includes(second) ? second : null;
  const v = kind ? parseOnOff(second) : combined;
  if (v === null || (first && !kind && combined === null)) {
    return ctx.talklessreply(
      `Usage: ${ctx.prefix}autorecord on|off\n       ${ctx.prefix}autorecord audio|video on|off\n\n` +
      `audio: *${ctx.getToggle("autorecord_audio").enabled ? "ON" : "OFF"}* | video: *${ctx.getToggle("autorecord_video").enabled ? "ON" : "OFF"}*`
    );
  }
  if (kind) ctx.setToggle(`autorecord_${kind}`, v);
  else {
    ctx.setToggle("autorecord_audio", v);
    ctx.setToggle("autorecord_video", v);
  }
  return ctx.talklessreply(`${v ? "✅" : "🚫"} Auto-recording presence ${v ? "ON" : "OFF"}${kind ? ` for ${kind}` : " for audio and video"}.`);
});

add("chatbot", "OWNER", "chatbot on|off", "AI chatbot in this chat", async (ctx) => {
  if (ctx.isGroup ? groupAdminOnly(ctx) : ownerOnly(ctx)) return;
  const v = parseOnOff(ctx.args[0]);
  const cur = !!ctx.getChatbotStatus(ctx.sender);
  if (v === null) return ctx.talklessreply(`ℹ️ Chatbot is *${cur ? "ON" : "OFF"}* in this chat.\nUsage: ${ctx.prefix}chatbot on/off${ctx.isGroup ? "\n_In groups I reply when tagged or replied to._" : ""}`);
  ctx.setChatbotStatus(ctx.sender, v);
  return ctx.talklessreply(`${v ? "✅" : "🚫"} Chatbot is now *${v ? "ON" : "OFF"}* in this chat.`);
});

add("addowner", "OWNER", "addowner <number|@tag|reply>", "Add an owner", async (ctx) => {
  if (rootOnly(ctx)) return;
  const num = String(ctx.pickTargetNumber(ctx.m, ctx.text) || "").replace(/\D/g, "");
  if (num.length < 8) return ctx.talklessreply(`Usage: ${ctx.prefix}addowner 2547XXXXXXXX (or tag / reply to the person)`);
  ctx.addOwner(num);
  return ctx.talklessreply(`✅ @${num} is now an owner.`);
});

add("delowner", "OWNER", "delowner <number|@tag|reply>", "Remove an owner", async (ctx) => {
  if (rootOnly(ctx)) return;
  const num = String(ctx.pickTargetNumber(ctx.m, ctx.text) || "").replace(/\D/g, "");
  if (num.length < 8) return ctx.talklessreply(`Usage: ${ctx.prefix}delowner 2547XXXXXXXX (or tag / reply to the person)`);
  ctx.delOwner(num);
  return ctx.talklessreply(`✅ ${num} removed from owners.`);
});

add("antidelete", "OWNER", "antidelete on|off  /  antidelete dm on|off", "Send deleted messages to the owner", async (ctx) => {
  const isDm = (ctx.args[0] || "").toLowerCase() === "dm";
  if (isDm || !ctx.isGroup) {
    if (ownerOnly(ctx)) return;
    const v = parseOnOff(isDm ? ctx.args[1] : ctx.args[0]);
    const file = ctx.sessionFile("dm_settings.json");
    const s = ctx.loadJSON(file, {});
    const cur = !!(s.__global__ && s.__global__.antidelete);
    if (v === null) return ctx.talklessreply(`ℹ️ Anti-delete for private chats is *${cur ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}antidelete dm on|off\n(In a group: ${ctx.prefix}antidelete on|off)`);
    s.__global__ = { ...(s.__global__ || {}), antidelete: v };
    ctx.saveJSON(file, s);
    return ctx.talklessreply(`${v ? "✅" : "🚫"} Anti-delete for private chats: *${v ? "ON" : "OFF"}* — deleted messages are sent to the owner.`);
  }
  return makeGroupToggle("antidelete", "deleted messages are sent to the owner")(ctx);
});

// ── Group protections
const sudoPath = (ctx) => ctx.sessionFile("sudo.json");
const loadSudoUsers = (ctx) => {
  const users = ctx.loadJSON(sudoPath(ctx), []);
  return Array.isArray(users) ? [...new Set(users.map((value) => String(value).replace(/\D/g, "")).filter((value) => value.length >= 7))] : [];
};
const phoneDigitsOnly = (value) => {
  const raw = String(value || "").trim();
  const domain = raw.includes("@") ? raw.split("@").pop().toLowerCase() : "";
  if (domain && !["s.whatsapp.net", "c.us", "whatsapp.net", "hosted"].includes(domain)) return "";
  const digits = raw.split("@")[0].split(":")[0].replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? digits : "";
};
const resolveStoredSudoNumber = async (ctx, stored) => {
  const participants = ctx.participants || [];
  const matchingParticipant = participants.find((participant) =>
    [participant?.id, participant?.jid, participant?.lid].filter(Boolean)
      .some((identity) => String(identity).split("@")[0].split(":")[0].replace(/\D/g, "") === stored)
  );
  for (const candidate of [matchingParticipant?.phoneNumber, matchingParticipant?.jid, matchingParticipant?.id]) {
    const number = phoneDigitsOnly(candidate);
    if (number) return number;
  }
  // Legacy records longer than E.164's 15-digit limit are likely saved LIDs.
  // Baileys resolves them from this paired session's local mapping database.
  if (stored.length > 15) {
    const mapping = ctx.talkless?.signalRepository?.lidMapping;
    if (typeof mapping?.getPNForLID === "function") {
      for (const suffix of ["@lid", "@hosted.lid"]) {
        try {
          const number = phoneDigitsOnly(await mapping.getPNForLID(`${stored}${suffix}`));
          if (number) return number;
        } catch (error) {
          console.error("Legacy sudo LID lookup failed:", error?.message || error);
        }
      }
    }
    return "";
  }
  return phoneDigitsOnly(stored);
};
const sudoListCommand = async (ctx) => {
  const users = loadSudoUsers(ctx);
  const resolved = await Promise.all(users.map((number) => resolveStoredSudoNumber(ctx, number)));
  const repaired = users.map((number, index) => resolved[index] || number);
  if (repaired.some((number, index) => number !== users[index])) ctx.saveJSON(sudoPath(ctx), [...new Set(repaired)]);
  const rows = users.map((number, index) => resolved[index]
    ? `${index + 1}. +${resolved[index]}`
    : `${index + 1}. ⚠️ Unresolved saved ID: ${number} — re-add using the real phone number`);
  return ctx.talklessreply(users.length
    ? `🛡️ *SUDO USERS (${users.length})*\n${rows.join("\n")}`
    : "🛡️ No sudo users are configured for this WhatsApp session.");
};
const changeSudo = (remove = false) => async (ctx) => {
  if (rootOnly(ctx)) return;
  const number = String(await ctx.pickTargetNumber(ctx.m, ctx.text) || "").replace(/\D/g, "");
  if (number.length < 7) return ctx.talklessreply(`❌ I couldn't resolve a real phone number. Use ${ctx.prefix}${remove ? "delsudo" : "addsudo"} <country-code number>, or tag/reply to a contact whose number this session can resolve.`);
  const users = loadSudoUsers(ctx);
  const exists = users.includes(number);
  if (remove && !exists) return ctx.talklessreply(`ℹ️ +${number} is not on this session's sudo list.`);
  if (!remove && exists) return ctx.talklessreply(`ℹ️ +${number} is already a sudo user.`);
  const next = remove ? users.filter((value) => value !== number) : [...users, number];
  ctx.saveJSON(sudoPath(ctx), next);
  return ctx.talklessreply(`${remove ? "✅ Removed" : "✅ Added"} +${number} ${remove ? "from" : "to"} this session's sudo list.`);
};
add(["sudo", "listsudo", "sudolist"], "OWNER", "sudo list|add|remove [number]", "Manage delegated sudo access", async (ctx) => {
  if (!ctx.canControl) return ctx.talklessreply("❌ Owner or sudo access required.");
  const action = (ctx.args[0] || "list").toLowerCase();
  if (action === "list") return sudoListCommand(ctx);
  if (["add", "remove", "del", "delete"].includes(action)) {
    return changeSudo(["remove", "del", "delete"].includes(action))({ ...ctx, text: ctx.args.slice(1).join(" ") });
  }
  return ctx.talklessreply(`Usage: ${ctx.prefix}sudo list\n       ${ctx.prefix}sudo add <number|@tag|reply>\n       ${ctx.prefix}sudo remove <number|@tag|reply>`);
});
add(["addsudo", "sudoadd"], "OWNER", "addsudo <number|@tag|reply>", "Grant per-session sudo access", changeSudo(false));
add(["delsudo", "removesudo", "sudoremove"], "OWNER", "delsudo <number|@tag|reply>", "Remove per-session sudo access", changeSudo(true));
add("antiedit", "OWNER", "antiedit on|off", "Send original and edited message text to this paired account", async (ctx) => {
  if (ownerOnly(ctx)) return;
  const file = ctx.sessionFile("antiedit.json");
  const setting = ctx.loadJSON(file, { enabled: true });
  const value = parseOnOff(ctx.args[0]);
  if (value === null) return ctx.talklessreply(`✏️ Anti-edit is *${setting.enabled === false ? "OFF" : "ON"}*.\nUsage: ${ctx.prefix}antiedit on|off`);
  ctx.saveJSON(file, { enabled: value });
  return ctx.talklessreply(`${value ? "✅" : "🚫"} Anti-edit alerts are ${value ? "ON" : "OFF"} for this paired session.`);
});

add("wordcount", "UTILITIES", "wordcount <text>", "Count words, characters, lines and paragraphs", async (ctx) => {
  const input = String(ctx.text || "");
  if (!input.trim()) return ctx.talklessreply(`Usage: ${ctx.prefix}wordcount <text>`);
  const words = input.trim().split(/\s+/).length;
  const lines = input.split(/\r?\n/).length;
  const paragraphs = input.trim().split(/\n\s*\n/).filter(Boolean).length;
  return ctx.talklessreply(`📊 *TEXT STATS*\nWords: ${words} • Characters: ${input.length}\nLines: ${lines} • Paragraphs: ${paragraphs}`);
});
add("urlencode", "UTILITIES", "urlencode <text>", "Encode text for a URL", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}urlencode <text>`);
  return ctx.talklessreply(encodeURIComponent(ctx.text));
});
add("urldecode", "UTILITIES", "urldecode <encoded text>", "Decode URL-encoded text", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}urldecode <encoded text>`);
  try { return ctx.talklessreply(decodeURIComponent(ctx.text.replace(/\+/g, " "))); }
  catch { return ctx.talklessreply("❌ That URL-encoded text is invalid."); }
});
add("hex", "UTILITIES", "hex <text>", "Convert text to hexadecimal", async (ctx) => {
  if (!ctx.text) return ctx.talklessreply(`Usage: ${ctx.prefix}hex <text>`);
  return ctx.talklessreply(Buffer.from(ctx.text, "utf8").toString("hex"));
});
add("unhex", "UTILITIES", "unhex <hex>", "Convert hexadecimal to text", async (ctx) => {
  const value = String(ctx.text || "").replace(/\s+/g, "");
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return ctx.talklessreply(`Usage: ${ctx.prefix}unhex <even-length hex>`);
  return ctx.talklessreply(Buffer.from(value, "hex").toString("utf8"));
});

// ── Group protections
for (const [key, what] of Object.entries(GROUP_MODES)) {
  add(key, "GROUP", `${key} off|delete|warn|kick`, `Action for ${what}`, makeGroupMode(key, what));
}
for (const [key, what] of Object.entries(GROUP_TOGGLES)) {
  add(key, "GROUP", `${key} on|off`, `Protect against ${what}`, makeGroupToggle(key, what));
}

// ── Profile picture (general utility)
const getProfilePicture = async (ctx) => {
  const mentionedOrReplied = ctx.getGroupTargets(ctx.args || [])[0];
  const numberTarget = (ctx.args || []).map((value) => String(value).replace(/[^0-9]/g, "")).find((value) => value.length >= 7);
  const target = mentionedOrReplied || (numberTarget ? `${numberTarget}@s.whatsapp.net` : ctx.msgSender);
  if (!target) return ctx.talklessreply(`Usage: ${ctx.prefix}getpp @member, reply to a message, or provide a phone number`);
  try {
    const pictureUrl = await ctx.talkless.profilePictureUrl(target, "image");
    if (!pictureUrl) throw new Error("profile picture not available");
    const label = `@${String(target).split("@")[0].split(":")[0]}`;
    return ctx.talkless.sendMessage(ctx.sender, {
      image: { url: pictureUrl },
      caption: `🖼️ *Profile picture*\n👤 ${label}`,
      mentions: [target]
    }, { quoted: ctx.m });
  } catch (error) {
    console.error("getpp failed:", error.message);
    return ctx.talklessreply("❌ This person has no visible profile picture, or WhatsApp did not allow access to it.");
  }
};
add(["getpp", "pp", "profilepic"], "GENERAL", "getpp @member", "Get a user's profile picture", getProfilePicture);

// Group administration commands (add, kick, promote, demote, mute, tagall, link, pin, warn, setname …)
// live in helper/group-admin.js and are dispatched from case.js, the same way as the sticker commands.

require("./helper/additional-commands")(add);
require("./helper/extra-commands")(add);   // logo styles, image editors, ttp, tomp3, tts, qr, wiki, currency, crypto, fun
require("./helper/owner-commands")(add);   // block, unblock, join, leave, setbio, stats, restart, ownerhelp
require("./helper/pack-core")(add);       // anticall, welcome/goodbye, notes, broadcast, new anti-* guards
require("./helper/pack-media")(add);      // anime, reactions, lyrics, soundcloud, bible/quran, tools

// -------------------------------- menu builder --------------------------------

// Keep the command directory organized, with Owner tools near the top.
function buildMenu(ctx) {
  const { prefix, sessionFile, loadJSON } = ctx;
  const settings = loadJSON(sessionFile("settings.json"), { publicMode: true, selfMode: false });
  const p = prefix || ".";
  const mode = settings.selfMode || settings.mode === "private" || settings.publicMode === false ? "𝐏𝐑𝐈𝐕𝐀𝐓𝐄" : "𝐏𝐔𝐁𝐋𝐈𝐂";
  const prefixMode = settings.prefixFree === true ? "PREFIX-FREE ON" : "PREFIX REQUIRED";
  const sections = [
    ["𝐆𝐄𝐍𝐄𝐑𝐀𝐋", ["menu", "help", "ping", "alive", "uptime", "botinfo", "owner", "support", "time", "id", "jid", "chatid", "msgid", "channelid", "getpp", "calc", "choose", "poll", "reverse", "joke", "quote", "trivia", "compliment"]],
    ["𝐎𝐖𝐍𝐄𝐑", ["mode", "public", "private", "pair", "delpair", "setbotname", "setprefix", "prefixfree", "getsettings", "addowner", "delowner", "sudo", "addsudo", "delsudo", "listsudo", "addemoji", "addsticker", "block", "unblock", "blocklist", "join", "leave", "setbio", "stats", "restart", "ownerhelp", "antidelete", "antiedit", "chatbot", "autolike", "autoreactstatus", "autosavestatus", "autorecord", "autostatus", "autotyping", "autoviewstatus"]],
    ["𝐆𝐀𝐌𝐄𝐒", ["8ball", "coin", "dice", "guess", "rps", "tetris", "truth", "dare", "pickupline", "fact", "ship", "rate", "dog", "cat", "meme"]],
    ["𝐔𝐓𝐈𝐋𝐈𝐓𝐈𝐄𝐒", ["base64", "unbase64", "binary", "unbinary", "hash", "sha256", "uuid", "password", "upper", "lower", "fancy", "count", "wordcount", "urlencode", "urldecode", "hex", "unhex", "json", "define", "weather", "timestamp", "percentage", "random", "randomnum", "qr", "shorten", "ssweb", "currency", "crypto", "wiki", "ip"]],
    ["𝐀𝐈 𝐂𝐇𝐀𝐓 & 𝐓𝐄𝐗𝐓", ["ai", "chat", "gpt", "gemini", "translate", "summarize", "explain", "rewrite", "caption", "tweet", "email", "essay", "poem", "story", "sonu", "songlyrics", "encouragement"]],
    ["𝐀𝐈 𝐈𝐌𝐀𝐆𝐄 𝐂𝐑𝐄𝐀𝐓𝐈𝐎𝐍", ["image", "imagine", "imagestyles", "flux", "realistic", "anime", "3d", "turbo", "neon", "cyberpunk", "fantasy", "watercolor", "oilpainting", "pixelart", "sketch", "cartoon", "vaporwave", "portrait", "wallpaper", "poster"]],
    ["𝐀𝐈 𝐌𝐔𝐒𝐈𝐂 & 𝐒𝐎𝐍𝐆𝐒", ["generate-song"]],
    ["𝐌𝐄𝐃𝐈𝐀 𝐃𝐎𝐖𝐍𝐋𝐎𝐀𝐃𝐄𝐑𝐒", ["play", "song", "mp3", "audio", "video", "ytmp3", "ytsearch", "search", "tiktok", "facebook", "instagram", "mediafire", "github", "npm"]],
    ["𝐒𝐓𝐈𝐂𝐊𝐄𝐑 𝐓𝐎𝐎𝐋𝐒", ["sticker", "sticker2", "s", "tosticker", "toimg", "toimage", "take", "steal", "cropsticker", "stickerinfo", "addsticker"]],
    ["𝐋𝐎𝐆𝐎 & 𝐓𝐄𝐗𝐓 𝐃𝐄𝐒𝐈𝐆𝐍", ["logo", "namelogo", "textpro", "neonlogo", "firelogo", "goldlogo", "pinklogo", "matrixlogo", "icelogo", "sunsetlogo", "royallogo", "glitchlogo", "logostyles", "ttp"]],
    ["𝐈𝐌𝐀𝐆𝐄 𝐄𝐃𝐈𝐓𝐈𝐍𝐆", ["blur", "grayscale", "sepia", "invert", "brighten", "sharpen", "rotate", "flip", "mirror", "pixelate", "circle"]],
    ["𝐀𝐔𝐃𝐈𝐎 & 𝐅𝐈𝐋𝐄𝐒", ["tomp3", "tts", "doc", "save", "savestatus", "vv", "cancel"]],
    ["𝐆𝐑𝐎𝐔𝐏", ["add", "kick", "kickall", "promote", "demote", "admins", "members", "groupinfo", "botadmin", "link", "pin", "unpin", "revoke", "setname", "setdesc", "warn", "warnings", "listwarn", "warnlist", "warnlimit", "resetwarn", "mute", "unmute", "tagall", "tagadmins", "hidetag", "lock", "unlock", "del", "antilink", "antiimage", "antisticker", "antiforward", "antibot", "antitag", "antitagadmin", "antipromote", "antidemote", "antimentiongroup", "antiviewonce"]]
  ];
  // Every command added by a pack (or any future module) that isn't already
  // listed above is appended under its own category, so the menu never drifts
  // behind the registry again.
  const listed = new Set(sections.flatMap(([, names]) => names));
  const CATEGORY_TITLES = {
    GENERAL: "𝐆𝐄𝐍𝐄𝐑𝐀𝐋", OWNER: "𝐎𝐖𝐍𝐄𝐑", GROUP: "𝐆𝐑𝐎𝐔𝐏", AI: "𝐀𝐈 𝐂𝐇𝐀𝐓 & 𝐓𝐄𝐗𝐓",
    MEDIA: "𝐌𝐄𝐃𝐈𝐀", DOWNLOADERS: "𝐌𝐄𝐃𝐈𝐀 𝐃𝐎𝐖𝐍𝐋𝐎𝐀𝐃𝐄𝐑𝐒", UTILITIES: "𝐔𝐓𝐈𝐋𝐈𝐓𝐈𝐄𝐒",
    TOOLS: "𝐓𝐎𝐎𝐋𝐒", FUN: "𝐅𝐔𝐍", ANIME: "𝐀𝐍𝐈𝐌𝐄", REACTION: "𝐑𝐄𝐀𝐂𝐓𝐈𝐎𝐍𝐒",
    RELIGION: "𝐑𝐄𝐋𝐈𝐆𝐈𝐎𝐍", NOTES: "𝐍𝐎𝐓𝐄𝐒", CONVERT: "𝐂𝐎𝐍𝐕𝐄𝐑𝐓", GAMES: "𝐆𝐀𝐌𝐄𝐒"
  };
  const extra = new Map();
  for (const [name, entry] of Object.entries(COMMANDS)) {
    if (listed.has(name) || !entry?.name) continue;
    const title = CATEGORY_TITLES[entry.category] || "𝐎𝐓𝐇𝐄𝐑";
    if (!extra.has(title)) extra.set(title, []);
    const bucket = extra.get(title);
    if (!bucket.includes(entry.name)) bucket.push(entry.name);
  }
  for (const [title, commands] of extra) sections.push([title, commands]);

  const body = sections.map(([title, commands]) => [
    `┏▣ ✦ ${title} ✦`,
    ...commands.map((command) => `┃ ✦ ${command}`),
    "┗▣"
  ].join("\n")).join("\n\n");
  return `┏▣ ✦ 𝐓𝐀𝐋𝐊𝐋𝐄𝐒𝐒 𝐗𝐌𝐃 ✦
┃ 🟢 𝐎𝐍𝐋𝐈𝐍𝐄 • ${mode}
┃ 𝐏𝐑𝐄𝐅𝐈𝐗: ${p} • ${prefixMode}
┗▣

${body}`;
}
// ------------------------------------ API ------------------------------------

module.exports = {
  buildMenu,
  /** true when this module implements the command */
  has: (name) => Object.prototype.hasOwnProperty.call(COMMANDS, name),
  /** run a command; returns true when it was handled */
  run: async (name, ctx) => {
    const entry = COMMANDS[name];
    if (!entry) return false;
    await entry.handler({ ...ctx, command: name });
    return true;
  },
  names: () => Object.keys(COMMANDS),
  validateSocialLink
};
