/** Practical commands selected from the supplied menu; all use existing APIs/context. */
const axios = require("axios");
const { askChatbot } = require("./chatbot");
const { runtime } = require("./function");
const { makeLogo, STYLES } = require("./logo-maker");

module.exports = function registerAdditionalCommands(add) {
  add(["logo", "textpro", "namelogo"], "MEDIA", "logo <name> | <style>", "Create a TALKLESS XMD text logo", async (ctx) => {
    const [name = "", requestedStyle = "neon"] = String(ctx.text || "").split("|").map((part) => part.trim());
    const style = requestedStyle.toLowerCase();
    if (!name) return ctx.talklessreply(`Example: ${ctx.prefix}logo Alex | neon\nStyles: neon, fire, gold, pink, matrix`);
    if (!STYLES[style]) return ctx.talklessreply("Choose a style: neon, fire, gold, pink, or matrix.");
    if (name.length > 48) return ctx.talklessreply("Keep the name to 48 characters or fewer.");
    try {
      await ctx.talklessreply("⏳ Creating your logo…");
      const image = await makeLogo(name, style);
      return ctx.talkless.sendMessage(ctx.sender, {
        image,
        caption: `✅ *Logo ready*\n🖋️ ${name}\n🎨 ${style}\n\nCreated by TALKLESS XMD`
      }, { quoted: ctx.m });
    } catch (error) {
      console.error("logo command failed:", error.message);
      return ctx.talklessreply("❌ Logo creation failed. Please try again.");
    }
  });

  add("poll", "GENERAL", "poll <question> | <option 1> | <option 2>", "Create a WhatsApp poll", async (ctx) => {
    const parts = String(ctx.text || "").split("|").map((value) => value.trim()).filter(Boolean);
    if (parts.length < 3) return ctx.talklessreply(`Usage: ${ctx.prefix}poll Question | Option 1 | Option 2`);
    const [question, ...values] = parts;
    if (question.length > 256 || values.length > 12 || values.some((value) => value.length > 100)) {
      return ctx.talklessreply("Use a question under 257 characters and 2–12 options under 101 characters each.");
    }
    return ctx.talkless.sendMessage(ctx.sender, { poll: { name: question, values, selectableCount: 1 } }, { quoted: ctx.m });
  });

  add("botinfo", "GENERAL", "botinfo", "Show bot status", async (ctx) => {
    const settings = ctx.loadJSON(ctx.sessionFile("settings.json"), { publicMode: true, selfMode: false });
    const mode = settings.selfMode ? "SELF" : settings.publicMode === false ? "PRIVATE" : "PUBLIC";
    return ctx.talklessreply(
      `🤖 *${ctx.botName || "TALKLESS XMD"}*\nOnline 🟢 • ${mode}\n` +
      `Uptime: ${runtime(process.uptime()) || "0 seconds"}\nPrefix: ${ctx.prefix || "."}`
    );
  });

  add("getsettings", "OWNER", "getsettings", "Show this paired session's settings", async (ctx) => {
    if (!ctx.canControl) return ctx.talklessreply("❌ Owner or sudo access required.");
    const settings = ctx.loadJSON(ctx.sessionFile("settings.json"), { publicMode: true, selfMode: false });
    const mode = settings.selfMode ? "SELF" : settings.publicMode === false ? "PRIVATE" : "PUBLIC";
    return ctx.talklessreply(
      `⚙️ *SESSION SETTINGS*\nBot: ${ctx.botName || "TALKLESS XMD"}\n` +
      `Mode: ${mode}\nPrefix: ${ctx.prefix || "."}\nSession: this paired account only`
    );
  });

  const writingPrompts = {
    explain: "Explain this clearly and simply, with a short example if useful:",
    summarize: "Summarize the following accurately in a few concise bullet points:",
    rewrite: "Rewrite this clearly while preserving its meaning and tone:",
    essay: "Write a well-structured, concise essay about:",
    poem: "Write a short original poem about:",
    caption: "Write three short social-media captions for:",
    tweet: "Rewrite this as one concise post suitable for X:",
    email: "Draft a concise, professional email based on these details:"
  };
  for (const [name, instruction] of Object.entries(writingPrompts)) {
    add(name, "AI", `${name} <text>`, `AI ${name}`, async (ctx) => {
      const input = String(ctx.text || "").trim();
      if (!input) return ctx.talklessreply(`Usage: ${ctx.prefix}${name} <text>`);
      if (input.length > 3000) return ctx.talklessreply("Please keep the input under 3,001 characters.");
      try {
        const answer = await askChatbot(`${instruction}\n\n${input}`, { botName: ctx.botName, timeoutMs: 15000 });
        return ctx.talklessreply(answer || "❌ I couldn't create a response. Try again shortly.");
      } catch (error) {
        console.error(`${name} command failed:`, error.message);
        return ctx.talklessreply("❌ AI is temporarily unavailable. Please try again shortly.");
      }
    });
  }

  add("define", "UTILITIES", "define <word>", "Look up a word definition", async (ctx) => {
    const word = String(ctx.text || "").trim().split(/\s+/)[0];
    if (!word || !/^[a-z-]{1,50}$/i.test(word)) return ctx.talklessreply(`Usage: ${ctx.prefix}define <word>`);
    try {
      const { data } = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, { timeout: 8000 });
      const meaning = data?.[0]?.meanings?.[0];
      const definition = meaning?.definitions?.[0]?.definition;
      if (!definition) throw new Error("No definition found");
      return ctx.talklessreply(`📖 *${word}* — ${meaning.partOfSpeech || "word"}\n${definition}`);
    } catch {
      return ctx.talklessreply("❌ No definition found for that word.");
    }
  });

  add("weather", "UTILITIES", "weather <city>", "Get current weather for a city", async (ctx) => {
    const city = String(ctx.text || "").trim();
    if (!city) return ctx.talklessreply(`Usage: ${ctx.prefix}weather <city>`);
    if (city.length > 80) return ctx.talklessreply("Please enter a shorter city name.");
    try {
      const { data } = await axios.get(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, {
        timeout: 9000, headers: { "User-Agent": "TALKLESS-XMD/1.0" }
      });
      const current = data?.current_condition?.[0];
      const area = data?.nearest_area?.[0]?.areaName?.[0]?.value || city;
      if (!current) throw new Error("No weather data");
      return ctx.talklessreply(
        `🌤️ *${area}*\n${current.weatherDesc?.[0]?.value || "Current weather"}\n` +
        `🌡️ ${current.temp_C}°C • Feels like ${current.FeelsLikeC}°C\n` +
        `💧 Humidity ${current.humidity}% • Wind ${current.windspeedKmph} km/h`
      );
    } catch {
      return ctx.talklessreply("❌ Weather lookup failed. Check the city name and try again.");
    }
  });

  // Group commands (groupinfo, members, admins, tagadmins, warn …) moved to helper/group-admin.js

  const getChannelMetadata = (root) => {
    const seen = new Set();
    const visit = (value, depth = 0) => {
      if (!value || typeof value !== "object" || depth > 8 || seen.has(value)) return null;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) { const result = visit(item, depth + 1); if (result) return result; }
        return null;
      }
      const jid = value.jid || value.newsletterJid || value.newsletter_id || value.id;
      const serverId = value.serverMessageId || value.server_id;
      if (typeof jid === "string" && jid.endsWith("@newsletter")) {
        return { jid, serverId: serverId == null ? null : String(serverId) };
      }
      for (const key of ["newsletter", "forwardedNewsletterMessageInfo", "contextInfo", "message", "quotedMessage", "extendedTextMessage"]) {
        const result = visit(value[key], depth + 1); if (result) return result;
      }
      return null;
    };
    return visit(root);
  };

  add("jid", "GENERAL", "jid", "Show this chat and sender JIDs", async (ctx) => {
    const chat = String(ctx.m?.key?.remoteJid || ctx.sender || "Unknown");
    const participant = ctx.isGroup ? String(ctx.m?.key?.participant || ctx.msgSender || "Unknown") : String(ctx.msgSender || ctx.sender || "Unknown");
    return ctx.talklessreply(`🆔 *JID*\nChat: ${chat}\nYou: ${participant}`);
  });

  add("chatid", "GENERAL", "chatid", "Show the current conversation ID", async (ctx) => {
    const chat = String(ctx.m?.key?.remoteJid || ctx.sender || "Unknown");
    return ctx.talklessreply(`💬 *CHAT ID*\n${chat}`);
  });

  add("msgid", "GENERAL", "msgid", "Show this and replied-to message IDs", async (ctx) => {
    const currentId = ctx.m?.key?.id || "Unavailable";
    const repliedId = ctx.contextInfo?.stanzaId || ctx.m?.quoted?.id || null;
    return ctx.talklessreply(`✉️ *MESSAGE ID*\nCurrent: ${currentId}${repliedId ? `\nReplied to: ${repliedId}` : ""}`);
  });

  add("channelid", "GENERAL", "channelid", "Show a channel ID from this chat or a forwarded channel post", async (ctx) => {
    const input = String(ctx.text || "").trim();
    if (input) {
      try {
        const url = new URL(input);
        if (!/^(?:www\.)?whatsapp\.com$/i.test(url.hostname)) throw new Error("Use a whatsapp.com/channel link.");
        const invite = url.pathname.match(/^\/channel\/([^/]+)\/?$/i)?.[1];
        if (!invite) throw new Error("Use a WhatsApp Channel link.");
        const metadata = await ctx.talkless.newsletterMetadata("invite", invite);
        const jid = metadata?.id || metadata?.jid;
        if (!jid || !String(jid).endsWith("@newsletter")) throw new Error("WhatsApp did not return a Channel ID.");
        return ctx.talklessreply(`📡 *CHANNEL ID*\n${metadata?.name ? `Name: ${metadata.name}\n` : ""}JID: ${jid}`);
      } catch (error) {
        return ctx.talklessreply(`❌ ${error.message || "Could not resolve that Channel link."}`);
      }
    }
    const chat = String(ctx.m?.key?.remoteJid || ctx.sender || "");
    const current = chat.endsWith("@newsletter") ? { jid: chat, serverId: ctx.m?.key?.server_id || null } : null;
    const found = current || getChannelMetadata({ message: ctx.m?.message, contextInfo: ctx.contextInfo, quoted: ctx.m?.quoted });
    if (!found) return ctx.talklessreply("📡 Send .channelid <Channel link>, or reply to a forwarded Channel post.");
    return ctx.talklessreply(`📡 *CHANNEL ID*\nJID: ${found.jid}${found.serverId ? `\nPost ID: ${found.serverId}` : ""}`);
  });
};
