/**
 * TALKLESS XMD — command pack (core).
 *
 * Adds the owner / admin / general / notes commands that were missing from this
 * build but are listed in the public command menus: anticall, anticallmsg,
 * alwaysonline, autoread, stealth, broadcast, creategc, mygroups, welcome /
 * goodbye, group stats, vcf, approve / reject, notes, anti-* extras and more.
 *
 * Every handler here performs real work through Baileys or the session files —
 * there are no "coming soon" stubs.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const axios = require("axios");
const sharp = require("sharp");
const { runtime, formatBytes } = require("./function");
const { card } = require("./smart-reply");
const moderation = require("./group-moderation");

const digits = (value) => String(value || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const toJid = (value) => `${digits(value)}@s.whatsapp.net`;
const asBool = (value) => ["on", "true", "yes", "enable", "enabled", "1"].includes(String(value || "").toLowerCase());
const asOff = (value) => ["off", "false", "no", "disable", "disabled", "0"].includes(String(value || "").toLowerCase());
const xmlEscape = (value) =>
  String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

module.exports = function registerCorePack(add) {
  const ownerGate = (ctx) => {
    if (ctx.isOwner || ctx.isSudo) return false;
    ctx.talklessreply("⛔ Only this session's owner can use this command.");
    return true;
  };
  const adminGate = (ctx, { needBot = false } = {}) => {
    if (!ctx.isGroup) { ctx.talklessreply("❌ Use this command in a group chat."); return true; }
    if (ctx.groupMetadataError) { ctx.talklessreply("⚠️ I couldn't read the group list. Try again in a moment."); return true; }
    if (!ctx.isAdmin && !ctx.isOwner) { ctx.talklessreply("🛡️ Admins only."); return true; }
    if (needBot && !ctx.isBotAdmin) {
      ctx.talklessreply("❌ I'm not a group admin — promote TALKLESS XMD first.");
      return true;
    }
    return false;
  };

  /** on/off file switch: {"enabled": bool} in the session folder. */
  const toggleCommand = (file, label, { defaultValue = false, note = "" } = {}) => async (ctx) => {
    if (ownerGate(ctx)) return;
    const arg = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.loadJSON(ctx.sessionFile(`${file}.json`), { enabled: defaultValue }).enabled === true;
    if (!asBool(arg) && !asOff(arg)) {
      return ctx.talklessreply(`ℹ️ *${label}* is currently *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}${ctx.command} on|off${note ? `\n${note}` : ""}`);
    }
    const enabled = asBool(arg);
    ctx.saveJSON(ctx.sessionFile(`${file}.json`), { enabled, configured: true });
    return ctx.talklessreply(`${enabled ? "✅" : "🚫"} *${label}* is now *${enabled ? "ON" : "OFF"}*.`);
  };

  // ───────────────────────────── owner: call guard ─────────────────────────────

  add("anticall", "OWNER", "anticall on|off", "Reject incoming WhatsApp calls (default ON)", async (ctx) => {
    if (ownerGate(ctx)) return;
    const file = ctx.sessionFile("anticall.json");
    const current = ctx.loadJSON(file, { enabled: true });
    const enabled = current.enabled !== false;
    const arg = String(ctx.args[0] || "").toLowerCase();
    if (!asBool(arg) && !asOff(arg)) {
      return ctx.talklessreply(
        `📵 *Anti-call* is *${enabled ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}anticall on|off\n` +
        `Reply for rejected callers: ${ctx.prefix}anticallmsg <text>`
      );
    }
    ctx.saveJSON(file, { ...current, enabled: asBool(arg), configured: true });
    return ctx.talklessreply(`${asBool(arg) ? "✅" : "🚫"} *Anti-call* is now *${asBool(arg) ? "ON" : "OFF"}*.`);
  });

  add("anticallmsg", "OWNER", "anticallmsg <text|off>", "Message sent to a rejected caller", async (ctx) => {
    if (ownerGate(ctx)) return;
    const file = ctx.sessionFile("anticall.json");
    const current = ctx.loadJSON(file, { enabled: true, message: "" });
    const raw = String(ctx.text || "").trim();
    if (!raw) {
      return ctx.talklessreply(
        `📵 *Call reply:* ${current.message ? current.message : "(none)"}\n` +
        `Usage: ${ctx.prefix}anticallmsg I can't take calls right now.\n` +
        `Clear it with ${ctx.prefix}anticallmsg off`
      );
    }
    const message = asOff(raw) ? "" : raw.slice(0, 300);
    ctx.saveJSON(file, { ...current, message, enabled: current.enabled !== false });
    return ctx.talklessreply(message ? `✅ Rejected callers will receive:\n_${message}_` : "🚫 Call auto-reply cleared.");
  });

  add("alwaysonline", "OWNER", "alwaysonline on|off", "Keep the account online", async (ctx) => {
    if (ownerGate(ctx)) return;
    const file = ctx.sessionFile("alwaysonline.json");
    const arg = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.loadJSON(file, { enabled: false }).enabled === true;
    if (!asBool(arg) && !asOff(arg)) {
      return ctx.talklessreply(`ℹ️ *alwaysonline* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}alwaysonline on|off`);
    }
    const enabled = asBool(arg);
    ctx.saveJSON(file, { enabled, configured: true });
    if (!enabled) await ctx.talkless.sendPresenceUpdate("unavailable").catch(() => {});
    return ctx.talklessreply(`${enabled ? "✅" : "🚫"} *alwaysonline* is now *${enabled ? "ON" : "OFF"}*.`);
  });

  const autoRead = async (ctx) => {
    if (ownerGate(ctx)) return;
    const file = ctx.sessionFile("autoread.json");
    const arg = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.loadJSON(file, { enabled: false }).enabled === true;
    if (!asBool(arg) && !asOff(arg)) {
      return ctx.talklessreply(`ℹ️ *${ctx.command}* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}${ctx.command} on|off\nWhen ON, incoming messages are marked read automatically.`);
    }
    const enabled = asBool(arg);
    ctx.saveJSON(file, { enabled, configured: true });
    return ctx.talklessreply(`${enabled ? "✅" : "🚫"} *${ctx.command}* is now *${enabled ? "ON" : "OFF"}*.`);
  };
  add("autoread", "OWNER", "autoread on|off", "Mark incoming messages as read", autoRead);
  add("readreceipts", "OWNER", "readreceipts on|off", "Send blue ticks automatically", autoRead);

  add("stealth", "OWNER", "stealth on|off", "Hide online status and read receipts", async (ctx) => {
    if (ownerGate(ctx)) return;
    const arg = String(ctx.args[0] || "").toLowerCase();
    const file = ctx.sessionFile("stealth.json");
    const current = ctx.loadJSON(file, { enabled: false }).enabled === true;
    if (!asBool(arg) && !asOff(arg)) {
      return ctx.talklessreply(`ℹ️ *stealth* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}stealth on|off\nON = no always-online, no automatic read receipts.`);
    }
    const enabled = asBool(arg);
    ctx.saveJSON(file, { enabled, configured: true });
    ctx.saveJSON(ctx.sessionFile("alwaysonline.json"), { enabled: false, configured: true });
    ctx.saveJSON(ctx.sessionFile("autoread.json"), { enabled: false, configured: true });
    await ctx.talkless.sendPresenceUpdate("unavailable").catch(() => {});
    return ctx.talklessreply(`${enabled ? "🕵️" : "✅"} *stealth* is now *${enabled ? "ON" : "OFF"}*.`);
  });

  add("pinger", "OWNER", "pinger on|off", "Ping the owner chat to keep the session awake", async (ctx) => {
    if (ownerGate(ctx)) return;
    const file = ctx.sessionFile("pinger.json");
    const arg = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.loadJSON(file, { enabled: false }).enabled === true;
    if (!asBool(arg) && !asOff(arg)) return ctx.talklessreply(`ℹ️ *pinger* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}pinger on|off`);
    const enabled = asBool(arg);
    ctx.saveJSON(file, { enabled, configured: true });
    if (enabled) await ctx.talkless.sendMessage(toJid(ctx.botPhoneNum), { text: "🏓 Pinger armed — I'll keep this session warm." }).catch(() => {});
    return ctx.talklessreply(`${enabled ? "✅" : "🚫"} *pinger* is now *${enabled ? "ON" : "OFF"}*.`);
  });

  // ───────────────────────────── owner: identity / session ─────────────────────

  add("setownernumber", "OWNER", "setownernumber <number>", "Add a number as an owner of this session", async (ctx) => {
    if (!ctx.isOwner) return ctx.talklessreply("⛔ Only the current owner can change the owner number.");
    const number = digits(ctx.text);
    if (number.length < 7 || number.length > 15) return ctx.talklessreply(`Usage: ${ctx.prefix}setownernumber 2547XXXXXXXX`);
    if (typeof ctx.addOwner === "function") ctx.addOwner(number);
    else {
      const file = ctx.sessionFile("owners.json");
      const list = ctx.loadJSON(file, []).map(digits);
      if (!list.includes(number)) ctx.saveJSON(file, [...list, number]);
    }
    return ctx.talklessreply(`✅ +${number} is now recognised as an owner of this session.`);
  });

  add("setownername", "OWNER", "setownername <name>", "Set the owner display name", async (ctx) => {
    if (ownerGate(ctx)) return;
    const name = String(ctx.text || "").trim().slice(0, 60);
    if (!name) return ctx.talklessreply(`Usage: ${ctx.prefix}setownername John`);
    ctx.saveJSON(ctx.sessionFile("ownerprofile.json"), { name });
    return ctx.talklessreply(`✅ Owner name saved as *${name}*.`);
  });

  add("settimezone", "OWNER", "settimezone <area/city>", "Timezone used by time commands", async (ctx) => {
    if (ownerGate(ctx)) return;
    const zone = String(ctx.text || "").trim();
    if (!zone) {
      const saved = ctx.loadJSON(ctx.sessionFile("timezone.json"), { value: process.env.TZ || "UTC" });
      return ctx.talklessreply(`🕒 Current timezone: *${saved.value}*\nUsage: ${ctx.prefix}settimezone Africa/Nairobi`);
    }
    if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(zone)) return ctx.talklessreply("❌ Use a full IANA zone, e.g. Africa/Nairobi or Asia/Kolkata.");
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(new Date());
    } catch {
      return ctx.talklessreply("❌ That timezone isn't recognised.");
    }
    ctx.saveJSON(ctx.sessionFile("timezone.json"), { value: zone });
    return ctx.talklessreply(`✅ Timezone set to *${zone}*.`);
  });

  add("getjid", "GENERAL", "getjid", "Show the JIDs for this chat and sender", async (ctx) => {
    return ctx.talklessreply(
      `🆔 *JIDs*\nChat: ${ctx.sender}\nSender: ${ctx.msgSender}\n` +
      `Number: +${digits(ctx.msgSender)}\n${ctx.isGroup ? `Group: ${ctx.sender}` : "Private chat"}`
    );
  });

  add("getsession", "OWNER", "getsession", "Show this session's connection details", async (ctx) => {
    if (ownerGate(ctx)) return;
    const number = digits(ctx.botPhoneNum);
    const paired = ctx.loadJSON("./database/paired.json", []).find((entry) => entry.number === number) || {};
    return ctx.talklessreply(card({
      title: "Session",
      rows: [
        ["Number", `+${number}`],
        ["Status", paired.active === false ? "inactive" : "connected"],
        ["Created", paired.createdAt ? new Date(paired.createdAt).toLocaleString() : "unknown"],
        ["Uptime", runtime(process.uptime()) || "0 seconds"],
        ["Platform", `${os.platform()} ${os.arch()}`]
      ]
    }));
  });

  add("resetbot", "OWNER", "resetbot", "Reset this session's settings (keeps the login)", async (ctx) => {
    if (ownerGate(ctx)) return;
    const keep = new Set(["creds.json"]);
    const dir = ctx.sessionFile("").replace(/\/$/, "");
    let removed = 0;
    try {
      for (const file of fs.readdirSync(dir)) {
        if (keep.has(file)) continue;
        if (/^(app-state|pre-key|session-|sender-key|device-)/.test(file)) continue;
        if (!/\.json$/.test(file)) continue;
        fs.unlinkSync(path.join(dir, file));
        removed += 1;
      }
    } catch (error) {
      console.error("resetbot failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't reset the session settings.");
    }
    return ctx.talklessreply(`♻️ Reset ${removed} setting file(s). The WhatsApp login is kept.`);
  });

  add("shutdown", "OWNER", "shutdown", "Stop the bot process", async (ctx) => {
    if (ownerGate(ctx)) return;
    await ctx.talklessreply("🛑 Shutting down. Start me again from your panel.");
    setTimeout(() => process.exit(0), 1200);
  });

  // ───────────────────────────── owner: groups / channels ─────────────────────

  add("broadcast", "OWNER", "broadcast <message>", "Send a message to every group the bot is in", async (ctx) => {
    if (ownerGate(ctx)) return;
    const text = String(ctx.text || "").trim();
    if (!text) return ctx.talklessreply(`Usage: ${ctx.prefix}broadcast <message>`);
    let groups = {};
    try {
      groups = await ctx.talkless.groupFetchAllParticipating();
    } catch (error) {
      console.error("broadcast list failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't read the group list.");
    }
    const ids = Object.keys(groups || {});
    let sent = 0;
    for (const id of ids) {
      try {
        await ctx.talkless.sendMessage(id, { text: `📢 *BROADCAST*\n\n${text}` });
        sent += 1;
        await new Promise((resolve) => setTimeout(resolve, 350));
      } catch (error) {
        console.error("broadcast failed:", id, error?.message || error);
      }
    }
    return ctx.talklessreply(`📢 Broadcast sent to ${sent}/${ids.length} group(s).`);
  });

  add("mygroups", "OWNER", "mygroups", "List groups this session is in", async (ctx) => {
    if (ownerGate(ctx)) return;
    let groups = {};
    try { groups = await ctx.talkless.groupFetchAllParticipating(); }
    catch { return ctx.talklessreply("❌ I couldn't read the group list."); }
    const rows = Object.values(groups || {}).slice(0, 40).map((group, index) =>
      `${index + 1}. ${group.subject || "(no name)"} — ${group.participants?.length || 0} members`);
    return ctx.talklessreply(`👥 *Groups (${Object.keys(groups).length})*\n${rows.join("\n") || "none"}`);
  });

  add("creategc", "OWNER", "creategc <name> | <number>,<number>", "Create a group", async (ctx) => {
    if (ownerGate(ctx)) return;
    const [rawName, rawNumbers = ""] = String(ctx.text || "").split("|");
    const name = String(rawName || "").trim().slice(0, 60);
    if (!name) return ctx.talklessreply(`Usage: ${ctx.prefix}creategc My group | 2547...,2547...`);
    const numbers = rawNumbers.split(/[\s,]+/).map(digits).filter((n) => n.length >= 7).map(toJid);
    try {
      const group = await ctx.talkless.groupCreate(name, numbers.length ? numbers : [toJid(ctx.botPhoneNum)]);
      return ctx.talklessreply(`✅ Group created: *${group.subject}*\n${group.id}`);
    } catch (error) {
      console.error("creategc failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't create the group.");
    }
  });

  add("newsletter", "OWNER", "newsletter <channel link>", "Follow a WhatsApp channel", async (ctx) => {
    if (ownerGate(ctx)) return;
    const link = String(ctx.text || "").trim();
    const code = link.match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)/)?.[1];
    if (!code) return ctx.talklessreply(`Usage: ${ctx.prefix}newsletter https://whatsapp.com/channel/xxxx`);
    try {
      const meta = await ctx.talkless.newsletterMetadata("invite", code);
      const id = meta?.id;
      if (!id) throw new Error("no id");
      await ctx.talkless.newsletterFollow(id);
      const file = ctx.sessionFile("botSettings.json");
      const settings = ctx.loadJSON(file, {});
      settings.followedNewsletters = [...new Set([...(settings.followedNewsletters || []), id])];
      ctx.saveJSON(file, settings);
      return ctx.talklessreply(`✅ Following *${meta.name || id}*.\nChannel reactions are always on, so posts get reacted to automatically.`);
    } catch (error) {
      console.error("newsletter follow failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't follow that channel. Check the invite link.");
    }
  });

  add("channelstatus", "OWNER", "channelstatus <text>", "Post text to the configured channel", async (ctx) => {
    if (ownerGate(ctx)) return;
    const text = String(ctx.text || "").trim();
    if (!text) return ctx.talklessreply(`Usage: ${ctx.prefix}channelstatus <text>`);
    const settings = ctx.loadJSON(ctx.sessionFile("botSettings.json"), {});
    const target = (settings.followedNewsletters || []).find((id) => String(id).endsWith("@newsletter"));
    if (!target) return ctx.talklessreply("❌ No followed channel found. Follow one with .newsletter <link>.");
    try {
      await ctx.talkless.sendMessage(target, { text });
      return ctx.talklessreply("✅ Posted to the channel.");
    } catch (error) {
      console.error("channelstatus failed:", error?.message || error);
      return ctx.talklessreply("❌ The channel refused the post.");
    }
  });

  add("forward", "GENERAL", "forward <chat jid>", "Forward the replied message", async (ctx) => {
    const target = String(ctx.args[0] || "").trim();
    if (!target.includes("@")) return ctx.talklessreply(`Usage: reply to a message with ${ctx.prefix}forward <jid>`);
    try {
      await ctx.talkless.forwardMessage(target, ctx.m, ctx.m);
      return ctx.talklessreply("✅ Forwarded.");
    } catch (error) {
      console.error("forward failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't forward that message.");
    }
  });

  add("tostatus", "OWNER", "tostatus [caption]", "Post the replied media to your status", async (ctx) => {
    if (ownerGate(ctx)) return;
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage", "videoMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image or video with this command.");
      const type = ctx.contextInfo?.quotedMessage?.imageMessage ? "image" : "video";
      await ctx.talkless.sendMessage("status@broadcast", {
        [type]: buffer,
        caption: String(ctx.text || "").slice(0, 200),
        ...(type === "video" ? { mimetype: "video/mp4" } : {})
      });
      return ctx.talklessreply("✅ Posted to your status.");
    } catch (error) {
      console.error("tostatus failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't post that to your status.");
    }
  });

  add("setbotpp", "OWNER", "setbotpp", "Set the bot profile picture from a replied image", async (ctx) => {
    if (ownerGate(ctx)) return;
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
      await ctx.talkless.updateProfilePicture(toJid(ctx.botPhoneNum), buffer);
      return ctx.talklessreply("✅ Profile picture updated.");
    } catch (error) {
      console.error("setbotpp failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't change the profile picture.");
    }
  });

  add("delpp", "OWNER", "delpp", "Remove the bot profile picture", async (ctx) => {
    if (ownerGate(ctx)) return;
    try {
      await ctx.talkless.removeProfilePicture(toJid(ctx.botPhoneNum));
      return ctx.talklessreply("✅ Profile picture removed.");
    } catch (error) {
      console.error("delpp failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't remove the profile picture.");
    }
  });

  // ───────────────────────────── owner: enable / disable ─────────────────────

  add(["disable", "enable"], "OWNER", "disable|enable <command>", "Turn a command off or on for this session", async (ctx) => {
    if (ownerGate(ctx)) return;
    const name = String(ctx.args[0] || "").toLowerCase().replace(/^[./]/, "");
    if (!name) return ctx.talklessreply(`Usage: ${ctx.prefix}${ctx.command} <command>`);
    const file = ctx.sessionFile("disabled.json");
    const list = new Set(ctx.loadJSON(file, []));
    const disabling = ctx.command === "disable";
    if (disabling) list.add(name); else list.delete(name);
    ctx.saveJSON(file, [...list]);
    return ctx.talklessreply(`${disabling ? "🚫" : "✅"} *${name}* is now *${disabling ? "disabled" : "enabled"}*.`);
  });

  // ───────────────────────────── admin: welcome / goodbye ─────────────────────

  const greetingCommand = (kind) => async (ctx) => {
    if (adminGate(ctx)) return;
    const key = kind === "welcome" ? "welcome" : "goodbye";
    const textKey = `${key}text`;
    const arg = String(ctx.args[0] || "").toLowerCase();
    const raw = String(ctx.text || (ctx.args || []).join(" ") || "").trim();
    const settings = ctx.getGroupSettings(ctx.sender);
    if (!raw) {
      return ctx.talklessreply(
        `👋 *${key}* is *${settings[key] === true ? "ON" : "OFF"}*.\n` +
        `Usage: ${ctx.prefix}${ctx.command} on|off\n` +
        `Text: ${ctx.prefix}${ctx.command} Welcome @{number} to *{group}*!\n` +
        `Placeholders: {number} {name} {group} {count} {desc}`
      );
    }
    if (asBool(arg) || asOff(arg)) {
      ctx.setGroupSetting(ctx.sender, key, asBool(arg));
      return ctx.talklessreply(`${asBool(arg) ? "✅" : "🚫"} *${key}* is now *${asBool(arg) ? "ON" : "OFF"}*.`);
    }
    ctx.setGroupSetting(ctx.sender, textKey, raw.slice(0, 1000));
    ctx.setGroupSetting(ctx.sender, key, true);
    return ctx.talklessreply(`✅ *${key}* message saved and enabled:\n_${raw.slice(0, 300)}_`);
  };
  add(["welcome", "setwelcome"], "GROUP", "welcome on|off|<text>", "Greet new members", greetingCommand("welcome"));
  add(["goodbye", "setgoodbye"], "GROUP", "goodbye on|off|<text>", "Say goodbye to leaving members", greetingCommand("goodbye"));

  add("groupstats", "GROUP", "groupstats", "Member and admin counts", async (ctx) => {
    if (!ctx.isGroup) return ctx.talklessreply("❌ Use this in a group.");
    const list = ctx.participants || [];
    const admins = list.filter(moderation.isAdminEntry);
    let pending = 0;
    try {
      const requests = await ctx.talkless.groupRequestParticipantsList?.(ctx.sender);
      pending = Array.isArray(requests) ? requests.length : 0;
    } catch { pending = 0; }
    return ctx.talklessreply(card({
      title: "Group stats",
      rows: [
        ["Members", String(list.length)],
        ["Admins", String(admins.length)],
        ["Pending requests", String(pending)],
        ["Bot role", ctx.isBotAdmin ? "admin ✅" : "member ⚠️"],
        ["Warn limit", String(ctx.getWarnLimit ? ctx.getWarnLimit() : 3)]
      ]
    }));
  });

  add("vcf", "GROUP", "vcf", "Export group members as a contact file", async (ctx) => {
    if (adminGate(ctx)) return;
    const people = (ctx.participants || []).map((person) => moderation.memberJid(person)).filter(Boolean);
    if (!people.length) return ctx.talklessreply("❌ I couldn't read the member list.");
    const vcards = people.map((jid, index) => {
      const number = digits(jid);
      return ["BEGIN:VCARD", "VERSION:3.0", `FN:Member ${index + 1}`, `TEL;type=CELL;type=VOICE;waid=${number}:+${number}`, "END:VCARD"].join("\n");
    }).join("\n");
    return ctx.talkless.sendMessage(ctx.sender, {
      document: Buffer.from(vcards, "utf8"),
      mimetype: "text/vcard",
      fileName: `group-contacts-${Date.now()}.vcf`,
      caption: `📇 ${people.length} contacts exported.`
    }, { quoted: ctx.m });
  });

  add("demoteall", "GROUP", "demoteall", "Demote every admin except the bot", async (ctx) => {
    if (adminGate(ctx, { needBot: true })) return;
    const me = moderation.identitySet(ctx.botPhoneNum, ctx.talkless?.user?.id, ctx.talkless?.user?.lid);
    const targets = (ctx.participants || [])
      .filter((person) => moderation.isAdminEntry(person) && !moderation.identitiesOf(person).some((id) => me.has(id)))
      .map((person) => moderation.memberJid(person))
      .filter(Boolean);
    if (!targets.length) return ctx.talklessreply("ℹ️ No other admins to demote.");
    try {
      await ctx.groupParticipantsUpdate(ctx.sender, targets, "demote");
      return ctx.talklessreply(`✅ Demoted ${targets.length} admin(s).`);
    } catch (error) {
      console.error("demoteall failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't demote them. Check my admin rights.");
    }
  });

  add(["approve", "reject"], "GROUP", "approve|reject [all|number…]", "Handle pending join requests", async (ctx) => {
    if (adminGate(ctx, { needBot: true })) return;
    const action = ctx.command === "approve" ? "approve" : "reject";
    try {
      const pending = await ctx.talkless.groupRequestParticipantsList(ctx.sender);
      if (!Array.isArray(pending) || !pending.length) return ctx.talklessreply("ℹ️ No pending join requests.");
      const requested = String(ctx.text || "").toLowerCase();
      const numbers = requested.split(/[\s,]+/).map(digits).filter((n) => n.length >= 7);
      const targets = requested.includes("all") || !numbers.length
        ? pending.map((entry) => entry.jid || entry.id || entry)
        : pending.filter((entry) => numbers.includes(digits(entry.jid || entry.id || entry))).map((entry) => entry.jid || entry.id || entry);
      if (!targets.length) return ctx.talklessreply("❌ None of those numbers are waiting to join.");
      await ctx.talkless.groupRequestParticipantsUpdate(ctx.sender, targets, action);
      return ctx.talklessreply(`✅ ${action === "approve" ? "Approved" : "Rejected"} ${targets.length} request(s).`);
    } catch (error) {
      console.error(`${action} failed:`, error?.message || error);
      return ctx.talklessreply(`❌ I couldn't ${action} those requests.`);
    }
  });

  add("inviteinfo", "GROUP", "inviteinfo <link>", "Inspect a group invite link", async (ctx) => {
    const code = String(ctx.text || "").match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,})/)?.[1];
    if (!code) return ctx.talklessreply(`Usage: ${ctx.prefix}inviteinfo https://chat.whatsapp.com/xxxx`);
    try {
      const info = await ctx.talkless.groupGetInviteInfo(code);
      return ctx.talklessreply(
        `🔗 *${info.subject || "Group"}*\nMembers: ${info.size || info.participants?.length || "?"}\n` +
        `Owner: ${info.owner ? `+${digits(info.owner)}` : "unknown"}\n` +
        `Created: ${info.creation ? new Date(info.creation * 1000).toLocaleDateString() : "unknown"}`
      );
    } catch (error) {
      console.error("inviteinfo failed:", error?.message || error);
      return ctx.talklessreply("❌ That invite link is invalid or expired.");
    }
  });

  // ───────────────────────────── anti-* extras ─────────────────────────────

  /** Mode command that reuses the shared per-group setting keys enforced in case.js. */
  const modeCommand = (key, label, aliases = {}) => async (ctx) => {
    if (adminGate(ctx)) return;
    const raw = String(ctx.args[0] || "").toLowerCase();
    const settings = ctx.getGroupSettings(ctx.sender);
    const stored = aliases.read ? settings[aliases.read] : settings[key];
    const current = stored === true ? "warn" : stored || "off";
    const mode = asBool(raw) ? "warn" : asOff(raw) ? "off" : raw;
    if (!["off", "delete", "warn", "kick"].includes(mode)) {
      return ctx.talklessreply(`ℹ️ *${key}* is *${current}*.\nUsage: ${ctx.prefix}${key} off|delete|warn|kick`);
    }
    if (mode !== "off" && !ctx.isBotAdmin) return ctx.talklessreply(`❌ Promote TALKLESS XMD to admin before enabling *${key}*.`);
    ctx.setGroupSetting(ctx.sender, aliases.write || key, mode);
    return ctx.talklessreply(`${mode === "off" ? "🚫" : "✅"} *${key}* mode: *${mode}*`);
  };

  add("antiall", "GROUP", "antiall off|delete|warn|kick", "Punish @everyone / group mentions", modeCommand("antiall", "group mentions", { read: "antimentiongroup", write: "antimentiongroup" }));
  add("antiaudio", "GROUP", "antiaudio off|delete|warn|kick", "Remove audio messages", modeCommand("antiaudio"));
  add("antigif", "GROUP", "antigif off|delete|warn|kick", "Remove GIFs", modeCommand("antigif"));
  add("antivideo", "GROUP", "antivideo off|delete|warn|kick", "Remove videos", modeCommand("antivideo"));
  add("anticontact", "GROUP", "anticontact off|delete|warn|kick", "Remove shared contacts", modeCommand("anticontact"));
  add("antispam", "GROUP", "antispam off|delete|warn|kick", "Rate-limit fast senders", modeCommand("antispam"));
  add("antibadword", "GROUP", "antibadword off|delete|warn|kick", "Remove banned words", modeCommand("antibadword"));

  add(["antibody", "antikickall", "antiforeign"], "GROUP", "antibody|antikickall|antiforeign on|off", "Extra group guards", async (ctx) => {
    if (adminGate(ctx)) return;
    const key = ctx.command;
    const raw = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.getGroupSettings(ctx.sender)[key] === true;
    if (!asBool(raw) && !asOff(raw)) {
      return ctx.talklessreply(`ℹ️ *${key}* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}${key} on|off`);
    }
    if (asBool(raw) && key === "antiforeign" && !String(ctx.getGroupSettings(ctx.sender).groupcountry || "").trim()) {
      return ctx.talklessreply(`⚠️ Set the allowed country first: ${ctx.prefix}setcountry 254`);
    }
    ctx.setGroupSetting(ctx.sender, key, asBool(raw));
    const extra = key === "antiforeign" ? `\nAllowed prefix: +${ctx.getGroupSettings(ctx.sender).groupcountry}` : "";
    return ctx.talklessreply(`${asBool(raw) ? "✅" : "🚫"} *${key}* is now *${asBool(raw) ? "ON" : "OFF"}*.${extra}`);
  });

  add("setcountry", "GROUP", "setcountry <dial code>", "Country prefix allowed by antiforeign", async (ctx) => {
    if (adminGate(ctx)) return;
    const prefix = digits(ctx.text);
    if (prefix.length < 1 || prefix.length > 4) return ctx.talklessreply(`Usage: ${ctx.prefix}setcountry 254`);
    ctx.setGroupSetting(ctx.sender, "groupcountry", prefix);
    return ctx.talklessreply(`✅ Only +${prefix} numbers will be allowed to join this group.`);
  });

  add(["addbadword", "delbadword", "badwords"], "GROUP", "addbadword|delbadword <word> · badwords", "Manage banned words", async (ctx) => {
    if (adminGate(ctx)) return;
    const file = ctx.sessionFile("badwords.json");
    const all = ctx.loadJSON(file, {});
    const list = new Set(all[ctx.sender] || []);
    if (ctx.command === "badwords") {
      const words = [...list];
      return ctx.talklessreply(words.length ? `🚫 *Banned words (${words.length})*\n${words.join(", ")}` : "ℹ️ No banned words in this group.");
    }
    const word = String(ctx.text || "").trim().toLowerCase();
    if (!word) return ctx.talklessreply(`Usage: ${ctx.prefix}${ctx.command} <word>`);
    if (ctx.command === "addbadword") list.add(word); else list.delete(word);
    all[ctx.sender] = [...list];
    ctx.saveJSON(file, all);
    return ctx.talklessreply(`✅ ${ctx.command === "addbadword" ? "Added" : "Removed"} *${word}*. Total: ${list.size}`);
  });

  // ───────────────────────────── general ─────────────────────────────

  add("checkwa", "GENERAL", "checkwa <number>", "Check whether a number is on WhatsApp", async (ctx) => {
    const number = digits(ctx.text);
    if (number.length < 7) return ctx.talklessreply(`Usage: ${ctx.prefix}checkwa 2547XXXXXXXX`);
    try {
      const [result] = await ctx.talkless.onWhatsApp(toJid(number));
      return ctx.talklessreply(result?.exists
        ? `✅ +${number} is on WhatsApp.\nJID: ${result.jid}`
        : `❌ +${number} is not registered on WhatsApp.`);
    } catch (error) {
      console.error("checkwa failed:", error?.message || error);
      return ctx.talklessreply("❌ The lookup failed. Try again.");
    }
  });

  add("lid", "GENERAL", "lid", "Show your LID and phone-number JIDs", async (ctx) => {
    return ctx.talklessreply(
      `🆔 *Your identities*\nJID: ${ctx.msgSender}\nNumber: +${digits(ctx.msgSender)}\n` +
      `Bot LID: ${ctx.talkless.user?.lid || "not exposed"}`
    );
  });

  add("myactivity", "GENERAL", "myactivity", "Your command usage in this session", async (ctx) => {
    const stats = ctx.loadJSON(ctx.sessionFile("activity.json"), {});
    const mine = stats[digits(ctx.msgSender)] || {};
    const rows = Object.entries(mine).sort((a, b) => b[1] - a[1]).slice(0, 12)
      .map(([name, count]) => `• ${name} — ${count}`);
    return ctx.talklessreply(rows.length
      ? `📊 *Your activity*\n${rows.join("\n")}`
      : "📊 No commands recorded yet. Use the bot and check again.");
  });

  // ───────────────────────────── sticker / profile utilities ─────────────────

  const sendSticker = async (ctx, buffer) => ctx.talkless.sendMessage(ctx.sender, {
    sticker: buffer, mimetype: "image/webp"
  }, { quoted: ctx.m });

  add("attp", "GENERAL", "attp <text>", "Turn text into a sticker", async (ctx) => {
    const text = String(ctx.text || "").trim();
    if (!text) return ctx.talklessreply(`Usage: ${ctx.prefix}attp Hello world`);
    try {
      const lines = text.slice(0, 80).match(/.{1,14}(\s|$)/g) || [text.slice(0, 14)];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
        <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#00A2FF"/><stop offset="100%" stop-color="#7B2FF7"/>
        </linearGradient></defs>
        <rect width="512" height="512" fill="url(#g)"/>
        ${lines.map((line, index) => `<text x="50%" y="${190 + index * 62}" text-anchor="middle"
          font-family="DejaVu Sans, Arial, sans-serif" font-size="52" font-weight="700" fill="#ffffff">${xmlEscape(line.trim())}</text>`).join("")}
      </svg>`;
      const webp = await sharp(Buffer.from(svg)).webp({ quality: 90 }).toBuffer();
      return sendSticker(ctx, webp);
    } catch (error) {
      console.error("attp failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't build that sticker.");
    }
  });

  add("circlesticker", "GENERAL", "circlesticker", "Round sticker from a replied image", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage", "stickerMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
      const size = 512;
      const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`);
      const webp = await sharp(buffer)
        .resize(size, size, { fit: "cover" })
        .composite([{ input: mask, blend: "dest-in" }])
        .webp({ quality: 90 })
        .toBuffer();
      return sendSticker(ctx, webp);
    } catch (error) {
      console.error("circlesticker failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't make that sticker.");
    }
  });

  add("crop", "GENERAL", "crop", "Square sticker from a replied image", async (ctx) => {
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage", "stickerMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
      const webp = await sharp(buffer).resize(512, 512, { fit: "cover" }).webp({ quality: 90 }).toBuffer();
      return sendSticker(ctx, webp);
    } catch (error) {
      console.error("crop failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't crop that image.");
    }
  });

  add("setmenuimage", "OWNER", "setmenuimage", "Use a replied image as the menu picture", async (ctx) => {
    if (ownerGate(ctx)) return;
    try {
      const buffer = await ctx.getMediaBuffer(["imageMessage"]);
      if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
      fs.writeFileSync(ctx.sessionFile("menu.jpg"), buffer);
      return ctx.talklessreply("✅ Menu image saved for this session.");
    } catch (error) {
      console.error("setmenuimage failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't save that image.");
    }
  });

  // ───────────────────────────── notes ─────────────────────────────

  add("addnote", "NOTES", "addnote <title> | <text>", "Save a note", async (ctx) => {
    const raw = String(ctx.text || "");
    const [title, ...rest] = raw.split("|");
    const name = String(title || "").trim().toLowerCase();
    const body = rest.join("|").trim();
    if (!name || !body) return ctx.talklessreply(`Usage: ${ctx.prefix}addnote shopping | milk, eggs`);
    const file = ctx.sessionFile("notes.json");
    const notes = ctx.loadJSON(file, {});
    notes[name] = { text: body.slice(0, 2000), at: Date.now(), by: digits(ctx.msgSender) };
    ctx.saveJSON(file, notes);
    return ctx.talklessreply(`📝 Saved note *${name}*.`);
  });

  add("mynotes", "NOTES", "mynotes [title]", "Read your notes", async (ctx) => {
    const notes = ctx.loadJSON(ctx.sessionFile("notes.json"), {});
    const name = String(ctx.text || "").trim().toLowerCase();
    if (name) {
      return ctx.talklessreply(notes[name] ? `📝 *${name}*\n${notes[name].text}` : `❌ No note called *${name}*.`);
    }
    const rows = Object.entries(notes).slice(0, 40).map(([key, value]) => `• *${key}* — ${value.text.slice(0, 60)}`);
    return ctx.talklessreply(rows.length ? `📒 *NOTES (${Object.keys(notes).length})*\n${rows.join("\n")}` : "📒 No notes yet. Add one with .addnote");
  });

  add("delnote", "NOTES", "delnote <title>", "Delete a note", async (ctx) => {
    const name = String(ctx.text || "").trim().toLowerCase();
    if (!name) return ctx.talklessreply(`Usage: ${ctx.prefix}delnote shopping`);
    const file = ctx.sessionFile("notes.json");
    const notes = ctx.loadJSON(file, {});
    if (!notes[name]) return ctx.talklessreply(`❌ No note called *${name}*.`);
    delete notes[name];
    ctx.saveJSON(file, notes);
    return ctx.talklessreply(`🗑️ Deleted note *${name}*.`);
  });

  add("note-remind", "NOTES", "note-remind <minutes> <text>", "Remind this chat later", async (ctx) => {
    const minutes = Number.parseInt(ctx.args[0], 10);
    const text = String(ctx.text || "").replace(/^\S+\s*/, "").trim();
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440 || !text) {
      return ctx.talklessreply(`Usage: ${ctx.prefix}note-remind 10 Take the cake out`);
    }
    const chat = ctx.sender;
    const talkless = ctx.talkless;
    setTimeout(() => {
      talkless.sendMessage(chat, { text: `⏰ *Reminder*\n${text}` }).catch(() => {});
    }, minutes * 60 * 1000).unref?.();
    return ctx.talklessreply(`⏰ Reminder set for ${minutes} minute(s).`);
  });

  add("quotes", "FUN", "quotes", "Random quote", async (ctx) => {
    try {
      const { data } = await axios.get("https://api.quotable.io/random?maxLength=180", { timeout: 12000 });
      return ctx.talklessreply(`💬 “${data.content}”\n— ${data.author}`);
    } catch {
      const local = [
        "Discipline beats motivation.",
        "Small steps every day still move you forward.",
        "Do it now; later becomes never.",
        "Consistency is a superpower."
      ];
      return ctx.talklessreply(`💬 “${local[Math.floor(Math.random() * local.length)]}”`);
    }
  });
};
