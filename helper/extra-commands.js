/**
 * Extra TALKLESS XMD commands: logo styles, image editing, web utilities, fun.
 * Registered through the same `add()` table as everything else so they appear
 * in the menu and are dispatched by talkless.js.
 */
const axios = require("axios");
const sharp = require("sharp");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ffmpeg = require("fluent-ffmpeg");
const { makeLogo, STYLES } = require("./logo-maker");
const { styleList } = require("./image-maker");
const { card } = require("./smart-reply");

const http = axios.create({ timeout: 20000, headers: { "User-Agent": "TALKLESS-XMD/1.0" } });
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const digits = (jid) => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const isHttpUrl = (value) => { try { const u = new URL(value); return /^https?:$/.test(u.protocol) && u.hostname.includes("."); } catch { return false; } };

module.exports = function registerExtraCommands(add) {
  // ───────────────────────────── text logos (local) ─────────────────────────────
  for (const style of Object.keys(STYLES)) {
    add(`${style}logo`, "MEDIA", `${style}logo <name>`, `Create a ${style} text logo`, async (ctx) => {
      const name = String(ctx.text || "").trim();
      if (!name) return ctx.talklessreply(`🎨 Usage: ${ctx.prefix}${ctx.command} <name>\nExample: ${ctx.prefix}${ctx.command} Alex`);
      if (name.length > 48) return ctx.talklessreply("❌ Keep the name to 48 characters or fewer.");
      try {
        await ctx.talklessreply("⏳ Creating your logo…");
        const image = await makeLogo(name, style);
        return ctx.talkless.sendMessage(ctx.sender, { image, caption: card({ title: "Logo ready", rows: [["Name", name], ["Style", style]], note: "Created by TALKLESS XMD" }) }, { quoted: ctx.m });
      } catch (error) {
        console.error(`${ctx.command} failed:`, error?.message || error);
        return ctx.talklessreply("❌ Logo creation failed. Please try again.");
      }
    });
  }
  add("logostyles", "MEDIA", "logostyles", "List text-logo styles", async (ctx) =>
    ctx.talklessreply(card({
      title: "Text logo styles",
      rows: [...Object.keys(STYLES).map((s) => `➤ ${ctx.prefix}${s}logo <name>`), "", `Or: ${ctx.prefix}logo <name> | <style>`]
    })));
  add(["imagestyles", "imagemenu", "aistyles"], "AI", "imagestyles", "List every image style and AI model", async (ctx) => ctx.talklessreply(styleList(ctx.prefix)));

  // ──────────────────────── image editing (reply to an image) ────────────────────────
  const send = (ctx, image, caption) => ctx.talkless.sendMessage(ctx.sender, { image, caption }, { quoted: ctx.m });
  const needImage = (ctx) => ctx.talklessreply(`🖼️ Reply to an image (or send one with the caption ${ctx.prefix}${ctx.command}).`);
  const editor = (names, desc, usage, apply) => add(names, "MEDIA", usage, desc, async (ctx) => {
    let input;
    try { input = await ctx.getMediaBuffer(["imageMessage", "stickerMessage"]); } catch (error) { console.error(`${ctx.command} download failed:`, error?.message); return ctx.talklessreply("❌ I couldn't download that image."); }
    if (!input) return needImage(ctx);
    try {
      const out = await apply(sharp(input), ctx, input);
      return send(ctx, out.buffer, out.caption || `✅ ${desc}`);
    } catch (error) {
      console.error(`${ctx.command} failed:`, error?.message || error);
      return ctx.talklessreply("❌ I couldn't edit that image. Try a different one.");
    }
  });
  const jpeg = (img) => img.jpeg({ quality: 90 }).toBuffer();
  const num = (ctx, fallback, min, max) => { const n = Number(String(ctx.args[0] || "").replace(/[^\d.-]/g, "")); return Number.isFinite(n) && ctx.args[0] ? Math.min(max, Math.max(min, n)) : fallback; };

  editor("blur", "Blur an image", "blur [1-50]", async (img, ctx) => ({ buffer: await jpeg(img.blur(num(ctx, 10, 1, 50))) }));
  editor(["grayscale", "greyscale", "bw"], "Black & white", "grayscale", async (img) => ({ buffer: await jpeg(img.grayscale()) }));
  editor("sepia", "Vintage sepia tone", "sepia", async (img) => ({ buffer: await jpeg(img.recomb([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]])) }));
  editor("invert", "Invert colours", "invert", async (img) => ({ buffer: await jpeg(img.negate({ alpha: false })) }));
  editor("brighten", "Brighten an image", "brighten [1-3]", async (img, ctx) => ({ buffer: await jpeg(img.modulate({ brightness: num(ctx, 1.4, 0.3, 3) })) }));
  editor("sharpen", "Sharpen an image", "sharpen", async (img) => ({ buffer: await jpeg(img.sharpen({ sigma: 1.6 })) }));
  editor("rotate", "Rotate an image", "rotate [degrees]", async (img, ctx) => ({ buffer: await jpeg(img.rotate(num(ctx, 90, -360, 360), { background: "#000000" })) }));
  editor("flip", "Flip upside-down", "flip", async (img) => ({ buffer: await jpeg(img.flip()) }));
  editor("mirror", "Mirror left-right", "mirror", async (img) => ({ buffer: await jpeg(img.flop()) }));
  editor("pixelate", "Pixelate an image", "pixelate [size 4-64]", async (img, ctx, input) => {
    const meta = await sharp(input).metadata();
    const block = num(ctx, 16, 4, 64);
    const w = Math.max(1, Math.round((meta.width || 512) / block));
    const small = await sharp(input).resize(w).toBuffer();
    return { buffer: await sharp(small).resize(meta.width, meta.height, { kernel: "nearest" }).jpeg({ quality: 90 }).toBuffer() };
  });
  editor(["circle", "round"], "Round avatar (PNG)", "circle", async (img) => {
    const size = 800;
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`);
    const buffer = await img.resize(size, size, { fit: "cover" }).ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
    return { buffer };
  });

  // ───────────────────────── text sticker (local) ─────────────────────────
  add(["ttp", "textsticker"], "MEDIA", "ttp <text>", "Turn text into a sticker", async (ctx) => {
    const text = String(ctx.text || "").trim();
    if (!text) return ctx.talklessreply(`🩹 Usage: ${ctx.prefix}ttp <text>`);
    if (text.length > 80) return ctx.talklessreply("❌ Keep it to 80 characters or fewer.");
    const esc = (v) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
    const words = text.split(/\s+/); const lines = []; let line = "";
    for (const w of words) { if ((line + " " + w).trim().length > 14 && line) { lines.push(line); line = w; } else line = (line + " " + w).trim(); }
    if (line) lines.push(line);
    const size = Math.max(40, Math.min(130, Math.floor(480 / Math.max(...lines.map((l) => l.length), 4) * 1.7)));
    const startY = 256 - ((lines.length - 1) * size * 1.05) / 2;
    const colors = ["#ff2a6d", "#05d9e8", "#ffd700", "#7CFC00", "#ff9f1c", "#c77dff"];
    const color = pick(colors);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">${lines.map((l, i) =>
      `<text x="256" y="${startY + i * size * 1.05}" text-anchor="middle" dominant-baseline="middle" font-family="Arial Black, Impact, sans-serif" font-size="${size}px" font-weight="bold" fill="${color}" stroke="#000" stroke-width="${Math.round(size / 9)}" paint-order="stroke">${esc(l)}</text>`).join("")}</svg>`;
    try {
      const sticker = await sharp(Buffer.from(svg)).webp({ quality: 85 }).toBuffer();
      return ctx.talkless.sendMessage(ctx.sender, { sticker, mimetype: "image/webp" }, { quoted: ctx.m });
    } catch (error) {
      console.error("ttp failed:", error?.message);
      return ctx.talklessreply("❌ I couldn't make that sticker.");
    }
  });

  // ───────────────────────────── media conversion ─────────────────────────────
  add(["tomp3", "toaudio"], "MEDIA", "tomp3 (reply to a video)", "Extract the audio of a video as MP3", async (ctx) => {
    let video;
    try { video = await ctx.getMediaBuffer(["videoMessage", "documentMessage"]); } catch { return ctx.talklessreply("❌ I couldn't download that video."); }
    if (!video) return ctx.talklessreply(`🎵 Reply to a video with ${ctx.prefix}${ctx.command}.`);
    const stamp = `${process.pid}-${Date.now()}`;
    const input = path.join(os.tmpdir(), `txmd-${stamp}.mp4`);
    const output = path.join(os.tmpdir(), `txmd-${stamp}.mp3`);
    try {
      await ctx.talklessreply("⏳ Extracting audio…");
      fs.writeFileSync(input, video);
      await new Promise((resolve, reject) => ffmpeg(input).noVideo().audioCodec("libmp3lame").audioBitrate("128k").format("mp3").on("end", resolve).on("error", reject).save(output));
      return ctx.talkless.sendMessage(ctx.sender, { audio: fs.readFileSync(output), mimetype: "audio/mpeg" }, { quoted: ctx.m });
    } catch (error) {
      console.error("tomp3 failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't extract audio from that video.");
    } finally {
      for (const f of [input, output]) { try { fs.rmSync(f, { force: true }); } catch {} }
    }
  });

  add(["tts", "say"], "MEDIA", "tts [lang] <text>", "Turn text into a voice note", async (ctx) => {
    let args = [...ctx.args]; let lang = "en";
    if (args.length > 1 && /^[a-z]{2}(-[a-z]{2})?$/i.test(args[0])) lang = args.shift().toLowerCase();
    const text = args.join(" ").trim();
    if (!text) return ctx.talklessreply(`🔊 Usage: ${ctx.prefix}tts <text>\nOther language: ${ctx.prefix}tts sw Habari yako`);
    if (text.length > 200) return ctx.talklessreply("❌ Keep the text to 200 characters or fewer.");
    try {
      const { data } = await http.get("https://translate.google.com/translate_tts", { params: { ie: "UTF-8", q: text, tl: lang, client: "tw-ob" }, responseType: "arraybuffer" });
      return ctx.talkless.sendMessage(ctx.sender, { audio: Buffer.from(data), mimetype: "audio/mpeg", ptt: true }, { quoted: ctx.m });
    } catch (error) {
      console.error("tts failed:", error?.message);
      return ctx.talklessreply("❌ Text-to-speech is unavailable right now (check the language code).");
    }
  });

  // ───────────────────────────── web utilities ─────────────────────────────
  add(["qr", "qrcode"], "UTILITIES", "qr <text or link>", "Create a QR code", async (ctx) => {
    const text = String(ctx.text || "").trim();
    if (!text) return ctx.talklessreply(`🔳 Usage: ${ctx.prefix}qr <text or link>`);
    if (text.length > 500) return ctx.talklessreply("❌ Keep it to 500 characters or fewer.");
    try {
      const { data } = await http.get("https://api.qrserver.com/v1/create-qr-code/", { params: { size: "600x600", margin: 12, data: text }, responseType: "arraybuffer" });
      return send(ctx, Buffer.from(data), card({ title: "QR code", rows: [text.length > 60 ? `${text.slice(0, 60)}…` : text] }));
    } catch (error) { console.error("qr failed:", error?.message); return ctx.talklessreply("❌ I couldn't create that QR code."); }
  });

  add(["shorten", "tinyurl"], "UTILITIES", "shorten <link>", "Shorten a link", async (ctx) => {
    const url = String(ctx.text || "").trim();
    if (!isHttpUrl(url)) return ctx.talklessreply(`🔗 Usage: ${ctx.prefix}shorten https://example.com/long/link`);
    try {
      const { data } = await http.get("https://tinyurl.com/api-create.php", { params: { url } });
      if (!/^https?:\/\//.test(String(data))) throw new Error("bad response");
      return ctx.talklessreply(`🔗 *Short link*\n${String(data).trim()}`);
    } catch (error) { console.error("shorten failed:", error?.message); return ctx.talklessreply("❌ I couldn't shorten that link."); }
  });

  add(["ssweb", "screenshot"], "UTILITIES", "ssweb <link>", "Screenshot a website", async (ctx) => {
    let url = String(ctx.text || "").trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!isHttpUrl(url)) return ctx.talklessreply(`🖥️ Usage: ${ctx.prefix}ssweb example.com`);
    try {
      await ctx.talklessreply("⏳ Taking the screenshot…");
      const { data, headers } = await axios.get(`https://image.thum.io/get/width/1280/crop/800/${url}`, { responseType: "arraybuffer", timeout: 45000 });
      if (!String(headers["content-type"] || "").startsWith("image/")) throw new Error("not an image");
      return send(ctx, Buffer.from(data), `🖥️ ${url}`);
    } catch (error) { console.error("ssweb failed:", error?.message); return ctx.talklessreply("❌ I couldn't screenshot that site."); }
  });

  add(["currency", "convert", "fx"], "UTILITIES", "currency <amount> <FROM> <TO>", "Convert between currencies", async (ctx) => {
    const m = String(ctx.text || "").trim().match(/^([\d.,]+)\s*([a-z]{3})\s*(?:to|in|->)?\s*([a-z]{3})$/i);
    if (!m) return ctx.talklessreply(`💱 Usage: ${ctx.prefix}currency 100 USD KES`);
    const amount = Number(m[1].replace(/,/g, "")); const from = m[2].toUpperCase(); const to = m[3].toUpperCase();
    if (!Number.isFinite(amount)) return ctx.talklessreply("❌ That amount isn't a number.");
    try {
      const { data } = await http.get(`https://open.er-api.com/v6/latest/${from}`);
      const rate = data?.rates?.[to];
      if (data?.result !== "success" || !rate) throw new Error("unknown currency");
      return ctx.talklessreply(card({ title: "Currency", rows: [[`${amount.toLocaleString("en-US")} ${from}`, `${(amount * rate).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${to}`], ["Rate", `1 ${from} = ${rate} ${to}`]] }));
    } catch (error) { console.error("currency failed:", error?.message); return ctx.talklessreply("❌ Unknown currency code or the rate service is unavailable."); }
  });

  const COINS = { btc: "bitcoin", eth: "ethereum", sol: "solana", bnb: "binancecoin", doge: "dogecoin", xrp: "ripple", ada: "cardano", usdt: "tether", ltc: "litecoin", trx: "tron", ton: "the-open-network", matic: "matic-network", dot: "polkadot" };
  add(["crypto", "coinprice"], "UTILITIES", "crypto <btc|eth|…>", "Live cryptocurrency price", async (ctx) => {
    const raw = String(ctx.args[0] || "bitcoin").toLowerCase();
    const id = COINS[raw] || raw.replace(/[^a-z0-9-]/g, "");
    try {
      const { data } = await http.get("https://api.coingecko.com/api/v3/simple/price", { params: { ids: id, vs_currencies: "usd", include_24hr_change: "true" } });
      const row = data?.[id];
      if (!row) throw new Error("unknown coin");
      const change = row.usd_24h_change;
      return ctx.talklessreply(card({ title: id.toUpperCase(), rows: [["Price", `$${row.usd.toLocaleString("en-US")}`], ...(typeof change === "number" ? [["24h", `${change >= 0 ? "📈 +" : "📉 "}${change.toFixed(2)}%`]] : [])] }));
    } catch (error) { console.error("crypto failed:", error?.message); return ctx.talklessreply("❌ Unknown coin, or the price service is busy."); }
  });

  add(["wiki", "wikipedia"], "UTILITIES", "wiki <topic>", "Wikipedia summary", async (ctx) => {
    const topic = String(ctx.text || "").trim();
    if (!topic) return ctx.talklessreply(`📚 Usage: ${ctx.prefix}wiki <topic>`);
    try {
      const search = await http.get("https://en.wikipedia.org/w/api.php", { params: { action: "opensearch", search: topic, limit: 1, format: "json" } });
      const title = search.data?.[1]?.[0];
      if (!title) return ctx.talklessreply(`📚 Nothing found for *${topic}*.`);
      const { data } = await http.get(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
      const extract = String(data?.extract || "").trim();
      if (!extract) return ctx.talklessreply(`📚 No summary available for *${title}*.`);
      return ctx.talklessreply(`📚 *${data.title || title}*\n\n${extract.slice(0, 900)}${extract.length > 900 ? "…" : ""}\n\n🔗 ${data.content_urls?.desktop?.page || ""}`);
    } catch (error) { console.error("wiki failed:", error?.message); return ctx.talklessreply("❌ Wikipedia is unavailable right now."); }
  });

  add(["ip", "iplookup"], "UTILITIES", "ip <address>", "Look up an IP address", async (ctx) => {
    const ip = String(ctx.args[0] || "").trim();
    if (!/^[0-9a-f:.]{3,45}$/i.test(ip)) return ctx.talklessreply(`🌐 Usage: ${ctx.prefix}ip 8.8.8.8`);
    try {
      const { data } = await http.get(`https://ipwho.is/${encodeURIComponent(ip)}`);
      if (!data?.success) throw new Error("lookup failed");
      return ctx.talklessreply(card({ title: "IP lookup", rows: [["IP", data.ip], ["Country", `${data.country || "?"} ${data.flag?.emoji || ""}`], ["Region", data.region || "?"], ["City", data.city || "?"], ["ISP", data.connection?.isp || "?"], ["Timezone", data.timezone?.id || "?"]] }));
    } catch (error) { console.error("ip failed:", error?.message); return ctx.talklessreply("❌ I couldn't look up that address."); }
  });

  // ───────────────────────────── fun & games ─────────────────────────────
  const TRUTHS = ["What's the most embarrassing thing you've done in public?", "What's a secret talent nobody knows you have?", "Who was your first crush?", "What's the last lie you told?", "What's your biggest fear?", "What's the worst gift you've ever received?", "What's one habit you wish you could drop?", "Which app do you spend too much time on?"];
  const DARES = ["Send a voice note singing your favourite song.", "Change your WhatsApp status to 'I love dancing' for an hour.", "Text the 5th contact in your list 'good morning' in a funny voice.", "Do 15 push-ups and send proof.", "Speak only in rhymes for the next 10 minutes.", "Send your most-used emoji 10 times.", "Tell the group your most unusual talent."];
  const LINES = ["Are you a magician? Because whenever I look at you, everyone else disappears.", "Do you have a map? I keep getting lost in your eyes.", "Is your name Wi-Fi? Because I'm feeling a strong connection.", "If you were a vegetable, you'd be a cute-cumber.", "Are you made of copper and tellurium? Because you're Cu-Te."];
  const FACTS = ["Honey never spoils — edible honey was found in ancient Egyptian tombs.", "Octopuses have three hearts and blue blood.", "A day on Venus is longer than its year.", "Bananas are berries, but strawberries aren't.", "Sharks existed before trees.", "The Eiffel Tower grows about 15 cm taller in summer.", "Wombat droppings are cube-shaped."];
  add("truth", "GAMES", "truth", "Get a truth question", async (ctx) => ctx.talklessreply(`🫣 *TRUTH*\n${pick(TRUTHS)}`));
  add("dare", "GAMES", "dare", "Get a dare", async (ctx) => ctx.talklessreply(`😈 *DARE*\n${pick(DARES)}`));
  add(["pickupline", "pickup"], "GAMES", "pickupline", "Get a pickup line", async (ctx) => ctx.talklessreply(`💘 ${pick(LINES)}`));
  add("fact", "GAMES", "fact", "Random fun fact", async (ctx) => {
    try {
      const { data } = await http.get("https://uselessfacts.jsph.pl/api/v2/facts/random", { params: { language: "en" }, timeout: 8000 });
      if (data?.text) return ctx.talklessreply(`🧠 *FUN FACT*\n${data.text}`);
    } catch {}
    return ctx.talklessreply(`🧠 *FUN FACT*\n${pick(FACTS)}`);
  });
  add("ship", "GAMES", "ship @a @b", "Love compatibility", async (ctx) => {
    const targets = ctx.getGroupTargets(ctx.args || []);
    if (targets.length < 2) return ctx.talklessreply(`💞 Usage: ${ctx.prefix}ship @person1 @person2`);
    const [a, b] = targets.slice(0, 2).map(digits).sort();
    let seed = 7; for (const c of `${a}${b}`) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
    const pct = seed % 101;
    const bar = "█".repeat(Math.round(pct / 10)) + "░".repeat(10 - Math.round(pct / 10));
    return ctx.talkless.sendMessage(ctx.sender, { text: `💞 *Compatibility*\n@${a} × @${b}\n${bar} ${pct}%`, mentions: targets.slice(0, 2) }, { quoted: ctx.m });
  });
  add("rate", "GAMES", "rate <thing>", "Rate anything out of 10", async (ctx) => {
    const thing = String(ctx.text || "").trim();
    if (!thing) return ctx.talklessreply(`⭐ Usage: ${ctx.prefix}rate <anything>`);
    let h = 0; for (const c of thing.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return ctx.talklessreply(`⭐ *${thing.slice(0, 60)}* → ${(h % 11)}/10`);
  });

  const randomPicture = (name, emoji, fetchUrl, caption) => add(name, "GAMES", name, `Random ${name} picture`, async (ctx) => {
    try {
      const url = await fetchUrl();
      if (!url) throw new Error("no url");
      return ctx.talkless.sendMessage(ctx.sender, { image: { url }, caption: caption ? await caption() : `${emoji} ${name}` }, { quoted: ctx.m });
    } catch (error) { console.error(`${name} failed:`, error?.message); return ctx.talklessreply(`❌ No ${name} picture available right now.`); }
  });
  randomPicture("dog", "🐶", async () => (await http.get("https://dog.ceo/api/breeds/image/random")).data?.message);
  randomPicture("cat", "🐱", async () => (await http.get("https://api.thecatapi.com/v1/images/search")).data?.[0]?.url);
  let lastMeme = "";
  randomPicture("meme", "😂", async () => { const { data } = await http.get("https://meme-api.com/gimme"); lastMeme = data?.title || ""; return data?.url; }, async () => `😂 ${lastMeme}`.trim());
};
