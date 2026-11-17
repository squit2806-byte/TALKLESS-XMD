/** Owner tools for TALKLESS XMD. Every command here is restricted to this session's owner. */
const os = require("os");
const { runtime, formatBytes } = require("./function");
const { card } = require("./smart-reply");

const digits = (jid) => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
const toUserJid = (value) => `${digits(value)}@s.whatsapp.net`;

module.exports = function registerOwnerCommands(add) {
  const ownerGate = (ctx) => {
    if (ctx.isOwner) return false;
    ctx.talklessreply("⛔ Only this session's owner can use this command.");
    return true;
  };

  /** Target = reply / mention / number; in a private chat with no target, the chat itself. */
  const pickUser = (ctx) => {
    const target = ctx.getGroupTargets(ctx.args || [])[0];
    if (target) return toUserJid(target);
    if (!ctx.isGroup && /@s\.whatsapp\.net$/.test(String(ctx.sender))) return ctx.sender;
    return null;
  };
  const isSelfOrOwner = (ctx, jid) => {
    const id = digits(jid);
    return id === digits(ctx.botPhoneNum) || id === digits(ctx.talkless?.user?.id);
  };

  const blockHandler = (action) => async (ctx) => {
    if (ownerGate(ctx)) return;
    const jid = pickUser(ctx);
    if (!jid) return ctx.talklessreply(`ℹ️ Usage: ${ctx.prefix}${ctx.command} @user, a number, or reply to a message.`);
    if (isSelfOrOwner(ctx, jid)) return ctx.talklessreply("🚫 I won't do that to my own account.");
    try {
      await ctx.talkless.updateBlockStatus(jid, action);
      return ctx.talklessreply(`${action === "block" ? "🚫" : "✅"} +${digits(jid)} ${action === "block" ? "blocked" : "unblocked"}.`);
    } catch (error) {
      console.error(`${ctx.command} failed:`, error?.message || error);
      return ctx.talklessreply(`❌ Couldn't ${action} that number.`);
    }
  };
  add("block", "OWNER", "block @user|number", "Block a WhatsApp user", blockHandler("block"));
  add("unblock", "OWNER", "unblock @user|number", "Unblock a WhatsApp user", blockHandler("unblock"));

  add("blocklist", "OWNER", "blocklist", "Show blocked numbers", async (ctx) => {
    if (ownerGate(ctx)) return;
    try {
      const list = (await ctx.talkless.fetchBlocklist()) || [];
      if (!list.length) return ctx.talklessreply("✅ Your block list is empty.");
      const shown = list.slice(0, 40).map((jid, i) => `${i + 1}. +${digits(jid)}`);
      return ctx.talklessreply(`🚫 *Blocked (${list.length})*\n${shown.join("\n")}${list.length > 40 ? "\n…and more" : ""}`);
    } catch (error) {
      console.error("blocklist failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't read the block list.");
    }
  });

  add("join", "OWNER", "join <group invite link>", "Join a group from an invite link", async (ctx) => {
    if (ownerGate(ctx)) return;
    const code = String(ctx.text || "").match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,})/)?.[1];
    if (!code) return ctx.talklessreply(`ℹ️ Usage: ${ctx.prefix}join https://chat.whatsapp.com/<code>`);
    try {
      await ctx.talkless.groupAcceptInvite(code);
      return ctx.talklessreply("✅ Joined the group.");
    } catch (error) {
      console.error("join failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't join. The link may be expired, revoked or the group is full.");
    }
  });

  add("leave", "OWNER", "leave", "Make the bot leave this group", async (ctx) => {
    if (ownerGate(ctx)) return;
    if (!ctx.isGroup) return ctx.talklessreply("❌ Use this command inside the group I should leave.");
    await ctx.talklessreply("👋 Leaving this group. Goodbye!");
    try { await ctx.talkless.groupLeave(ctx.sender); }
    catch (error) { console.error("leave failed:", error?.message || error); }
  });

  add("setbio", "OWNER", "setbio <text>", "Change the WhatsApp About/bio", async (ctx) => {
    if (ownerGate(ctx)) return;
    const bio = String(ctx.text || "").trim();
    if (!bio || bio.length > 139) return ctx.talklessreply(`ℹ️ Usage: ${ctx.prefix}setbio <text up to 139 characters>`);
    try {
      await ctx.talkless.updateProfileStatus(bio);
      return ctx.talklessreply("✅ Bio updated.");
    } catch (error) {
      console.error("setbio failed:", error?.message || error);
      return ctx.talklessreply("❌ I couldn't update the bio.");
    }
  });

  add("autosavestatus", "OWNER", "autosavestatus on|off", "Automatically send every new status to your own chat", async (ctx) => {
    if (ownerGate(ctx)) return;
    const arg = String(ctx.args[0] || "").toLowerCase();
    const current = ctx.getToggle("autosavestatus").enabled === true;
    if (!["on", "off"].includes(arg)) return ctx.talklessreply(`ℹ️ *autosavestatus* is *${current ? "ON" : "OFF"}*.\nUsage: ${ctx.prefix}autosavestatus on|off\nSaved statuses arrive in your own chat.`);
    ctx.setToggle("autosavestatus", arg === "on");
    return ctx.talklessreply(`${arg === "on" ? "✅" : "🚫"} *autosavestatus* is now *${arg.toUpperCase()}*.`);
  });

  add(["stats", "botstats", "system"], "OWNER", "stats", "Show uptime, memory and system info", async (ctx) => {
    if (ownerGate(ctx)) return;
    const mem = process.memoryUsage();
    const started = Date.now();
    return ctx.talklessreply(card({
      title: "Bot stats",
      rows: [
        ["Uptime", runtime(process.uptime()) || "0 seconds"],
        ["Memory", `${formatBytes(mem.rss)} used`],
        ["System RAM", `${formatBytes(os.totalmem() - os.freemem())} / ${formatBytes(os.totalmem())}`],
        ["CPU load", os.loadavg()[0].toFixed(2)],
        ["Node", process.version],
        ["Platform", `${os.platform()} ${os.arch()}`],
        ["Latency", `${Date.now() - started} ms`]
      ]
    }));
  });

  add("restart", "OWNER", "restart", "Restart the bot process", async (ctx) => {
    if (ownerGate(ctx)) return;
    await ctx.talklessreply("🔄 Restarting… I'll be back in a moment.\n(Needs a process manager such as a panel auto-restart, pm2 or Docker.)");
    setTimeout(() => process.exit(0), 1500);
  });

  add(["ownerhelp", "ownermenu"], "OWNER", "ownerhelp", "List owner commands", async (ctx) => {
    if (ownerGate(ctx)) return;
    const p = ctx.prefix || ".";
    return ctx.talklessreply(card({
      title: "Owner tools",
      rows: [
        `➤ ${p}mode public|private — who can use the bot`,
        `➤ ${p}setprefix / ${p}prefixfree — command prefix`,
        `➤ ${p}setbotname <name> — rename the bot`,
        `➤ ${p}addowner / ${p}addsudo — manage access`,
        `➤ ${p}block / ${p}unblock / ${p}blocklist`,
        `➤ ${p}join <link> / ${p}leave — group control`,
        `➤ ${p}setbio <text> — change About`,
        `➤ ${p}stats — uptime, RAM, system`,
        `➤ ${p}restart — restart the bot`,
        `➤ ${p}getsettings — view current settings`
      ]
    }));
  });
};
