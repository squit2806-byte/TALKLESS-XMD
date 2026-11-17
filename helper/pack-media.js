/**
 * TALKLESS XMD — command pack (media, anime, reactions, fun, religion, tools).
 *
 * All sources here are keyless public endpoints (nekos.best, lyrics.ovh,
 * bible-api.com, alquran.cloud, GitHub, npm, is.gd) or local tools (yt-dlp,
 * ffmpeg). Nothing is a stub: if a service is unreachable the command says so
 * instead of pretending to work.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const axios = require("axios");
const ffmpeg = require("fluent-ffmpeg");
const ytdlp = require("youtube-dl-exec");
const { makeLogo, STYLES } = require("./logo-maker");

const http = axios.create({ timeout: 25000, headers: { "User-Agent": "TALKLESS-XMD/3.0" } });
const digits = (value) => String(value || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const pick = (list) => list[Math.floor(Math.random() * list.length)];

const ffmpegBin = () => {
  if (process.env.FFMPEG_PATH) ffmpeg.setFfmpegPath(process.env.FFMPEG_PATH);
  return ffmpeg;
};

/** Download a URL with yt-dlp into a temp folder and return the media buffer. */
const ytDlpDownload = async (url, kind = "video") => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tlx-"));
  const base = {
    noWarnings: true,
    noCheckCertificates: true,
    output: path.join(dir, "media.%(ext)s"),
    forceOverwrites: true
  };
  const options = kind === "audio"
    ? { ...base, extractAudio: true, audioFormat: "mp3", audioQuality: 5 }
    : { ...base, format: "bestvideo*+bestaudio/best", mergeOutputFormat: "mp4" };
  try {
    await ytdlp(url, options);
    const file = fs.readdirSync(dir).find((name) => /\.(mp3|m4a|mp4|webm|mkv|opus)$/i.test(name));
    if (!file) throw new Error("no media produced");
    const buffer = fs.readFileSync(path.join(dir, file));
    const ext = path.extname(file).slice(1).toLowerCase();
    return { buffer, ext, title: file.replace(/\.[^.]+$/, "") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

/** Run an ffmpeg job on a buffer and return the output buffer. */
const runFfmpeg = (inputBuffer, inputExt, build) => new Promise((resolve, reject) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tlx-ff-"));
  const input = path.join(dir, `in.${inputExt}`);
  const output = path.join(dir, "out.mp4");
  fs.writeFileSync(input, inputBuffer);
  build(ffmpegBin()(input), output)
    .on("end", () => {
      try {
        const buffer = fs.readFileSync(output);
        fs.rmSync(dir, { recursive: true, force: true });
        resolve(buffer);
      } catch (error) {
        reject(error);
      }
    })
    .on("error", (error) => {
      fs.rmSync(dir, { recursive: true, force: true });
      reject(error);
    })
    .run();
});

/** Upload a buffer: catbox for any file, telegra.ph for images. */
const uploadBuffer = async (buffer, mimetype, fileName = "file") => {
  const isImage = /^image\//.test(String(mimetype || ""));
  const form = new FormData();
  const blob = new Blob([buffer], { type: mimetype || "application/octet-stream" });
  if (isImage) {
    form.append("file", blob, fileName.includes(".") ? fileName : `upload.${isImage ? "jpg" : "bin"}`);
    const response = await fetch("https://telegra.ph/upload", { method: "POST", body: form });
    const data = await response.json();
    const src = Array.isArray(data) ? data[0]?.src : null;
    if (!src) throw new Error(data?.error || "upload rejected");
    return `https://telegra.ph${src}`;
  }
  form.append("reqtype", "fileupload");
  form.append("fileToUpload", blob, fileName);
  const response = await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form });
  const url = (await response.text()).trim();
  if (!/^https?:\/\//.test(url)) throw new Error(url.slice(0, 80) || "upload rejected");
  return url;
};

module.exports = function registerMediaPack(add) {
  // ───────────────────────── anime images & reactions (nekos.best) ─────────────────────────

  const sendNekos = async (ctx, category) => {
    try {
      const { data } = await http.get(`https://nekos.best/api/v2/${category}`);
      const result = data?.results?.[0];
      if (!result?.url) throw new Error("empty result");
      const isGif = /\.gif($|\?)/i.test(result.url);
      const caption = `✨ *${ctx.command}*${result.artist_name ? `\n🎨 ${result.artist_name}` : ""}`;
      return ctx.talkless.sendMessage(ctx.sender, isGif
        ? { video: { url: result.url }, gifPlayback: true, caption, mimetype: "video/mp4" }
        : { image: { url: result.url }, caption }, { quoted: ctx.m });
    } catch (error) {
      console.error(`${ctx.command} failed:`, error?.message || error);
      return ctx.talklessreply(`❌ The ${ctx.command} service didn't respond. Try again.`);
    }
  };

  const ANIME = {
    waifu: "waifu",
    neko: "neko",
    husby: "husbando",
    husbando: "husbando",
    kitsune: "kitsune"
  };
  for (const [name, category] of Object.entries(ANIME)) {
    add(name, "ANIME", name, `Random anime ${name}`, (ctx) => sendNekos(ctx, category));
  }

  // Names from the reference menu → nekos.best endpoint that actually exists.
  const REACTIONS = {
    kiss: "kiss", hug: "hug", slap: "slap", pat: "pat", cuddle: "cuddle",
    bite: "bite", lick: "lick", bonk: "bonk", yeet: "yeet", nom: "nom",
    tickle: "tickle", facepalm: "facepalm", feed: "feed", handhold: "handhold",
    shoot: "shoot", punch: "punch", stare: "stare", sleep: "sleep", shrug: "shrug",
    pout: "pout", bored: "bored", laugh: "laugh", dance: "dance", cry: "cry",
    blush: "blush", smile: "smile", wave: "wave", happy: "happy", bully: "bully",
    wink: "wink", highfive: "highfive", peace: "peace", think: "think", smug: "smug",
    thumbsup: "thumbsup", spin: "spin",
    glomp: "hug", comfort: "hug", poke: "pat", boop: "pat", kickgif: "kick",
    thinking: "think", embarrassed: "blush", shy: "blush", love: "kiss",
    victory: "highfive", clap: "dance", excited: "dance", confused: "think",
    sad: "cry", tired: "sleep", surprised: "stare"
  };
  for (const [name, category] of Object.entries(REACTIONS)) {
    add(name, "REACTION", name, `${name} reaction gif`, (ctx) => sendNekos(ctx, category));
  }

  // ───────────────────────── logo / text design ─────────────────────────

  const LOGO_COMMANDS = {
    aqualogo: "aqua", bloodlogo: "blood", bronzelogo: "bronze", chromelogo: "chrome",
    copperlogo: "copper", crystallogo: "crystal", darkmagiclogo: "darkmagic",
    diamondlogo: "diamond", dragonlogo: "dragon", glowlogo: "glow", gradientlogo: "gradient",
    iceglowlogo: "iceglow", lightninglogo: "lightning", moonlogo: "moon", phoenixlogo: "phoenix",
    platinumlogo: "platinum", rainbowlogo: "rainbow", shadowlogo: "shadow", silverlogo: "silver",
    smokelogo: "smoke", steellogo: "steel", sunlogo: "sun", titaniumlogo: "titanium", wizardlogo: "wizard"
  };
  for (const [name, style] of Object.entries(LOGO_COMMANDS)) {
    add(name, "TOOLS", `${name} <text>`, `${style} style logo`, async (ctx) => {
      const text = String(ctx.text || "").trim();
      if (!text) return ctx.talklessreply(`Usage: ${ctx.prefix}${name} Your Name`);
      try {
        const png = await makeLogo(text, style);
        return ctx.talkless.sendMessage(ctx.sender, { image: png, caption: `🎨 *${style.toUpperCase()} LOGO*` }, { quoted: ctx.m });
      } catch (error) {
        console.error(`${name} failed:`, error?.message || error);
        return ctx.talklessreply("❌ I couldn't render that logo. Keep the text under 48 characters.");
      }
    });
  }

  add("logomenu", "TOOLS", "logomenu", "List logo styles", async (ctx) => {
    const styles = Object.keys(STYLES).map((style) => `${style}logo`).join(" • ");
    return ctx.talklessreply(`🎨 *LOGO STYLES*\n${styles}\n\nExample: ${ctx.prefix}neonlogo TALKLESS`);
  });

  // ───────────────────────── media tools ─────────────────────────

  add(["lyrics", "lyricfind"], "MEDIA", "lyrics <artist> - <title>", "Find song lyrics", async (ctx) => {
    const raw = String(ctx.text || "").trim();
    if (!raw) return ctx.talklessreply(`Usage: ${ctx.prefix}lyrics Coldplay - Yellow`);
    const [artist, ...rest] = raw.split(/\s+-\s+|\s+—\s+/);
    const title = rest.join(" ").trim();
    if (!artist || !title) return ctx.talklessreply(`Usage: ${ctx.prefix}lyrics Coldplay - Yellow`);
    try {
      const { data } = await http.get(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`);
      if (!data?.lyrics) throw new Error("not found");
      return ctx.talklessreply(`🎵 *${title}* — ${artist}\n\n${data.lyrics.slice(0, 3000)}`);
    } catch (error) {
      console.error("lyrics failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't find lyrics for that song.");
    }
  });

  add(["soundcloud", "scdl"], "MEDIA", "soundcloud <link|search>", "Download SoundCloud audio", async (ctx) => {
    const input = String(ctx.text || "").trim();
    if (!input) return ctx.talklessreply(`Usage: ${ctx.prefix}soundcloud <soundcloud link or song name>`);
    const url = /^https?:\/\//i.test(input) ? input : `scsearch1:${input}`;
    try {
      const { buffer, ext } = await ytDlpDownload(url, "audio");
      return ctx.talkless.sendMessage(ctx.sender, {
        audio: buffer,
        mimetype: "audio/mpeg",
        fileName: `soundcloud.${ext === "mp3" ? "mp3" : "mp3"}`,
        ptt: false
      }, { quoted: ctx.m });
    } catch (error) {
      console.error("soundcloud failed:", error?.message || error);
      return ctx.talklessreply("❌ SoundCloud download failed. Check the link and try again.");
    }
  });

  add(["twitter", "x"], "MEDIA", "twitter <link>", "Download a Twitter/X video", async (ctx) => {
    const url = String(ctx.text || "").trim();
    if (!/^https?:\/\//i.test(url)) return ctx.talklessreply(`Usage: ${ctx.prefix}twitter https://x.com/...`);
    try {
      const { buffer, ext } = await ytDlpDownload(url, "video");
      return ctx.talkless.sendMessage(ctx.sender, {
        video: buffer, mimetype: "video/mp4", fileName: `twitter.${ext === "mp4" ? "mp4" : "mp4"}`
      }, { quoted: ctx.m });
    } catch (error) {
      console.error("twitter failed:", error?.message || error);
      return ctx.talklessreply("❌ That post couldn't be downloaded. It may be private or unsupported.");
    }
  });

  add(["pinterest", "pin"], "MEDIA", "pinterest <link>", "Download a Pinterest video/image", async (ctx) => {
    const url = String(ctx.text || "").trim();
    if (!/^https?:\/\//i.test(url)) return ctx.talklessreply(`Usage: ${ctx.prefix}pinterest https://pin.it/...`);
    try {
      const { buffer, ext } = await ytDlpDownload(url, "video");
      const isImage = ["jpg", "jpeg", "png", "webp"].includes(ext);
      return ctx.talkless.sendMessage(ctx.sender, isImage
        ? { image: buffer, caption: "📌 Pinterest" }
        : { video: buffer, mimetype: "video/mp4", caption: "📌 Pinterest" }, { quoted: ctx.m });
    } catch (error) {
      console.error("pinterest failed:", error?.message || error);
      return ctx.talklessreply("❌ That pin couldn't be downloaded.");
    }
  });

  add("snapchat", "MEDIA", "snapchat <link>", "Download a Snapchat video", async (ctx) => {
    const url = String(ctx.text || "").trim();
    if (!/^https?:\/\//i.test(url)) return ctx.talklessreply(`Usage: ${ctx.prefix}snapchat https://snapchat.com/...`);
    try {
      const { buffer } = await ytDlpDownload(url, "video");
      return ctx.talkless.sendMessage(ctx.sender, { video: buffer, mimetype: "video/mp4" }, { quoted: ctx.m });
    } catch (error) {
      console.error("snapchat failed:", error?.message || error);
      return ctx.talklessreply("❌ Snapchat download failed for that link.");
    }
  });

  add("trim", "CONVERT", "trim <start> <seconds>", "Trim a replied video", async (ctx) => {
    const start = Number.parseFloat(ctx.args[0]);
    const length = Number.parseFloat(ctx.args[1]);
    if (!Number.isFinite(start) || !Number.isFinite(length) || length <= 0) {
      return ctx.talklessreply(`Usage: reply to a video with ${ctx.prefix}trim 0 15`);
    }
    try {
      const buffer = await ctx.getMediaBuffer(["videoMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to a video with this command.");
      const output = await runFfmpeg(buffer, "mp4", (command, out) => command
        .setStartTime(start)
        .duration(length)
        .videoCodec("libx264")
        .audioCodec("aac")
        .outputOptions(["-movflags", "+faststart"])
        .save(out));
      return ctx.talkless.sendMessage(ctx.sender, { video: output, mimetype: "video/mp4", caption: `✂️ Trimmed ${length}s from ${start}s` }, { quoted: ctx.m });
    } catch (error) {
      console.error("trim failed:", error?.message || error);
      return ctx.talklessreply("❌ Trimming failed. Make sure ffmpeg is available on the host.");
    }
  });

  add(["togif", "egif"], "CONVERT", "togif", "Turn a replied video into a GIF", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["videoMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to a short video with this command.");
      const output = await runFfmpeg(buffer, "mp4", (command, out) => command
        .duration(8)
        .noAudio()
        .videoFilters("fps=12,scale=480:-2:flags=lanczos")
        .videoCodec("libx264")
        .outputOptions(["-movflags", "+faststart"])
        .save(out));
      return ctx.talkless.sendMessage(ctx.sender, { video: output, gifPlayback: true, mimetype: "video/mp4", caption: "🎞️ GIF" }, { quoted: ctx.m });
    } catch (error) {
      console.error("togif failed:", error?.message || error);
      return ctx.talklessreply("❌ GIF conversion failed. Check that ffmpeg is installed.");
    }
  });

  add("tovideo", "CONVERT", "tovideo", "Turn a replied image into a short video", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tlx-img-"));
      const input = path.join(dir, "in.jpg");
      const output = path.join(dir, "out.mp4");
      fs.writeFileSync(input, buffer);
      await new Promise((resolve, reject) => {
        ffmpegBin()(input)
          .inputOptions(["-loop", "1"])
          .videoFilters("scale=720:trunc(720/iw)*ih,setsar=1")
          .videoCodec("libx264")
          .outputOptions(["-pix_fmt", "yuv420p", "-movflags", "+faststart", "-t", "5"])
          .save(output)
          .on("end", resolve)
          .on("error", reject);
      });
      const video = fs.readFileSync(output);
      fs.rmSync(dir, { recursive: true, force: true });
      return ctx.talkless.sendMessage(ctx.sender, { video, mimetype: "video/mp4", caption: "🎬 5-second video" }, { quoted: ctx.m });
    } catch (error) {
      console.error("tovideo failed:", error?.message || error);
      return ctx.talklessreply("❌ Video creation failed. Check that ffmpeg is installed.");
    }
  });

  add("ptv", "MEDIA", "ptv", "Send a replied video as a video note", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["videoMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to a short video with this command.");
      return ctx.talkless.sendMessage(ctx.sender, { video: buffer, ptv: true, mimetype: "video/mp4" }, { quoted: ctx.m });
    } catch (error) {
      console.error("ptv failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't send that as a video note.");
    }
  });

  // ───────────────────────── fun ─────────────────────────

  const FUN = {
    flirt: ["Are you a magician? Because whenever I look at you, everyone else disappears.", "Do you have a map? I keep getting lost in your eyes."],
    insult: ["You bring everyone so much joy… when you leave the room.", "Your secrets are safe with me — I wasn't listening anyway."],
    paranoia: ["They know. Act normal.", "Check your notifications. Now check them again.", "That noise? Probably nothing. Probably."],
    pies: ["🥧 Apple pie — classic.", "🥧 Meat pie — underrated.", "🥧 Chocolate pie — elite."],
    question: ["If you could live anywhere, where would it be?", "What's one thing you'd change about today?", "Coffee or tea — defend your answer."],
    tod: ["Truth or dare? Pick one, no backing out.", "Dare: send the last photo in your gallery.", "Truth: what's your most-used emoji?"],
    wyr: ["Would you rather be always 10 minutes late or always 20 minutes early?", "Would you rather lose your phone or your wallet?"]
  };
  for (const [name, lines] of Object.entries(FUN)) {
    add(name, "FUN", name, `Random ${name}`, async (ctx) => ctx.talklessreply(`🎲 ${pick(lines)}`));
  }

  add("gayrate", "FUN", "gayrate [@user]", "Silly percentage for fun", async (ctx) => {
    const target = ctx.getGroupTargets(ctx.args || [])[0] || ctx.msgSender;
    const seed = [...String(target)].reduce((total, char) => total + char.charCodeAt(0), 0);
    return ctx.talklessreply(`🌈 @${digits(target)} is ${seed % 101}% gay (purely for fun).`);
  });

  add("wasted", "FUN", "wasted [@user]", "Wasted meter", async (ctx) => {
    const target = ctx.getGroupTargets(ctx.args || [])[0] || ctx.msgSender;
    const seed = [...String(target)].reduce((total, char) => total + char.charCodeAt(0), 0);
    return ctx.talklessreply(`🍺 @${digits(target)} is ${seed % 101}% wasted.`);
  });

  // ───────────────────────── religion ─────────────────────────

  add(["bible", "verse"], "RELIGION", "bible <book chapter:verse>", "Look up a Bible verse", async (ctx) => {
    const reference = String(ctx.text || "").trim();
    if (!reference) return ctx.talklessreply(`Usage: ${ctx.prefix}bible john 3:16`);
    try {
      const { data } = await http.get(`https://bible-api.com/${encodeURIComponent(reference)}`);
      if (!data?.text) throw new Error("not found");
      return ctx.talklessreply(`📖 *${data.reference}*\n\n${data.text.trim()}\n\n_${data.translation_name || data.translation_id}_`);
    } catch (error) {
      console.error("bible failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't find that verse. Try e.g. john 3:16.");
    }
  });

  add("biblelist", "RELIGION", "biblelist", "List Bible books", async (ctx) => {
    const books = ["Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua", "Judges", "Ruth", "1 Samuel", "2 Samuel",
      "1 Kings", "2 Kings", "Psalms", "Proverbs", "Isaiah", "Jeremiah", "Ezekiel", "Daniel", "Matthew", "Mark", "Luke", "John",
      "Acts", "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians", "Philippians", "Colossians", "Hebrews",
      "James", "1 Peter", "2 Peter", "1 John", "Revelation"];
    return ctx.talklessreply(`📚 *BIBLE BOOKS*\n${books.join(" • ")}\n\nExample: ${ctx.prefix}bible john 3:16`);
  });

  add("biblerandom", "RELIGION", "biblerandom", "Random Bible verse", async (ctx) => {
    const verse = `${pick(["john", "psalms", "proverbs", "isaiah", "romans", "matthew"])} ${1 + Math.floor(Math.random() * 20)}:${1 + Math.floor(Math.random() * 20)}`;
    try {
      const { data } = await http.get(`https://bible-api.com/${encodeURIComponent(verse)}`);
      return ctx.talklessreply(`📖 *${data.reference}*\n\n${String(data.text || "").trim()}`);
    } catch {
      return ctx.talklessreply("❌ The verse service is busy. Try again.");
    }
  });

  add(["quran", "ayah"], "RELIGION", "quran <surah:ayah>", "Look up a Quran ayah", async (ctx) => {
    const reference = String(ctx.text || "").trim() || `${1 + Math.floor(Math.random() * 114)}:1`;
    const target = /^\d+:\d+$/.test(reference) ? reference : "2:255";
    try {
      const [english, arabic] = await Promise.all([
        http.get(`https://api.alquran.cloud/v1/ayah/${target}/en.asad`),
        http.get(`https://api.alquran.cloud/v1/ayah/${target}/ar.alafasy`).catch(() => ({ data: {} }))
      ]);
      const data = english.data?.data;
      if (!data) throw new Error("not found");
      return ctx.talklessreply(
        `🕌 *Surah ${data.surah?.englishName || ""} ${target}*\n\n` +
        `${arabic.data?.data?.text || ""}\n\n${data.text}\n\n— ${data.surah?.englishName} ${data.surah?.number}:${data.numberInSurah}`
      );
    } catch (error) {
      console.error("quran failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't fetch that ayah. Use e.g. 2:255.");
    }
  });

  add("quranrandom", "RELIGION", "quranrandom", "Random Quran ayah", async (ctx) => {
    const number = 1 + Math.floor(Math.random() * 6236);
    try {
      const { data } = await http.get(`https://api.alquran.cloud/v1/ayah/${number}/en.asad`);
      const ayah = data?.data;
      if (!ayah) throw new Error("not found");
      return ctx.talklessreply(`🕌 *${ayah.surah?.englishName} ${ayah.surah?.number}:${ayah.numberInSurah}*\n\n${ayah.text}`);
    } catch {
      return ctx.talklessreply("❌ The Quran service is busy. Try again.");
    }
  });

  // ───────────────────────── tools ─────────────────────────

  add(["tourl", "uguu"], "TOOLS", "tourl", "Upload replied media and get a link", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage", "videoMessage", "stickerMessage", "documentMessage", "audioMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to media with this command.");
      const type = ctx.contextInfo?.quotedMessage ? Object.keys(ctx.contextInfo.quotedMessage).find((key) => key.endsWith("Message")) : "";
      const mimetype = ctx.contextInfo?.quotedMessage?.[type]?.mimetype || "application/octet-stream";
      const url = await uploadBuffer(buffer, mimetype, "upload");
      return ctx.talklessreply(`🔗 *Uploaded*\n${url}`);
    } catch (error) {
      console.error("tourl failed:", error?.message || error);
      return ctx.talklessreply("❌ Upload failed. Try a smaller file.");
    }
  });

  add("shorturl", "TOOLS", "shorturl <link>", "Shorten a link", async (ctx) => {
    const url = String(ctx.text || "").trim();
    if (!/^https?:\/\//i.test(url)) return ctx.talklessreply(`Usage: ${ctx.prefix}shorturl https://example.com/very/long/path`);
    try {
      const { data } = await http.get(`https://is.gd/create.php?format=simple&url=${encodeURIComponent(url)}`);
      const short = String(data || "").trim();
      if (!/^https?:\/\//.test(short)) throw new Error(short.slice(0, 60));
      return ctx.talklessreply(`🔗 ${short}`);
    } catch (error) {
      console.error("shorturl failed:", error?.message || error);
      return ctx.talklessreply("❌ That link couldn't be shortened.");
    }
  });

  add(["google", "gsearch"], "TOOLS", "google <query>", "Web search (DuckDuckGo Lite)", async (ctx) => {
    const query = String(ctx.text || "").trim();
    if (!query) return ctx.talklessreply(`Usage: ${ctx.prefix}google who invented WhatsApp`);
    try {
      const response = await axios.get("https://lite.duckduckgo.com/lite/", {
        params: { q: query },
        timeout: 20000,
        headers: {
          "User-Agent": "Mozilla/5.0"
        }
      });
      const html = String(response.data || "");
      const pattern = new RegExp("<a[^>]*href=\"([^\"]+)\"[^>]*class=['\"]result-link['\"][^>]*>([^<]+)</a>", "g");
      const results = [...html.matchAll(pattern)]
        .map((match) => {
          const raw = match[1];
          const encoded = raw.includes("uddg=") ? raw.split("uddg=")[1] : raw;
          const url = decodeURIComponent(encoded.split("&rut=")[0].split("&amp;rut=")[0]);
          const title = match[2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
          return { title, url };
        })
        .filter((entry) => /^https?:\/\//.test(entry.url))
        .slice(0, 6);
      if (!results.length) throw new Error("no results");
      return ctx.talklessreply(`🔎 *${query}*\n\n${results.map((entry, index) => `${index + 1}. ${entry.title}\n${entry.url}`).join("\n\n")}`);
    } catch (error) {
      console.error("google failed:", error?.message || error);
      return ctx.talklessreply("❌ The search service didn't answer. Try again.");
    }
  });

  add("getdevice", "TOOLS", "getdevice", "Show host device information", async (ctx) => {
    const mem = process.memoryUsage();
    return ctx.talklessreply(
      `🖥️ *HOST*\nPlatform: ${os.platform()} ${os.arch()}\nCPU: ${os.cpus()?.[0]?.model || "unknown"}\n` +
      `Cores: ${os.cpus()?.length || 0}\nRAM: ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB total\n` +
      `Node: ${process.version}\nHeap: ${(mem.heapUsed / 1024 ** 2).toFixed(0)} MB`
    );
  });

  add("npmstalk", "TOOLS", "npmstalk <package>", "npm package information", async (ctx) => {
    const name = String(ctx.text || "").trim();
    if (!name) return ctx.talklessreply(`Usage: ${ctx.prefix}npmstalk axios`);
    try {
      const { data } = await http.get(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
      const latest = data["dist-tags"]?.latest;
      return ctx.talklessreply(
        `📦 *${data.name}* ${latest}\n${data.description || ""}\n` +
        `License: ${data.license || "n/a"}\nHomepage: ${data.homepage || "n/a"}\n` +
        `Repository: ${typeof data.repository === "string" ? data.repository : data.repository?.url || "n/a"}`
      );
    } catch (error) {
      console.error("npmstalk failed:", error?.message || error);
      return ctx.talklessreply("❌ No npm package with that name.");
    }
  });

  add(["gitstalk", "githubstalk"], "TOOLS", "gitstalk <username>", "GitHub user information", async (ctx) => {
    const user = String(ctx.text || "").trim().replace(/^@/, "");
    if (!user) return ctx.talklessreply(`Usage: ${ctx.prefix}gitstalk torvalds`);
    try {
      const { data } = await http.get(`https://api.github.com/users/${encodeURIComponent(user)}`);
      return ctx.talklessreply(
        `🐙 *${data.login}*${data.name ? ` — ${data.name}` : ""}\n${data.bio || ""}\n` +
        `Repos: ${data.public_repos} • Followers: ${data.followers} • Following: ${data.following}\n` +
        `Location: ${data.location || "n/a"}\n${data.html_url}`
      );
    } catch (error) {
      console.error("gitstalk failed:", error?.message || error);
      return ctx.talklessreply("❌ GitHub user not found.");
    }
  });

  add(["repo", "gitrepo"], "TOOLS", "repo <owner/name>", "GitHub repository information", async (ctx) => {
    const repo = String(ctx.text || "").trim().replace(/^https?:\/\/github\.com\//, "");
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) return ctx.talklessreply(`Usage: ${ctx.prefix}repo whiskey sockets/baileys`);
    try {
      const { data } = await http.get(`https://api.github.com/repos/${repo}`);
      return ctx.talklessreply(
        `📁 *${data.full_name}*\n${data.description || ""}\n` +
        `⭐ ${data.stargazers_count} • 🍴 ${data.forks_count} • 🐞 ${data.open_issues_count}\n` +
        `Language: ${data.language || "n/a"} • License: ${data.license?.spdx_id || "n/a"}\n` +
        `${data.html_url}\nClone: ${data.clone_url}`
      );
    } catch (error) {
      console.error("repo failed:", error?.message || error);
      return ctx.talklessreply("❌ Repository not found.");
    }
  });

  add(["wachannel", "channelinfo"], "TOOLS", "wachannel <channel link>", "WhatsApp channel information", async (ctx) => {
    const code = String(ctx.text || "").match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)/)?.[1];
    if (!code) return ctx.talklessreply(`Usage: ${ctx.prefix}wachannel https://whatsapp.com/channel/xxxx`);
    try {
      const meta = await ctx.talkless.newsletterMetadata("invite", code);
      return ctx.talklessreply(
        `📣 *${meta?.name || "Channel"}*\nID: ${meta?.id || "unknown"}\n` +
        `Subscribers: ${meta?.subscribers ?? "n/a"}\nDescription: ${String(meta?.description || "").slice(0, 300) || "n/a"}`
      );
    } catch (error) {
      console.error("wachannel failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't read that channel.");
    }
  });
};
