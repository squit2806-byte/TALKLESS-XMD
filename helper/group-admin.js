/**
 * TALKLESS XMD — group commands with admin sensing.
 *
 * Every command here goes through `sense()`, which checks (from the live group
 * list that case.js refreshes for these commands) whether
 *   • the message is in a group,
 *   • the sender is a group admin (or this session's owner),
 *   • and, for commands that change the group, whether the bot itself is admin.
 * Non-admins are refused with a clear reply before anything runs.
 *
 * Warning counters are shared with the anti-* protections in case.js through
 * helper/group-moderation.js, so `.warn` and an antilink strike use the same
 * per-member counter and the same per-group limit (`.warnlimit`, default 3).
 *
 * Dispatched from the switch in case.js, like the sticker commands.
 */

const TAGALL_EMOJIS = ["🌝", "🌚", "🥺", "😫", "🤸", "🤾"];
const { styledContext } = require("./smart-reply");
const moderation = require("./group-moderation");

// ----------------------------- identity helpers -----------------------------

const digits = moderation.digits;
const tag = (jid) => `@${moderation.bareId(jid)}`;
const tags = (list) => list.map(tag).join(" ");
const isAdminMember = moderation.isAdminEntry;
const memberJid = moderation.memberJid;
const findMember = (ctx, jid) => moderation.findParticipant(ctx.participants, jid);
const botIds = (ctx) => moderation.identitySet(
  ctx.botPhoneNum, ctx.botJid, ctx.botLid,
  ctx.talkless?.user?.id, ctx.talkless?.user?.lid, ctx.talkless?.user?.jid, ctx.talkless?.user?.phoneNumber
);

/** Per-group warning limit (admin-configurable, default 3). */
const warnLimit = (ctx) => {
  if (typeof ctx.getWarnLimit === "function") {
    try {
      return moderation.parseWarnLimit(ctx.getWarnLimit());
    } catch {
      /* fall through to settings */
    }
  }
  let settings = {};
  try {
    settings = ctx.getGroupSettings?.(ctx.sender) || {};
  } catch {
    settings = {};
  }
  return moderation.warnLimitOf(settings);
};

// ------------------------------ admin sensing ------------------------------

/**
 * Returns true when the command must stop (a refusal was sent), false when it
 * may run. Options:
 *   needBot   — the bot must be a group admin (it changes the group)
 *   ownerOnly — only this session's owner/sudo (not just any group admin)
 *   adminOnly — default true; false lets any member run it (read-only commands)
 */
const sense = (ctx, { needBot = false, ownerOnly = false, adminOnly = true } = {}) => {
  if (!ctx.isGroup) { ctx.talklessreply("❌ Use this command in a group chat."); return true; }
  if (ctx.groupMetadataError) {
    ctx.talklessreply("⚠️ I couldn't read the current group admin list. Please try again in a moment.");
    return true;
  }
  if (ownerOnly) {
    if (!ctx.isOwner && !ctx.isSudo) { ctx.talklessreply("⛔ Only this session's owner can use this command."); return true; }
  } else if (adminOnly && !ctx.isAdmin && !ctx.isOwner) {
    ctx.talklessreply("🛡️ Admins only — I checked the group's current admin list and you're not on it.");
    return true;
  }
  if (needBot && !ctx.isBotAdmin) {
    ctx.talklessreply(
      ctx.botAdminKnown === false
        ? "⚠️ I couldn't confirm my own admin role in this group. Check that TALKLESS XMD is still a member and an admin, then retry."
        : "❌ I'm not an admin in this group. Promote TALKLESS XMD first, then retry."
    );
    return true;
  }
  return false;
};

// -------------------------------- handlers --------------------------------

const requestedTargets = (ctx) => [...new Set(ctx.getGroupTargets(ctx.args || []))];

/** The warning counter store bound to this session. */
const warnStore = (ctx) => ({ getWarns: ctx.getWarns, addWarn: ctx.addWarn, resetWarn: ctx.resetWarn });

/** add / kick / promote / demote share one flow. */
const manageMembers = (action, doneLabel, usageExample) => async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  const requested = requestedTargets(ctx);
  if (!requested.length) return ctx.talklessreply(`Usage: ${ctx.prefix}${ctx.command} ${usageExample}`);

  const me = botIds(ctx);
  const actionable = [];
  const skipped = [];
  for (const jid of requested) {
    const member = findMember(ctx, jid);
    const target = memberJid(member) || jid;
    if (me.has(digits(jid)) || (member && moderation.identitiesOf(member).some((id) => me.has(id)))) {
      skipped.push([target, "that's me"]); continue;
    }
    if (action === "add") {
      if (member) skipped.push([target, "already in the group"]); else actionable.push(jid);
    } else if (!member) {
      skipped.push([jid, "not in this group"]);
    } else if (action === "remove" && isAdminMember(member)) {
      skipped.push([target, "is an admin — demote first"]);
    } else if (action === "promote" && isAdminMember(member)) {
      skipped.push([target, "already an admin"]);
    } else if (action === "demote" && !isAdminMember(member)) {
      skipped.push([target, "not an admin"]);
    } else {
      actionable.push(target);
    }
  }

  const skipNote = skipped.length ? `\n⚠️ Skipped:\n${skipped.map(([j, why]) => `• ${tag(j)} — ${why}`).join("\n")}` : "";
  const mentions = [...actionable, ...skipped.map(([j]) => j)];
  if (!actionable.length) {
    return ctx.talkless.sendMessage(ctx.sender, { text: `ℹ️ Nothing to do.${skipNote}`, mentions }, { quoted: ctx.m });
  }
  try {
    await ctx.groupParticipantsUpdate(ctx.sender, actionable, action);
    return ctx.talkless.sendMessage(ctx.sender, { text: `✅ ${doneLabel}\n${tags(actionable)}${skipNote}`, mentions }, { quoted: ctx.m });
  } catch (error) {
    console.error(`${ctx.command} failed:`, error?.message || error);
    return ctx.talklessreply(`❌ Couldn't ${ctx.command} the selected member(s). Check my admin role and the target, then retry.`);
  }
};

const kickAll = async (ctx) => {
  if (sense(ctx, { ownerOnly: true, needBot: true })) return;
  const me = botIds(ctx);
  const admins = (ctx.participants || []).filter(isAdminMember);
  const targets = (ctx.participants || [])
    .filter((p) => !isAdminMember(p) && !moderation.identitiesOf(p).some((id) => me.has(id)))
    .map(memberJid).filter(Boolean);
  if (!targets.length) return ctx.talklessreply(`🚫 No removable members. Admins are protected (${admins.length}).`);
  let removed = 0, failed = 0;
  for (let i = 0; i < targets.length; i += 10) {
    const batch = targets.slice(i, i + 10);
    try { await ctx.groupParticipantsUpdate(ctx.sender, batch, "remove"); removed += batch.length; }
    catch (error) { console.error("kickall batch failed:", error?.message || error); failed += batch.length; }
  }
  return ctx.talklessreply(`👢 *Kick-all complete*\n✅ Removed: ${removed}${failed ? `\n⚠️ Failed: ${failed}` : ""}\n🛡️ Admins protected: ${admins.length}`);
};

const setAnnouncement = (enabled) => async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  try {
    await ctx.groupSettingUpdate(ctx.sender, enabled ? "announcement" : "not_announcement");
    return ctx.talklessreply(enabled ? "🔇 Group muted — only admins can send messages." : "🔊 Group unmuted — everyone can send messages.");
  } catch (error) {
    console.error("group mute failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't change the group message permission.");
  }
};

const setLocked = (locked) => async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  try {
    await ctx.groupSettingUpdate(ctx.sender, locked ? "locked" : "unlocked");
    return ctx.talklessreply(locked ? "🔒 Group info locked — only admins can edit name, photo and description." : "🔓 Group info unlocked — members can edit it.");
  } catch (error) {
    console.error("group lock failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't change who can edit the group info.");
  }
};

// WhatsApp drops (or rejects) messages with very large mention lists, so
// group-wide tags are sent in batches that every client can render.
const TAG_BATCH = 50;

const tagEveryone = (hidden) => async (ctx) => {
  if (sense(ctx)) return;
  const members = [...new Set((ctx.participants || []).map(memberJid).filter(Boolean))];
  if (!members.length) return ctx.talklessreply("❌ I couldn't read the group members. Try again.");
  const emoji = TAGALL_EMOJIS[Math.floor(Math.random() * TAGALL_EMOJIS.length)];
  const note = String(ctx.text || "").trim();
  if (hidden || members.length <= TAG_BATCH) {
    const text = hidden
      ? `${emoji} ${note}`
      : `${emoji} *Group members*\n${note ? `${note}\n` : ""}${members.map((j) => tag(j)).join(" ")}`;
    return ctx.talkless.sendMessage(ctx.sender, { text, mentions: members }, { quoted: ctx.m });
  }
  const chunks = [];
  for (let i = 0; i < members.length; i += TAG_BATCH) chunks.push(members.slice(i, i + TAG_BATCH));
  for (let i = 0; i < chunks.length; i += 1) {
    const batch = chunks[i];
    const header = `${emoji} *Group members — ${i + 1}/${chunks.length}*`;
    const text = `${header}${i === 0 && note ? `\n${note}` : ""}\n${batch.map((j) => tag(j)).join(" ")}`;
    await ctx.talkless.sendMessage(ctx.sender, { text, mentions: batch }, i === 0 ? { quoted: ctx.m } : {});
  }
  return true;
};

const tagAdmins = async (ctx) => {
  if (sense(ctx)) return;
  const admins = (ctx.participants || []).filter(isAdminMember).map(memberJid).filter(Boolean).slice(0, 30);
  if (!admins.length) return ctx.talklessreply("❌ I couldn't read this group's admin list.");
  const message = String(ctx.text || "Admins, please check this message.").slice(0, 500);
  return ctx.talkless.sendMessage(ctx.sender, { text: `📣 ${message}\n${tags(admins)}`, mentions: admins }, { quoted: ctx.m });
};

const inviteLink = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  try {
    const code = await ctx.groupInviteCode(ctx.sender);
    return ctx.talkless.sendMessage(ctx.sender, { text: `🔗 *Group invite link*\nhttps://chat.whatsapp.com/${code}` }, { quoted: ctx.m });
  } catch (error) {
    console.error("group link failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't get the invite link.");
  }
};

const revokeLink = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  try {
    await ctx.talkless.groupRevokeInvite(ctx.sender);
    return ctx.talklessreply(`✅ The old invite link is revoked. Use ${ctx.prefix}link for the new one.`);
  } catch (error) {
    console.error("group revoke failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't reset the invite link.");
  }
};

const repliedKey = (ctx) => {
  const stanzaId = ctx.contextInfo?.stanzaId;
  if (!stanzaId) return null;
  const quotedSender = ctx.contextInfo?.participant || "";
  const me = botIds(ctx);
  return {
    remoteJid: ctx.sender,
    id: stanzaId,
    fromMe: !!quotedSender && me.has(digits(quotedSender)),
    ...(quotedSender ? { participant: quotedSender } : {})
  };
};

const pinMessage = (unpin) => async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  const key = repliedKey(ctx);
  if (!key) return ctx.talklessreply(`📌 Reply to a message, then use ${ctx.prefix}${ctx.command}.`);
  try {
    await ctx.talkless.sendMessage(ctx.sender, { pin: key, type: unpin ? 2 : 1, ...(unpin ? {} : { time: 86400 }) });
    return ctx.talklessreply(unpin ? "📌 Message unpinned." : "📌 Message pinned for 24 hours.");
  } catch (error) {
    console.error(`${ctx.command} failed:`, error?.message || error);
    return ctx.talklessreply(`❌ I couldn't ${unpin ? "unpin" : "pin"} that message.`);
  }
};

const deleteReplied = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  const key = repliedKey(ctx);
  if (!key) return ctx.talklessreply(`🗑️ Reply to a message, then use ${ctx.prefix}${ctx.command}.`);
  try {
    await ctx.talkless.sendMessage(ctx.sender, { delete: key });
    await ctx.talkless.sendMessage(ctx.sender, { react: { text: "🗑️", key: ctx.m?.key } }).catch(() => {});
  } catch (error) {
    console.error("group delete failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't delete that message.");
  }
};

const setSubject = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  const subject = String(ctx.text || "").trim();
  if (!subject || subject.length > 100) return ctx.talklessreply(`Usage: ${ctx.prefix}${ctx.command} <name, up to 100 characters>`);
  try {
    await ctx.talkless.groupUpdateSubject(ctx.sender, subject);
    return ctx.talklessreply(`✅ Group name set to *${subject}*.`);
  } catch (error) {
    console.error("group subject failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't change the group name.");
  }
};

const setDescription = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  const description = String(ctx.text || "").trim();
  if (!description || description.length > 2048) return ctx.talklessreply(`Usage: ${ctx.prefix}${ctx.command} <description, up to 2048 characters>`);
  try {
    await ctx.talkless.groupUpdateDescription(ctx.sender, description);
    return ctx.talklessreply("✅ Group description updated.");
  } catch (error) {
    console.error("group description failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't change the group description.");
  }
};

// ---- read-only (any member) ----

const botRoleLabel = (ctx) => {
  if (ctx.botRole === "superadmin") return "superadmin ✅";
  if (ctx.botRole === "admin") return "admin ✅";
  if (ctx.botAdminKnown === false || ctx.botRole === "unknown") return "unknown ⚠️ (couldn't verify)";
  return "member ⚠️ (not an admin)";
};

const groupInfo = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  try {
    const metadata = await ctx.talkless.groupMetadata(ctx.sender);
    const list = metadata.participants || [];
    return ctx.talklessreply(
      `👥 *${metadata.subject || "Group"}*\nMembers: ${list.length}\nAdmins: ${list.filter(isAdminMember).length}\n` +
      `Bot role: ${botRoleLabel(ctx)}\nWarn limit: ${warnLimit(ctx)}/${moderation.MAX_WARN_LIMIT}\n` +
      `Messages: ${metadata.announce ? "admins only" : "everyone"}\nGroup info edits: ${metadata.restrict ? "admins only" : "everyone"}` +
      `${metadata.desc ? `\n\n📝 ${String(metadata.desc).slice(0, 500)}` : ""}`
    );
  } catch {
    return ctx.talklessreply("❌ I couldn't read this group's details.");
  }
};

const memberCount = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  const count = (ctx.participants || []).length;
  return ctx.talklessreply(`👥 Members: ${count}`);
};

const listAdmins = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  const admins = (ctx.participants || []).filter(isAdminMember).map(memberJid).filter(Boolean);
  if (!admins.length) return ctx.talklessreply("❌ I couldn't read this group's admin list.");
  const shown = admins.slice(0, 30);
  return ctx.talkless.sendMessage(ctx.sender, {
    text: `🛡️ *GROUP ADMINS (${admins.length})*\n${shown.map((j) => `• ${tag(j)}`).join("\n")}${admins.length > 30 ? "\n…and more" : ""}`,
    mentions: shown
  }, { quoted: ctx.m });
};

/** `.botadmin` / `.botstatus` — is the bot an admin here, and can it moderate? */
const botAdminReport = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  const canModerate = ctx.isBotAdmin === true;
  return ctx.talklessreply(
    `🤖 *${ctx.botName || "TALKLESS XMD"} — group access*\n` +
    `My role: ${botRoleLabel(ctx)}\n` +
    `Delete messages: ${canModerate ? "yes ✅" : "no ⚠️"}\n` +
    `Remove members: ${canModerate ? "yes ✅" : "no ⚠️"}\n` +
    `Warn limit: ${warnLimit(ctx)} warning(s)\n` +
    (canModerate ? `` : `\n👉 Promote me to admin so antilink and the other protections can enforce.`)
  );
};

// ---- warnings ----

const warnTarget = (ctx) => requestedTargets(ctx)[0] || null;

const warnMember = async (ctx) => {
  if (sense(ctx)) return;
  const raw = warnTarget(ctx);
  if (!raw) return ctx.talklessreply(`Usage: ${ctx.prefix}warn @member [reason]`);
  const member = findMember(ctx, raw);
  if (!member) return ctx.talklessreply("❌ That person isn't in this group.");
  const me = botIds(ctx);
  if (moderation.identitiesOf(member).some((id) => me.has(id))) {
    return ctx.talklessreply("🤖 I can't warn myself — I'm the one enforcing the rules.");
  }
  if (isAdminMember(member)) return ctx.talklessreply("🛡️ Admins can't be warned. Demote them first.");
  const target = memberJid(member);
  const reason = String(ctx.text || "").replace(/@\d+/g, "").trim().slice(0, 200);
  const limit = warnLimit(ctx);
  const state = moderation.bumpWarn(warnStore(ctx), ctx.sender, target, limit);

  if (state.reached) {
    if (!ctx.isBotAdmin) {
      return ctx.talkless.sendMessage(ctx.sender, {
        text: `⚠️ ${tag(target)} reached ${state.limit}/${state.limit} warnings, but I'm not an admin so I can't remove them.`,
        mentions: [target]
      }, { quoted: ctx.m });
    }
    try {
      await ctx.groupParticipantsUpdate(ctx.sender, [target], "remove");
      moderation.clearWarn(warnStore(ctx), ctx.sender, target);
      return ctx.talkless.sendMessage(ctx.sender, {
        text: `⛔ ${tag(target)} reached ${state.limit}/${state.limit} warnings and was removed.${reason ? `\nReason: ${reason}` : ""}`,
        mentions: [target]
      }, { quoted: ctx.m });
    } catch (error) {
      console.error("warn kick failed:", error?.message || error);
      return ctx.talkless.sendMessage(ctx.sender, {
        text: `⚠️ ${tag(target)} reached ${state.limit}/${state.limit} warnings, but I couldn't remove them. Check my admin permissions.`,
        mentions: [target]
      }, { quoted: ctx.m });
    }
  }

  return ctx.talkless.sendMessage(ctx.sender, {
    text: `⚠️ ${tag(target)} warned (${state.count}/${state.limit})${reason ? `\nReason: ${reason}` : ""}\n` +
          `${state.remaining} more and they'll be removed.`,
    mentions: [target]
  }, { quoted: ctx.m });
};

const showWarnings = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  const limit = warnLimit(ctx);
  const raw = warnTarget(ctx);
  if (!raw) {
    const active = typeof ctx.listWarns === "function" ? ctx.listWarns(ctx.sender) : [];
    const rows = active.map(([jid, count]) => `• ${tag(jid)} — ${count}/${limit}`);
    const shown = active.slice(0, 50).map(([jid]) => jid);
    return ctx.talkless.sendMessage(ctx.sender, {
      text: rows.length ? `⚠️ *ACTIVE WARNINGS*\n${rows.slice(0, 50).join("\n")}${rows.length > 50 ? "\n…and more" : ""}` : "✅ No active warnings in this group.",
      mentions: shown
    }, { quoted: ctx.m });
  }
  const target = memberJid(findMember(ctx, raw)) || raw;
  return ctx.talkless.sendMessage(ctx.sender, {
    text: `⚠️ Warnings for ${tag(target)}: ${moderation.warnCount(warnStore(ctx), ctx.sender, target)}/${limit}`,
    mentions: [target]
  }, { quoted: ctx.m });
};

const clearWarnings = async (ctx) => {
  if (sense(ctx)) return;
  const raw = warnTarget(ctx);
  if (!raw) return ctx.talklessreply(`Usage: ${ctx.prefix}resetwarn @member`);
  const target = memberJid(findMember(ctx, raw)) || raw;
  moderation.clearWarn(warnStore(ctx), ctx.sender, target);
  return ctx.talkless.sendMessage(ctx.sender, { text: `✅ Warnings cleared for ${tag(target)}.`, mentions: [target] }, { quoted: ctx.m });
};

/** `.warnlimit 1-10` — how many warnings before removal. */
const setWarnLimit = async (ctx) => {
  if (sense(ctx)) return;
  const current = warnLimit(ctx);
  const raw = String(ctx.args?.[0] || "").trim();
  if (!raw) {
    return ctx.talklessreply(
      `ℹ️ *Warn limit:* ${current}/${moderation.MAX_WARN_LIMIT}\n` +
      `Usage: ${ctx.prefix}warnlimit <${moderation.MIN_WARN_LIMIT}-${moderation.MAX_WARN_LIMIT}>\n` +
      `Members are removed on the last warning (in \`warn\` mode and with ${ctx.prefix}warn).`
    );
  }
  const value = Number.parseInt(raw.replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(value) || value < moderation.MIN_WARN_LIMIT || value > moderation.MAX_WARN_LIMIT) {
    return ctx.talklessreply(`❌ Use a number between ${moderation.MIN_WARN_LIMIT} and ${moderation.MAX_WARN_LIMIT}.`);
  }
  if (typeof ctx.setGroupSetting !== "function") return ctx.talklessreply("❌ This session can't save group settings.");
  ctx.setGroupSetting(ctx.sender, "warnlimit", value);
  return ctx.talklessreply(`✅ *Warn limit* set to *${value}* — members are removed on warning ${value}.`);
};

const groupDescription = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  try {
    const metadata = await ctx.talkless.groupMetadata(ctx.sender);
    return ctx.talklessreply(metadata?.desc ? `📝 *${metadata.subject || "Group"}*\n\n${metadata.desc}` : "ℹ️ This group has no description.");
  } catch {
    return ctx.talklessreply("❌ I couldn't read the group description.");
  }
};

const groupProfilePicture = async (ctx) => {
  if (sense(ctx, { adminOnly: false })) return;
  try {
    const url = await ctx.talkless.profilePictureUrl(ctx.sender, "image");
    if (!url) throw new Error("none");
    return ctx.talkless.sendMessage(ctx.sender, { image: { url }, caption: `🖼️ *${ctx.subject || "Group"} profile picture` }, { quoted: ctx.m });
  } catch {
    return ctx.talklessreply("❌ This group has no visible profile picture.");
  }
};

const setGroupProfilePicture = async (ctx) => {
  if (sense(ctx, { needBot: true })) return;
  try {
    const buffer = await ctx.getMediaBuffer(["imageMessage"]);
    if (!buffer) return ctx.talklessreply("❌ Reply to an image with this command.");
    await ctx.talkless.updateProfilePicture(ctx.sender, buffer);
    return ctx.talklessreply("✅ Group profile picture updated.");
  } catch (error) {
    console.error("setgroupprofile failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't update the group picture.");
  }
};

// -------------------------------- registry --------------------------------

const HANDLERS = {
  add: manageMembers("add", "Member added", "<number>"),
  kick: manageMembers("remove", "Member removed", "@member (or reply to a message)"),
  kickall: kickAll,
  promote: manageMembers("promote", "Promoted to admin", "@member (or reply to a message)"),
  demote: manageMembers("demote", "Admin removed", "@member (or reply to a message)"),
  mute: setAnnouncement(true),
  unmute: setAnnouncement(false),
  lock: setLocked(true),
  unlock: setLocked(false),
  tagall: tagEveryone(false),
  hidetag: tagEveryone(true),
  tagadmins: tagAdmins,
  link: inviteLink,
  revoke: revokeLink,
  pin: pinMessage(false),
  unpin: pinMessage(true),
  del: deleteReplied,
  delete: deleteReplied,
  setname: setSubject,
  setgroupname: setSubject,
  setdesc: setDescription,
  setgroupdesc: setDescription,
  groupinfo: groupInfo,
  setgname: setSubject,
  setgroupname: setSubject,
  setgdesc: setDescription,
  getgroupdesc: groupDescription,
  getgroupprofile: groupProfilePicture,
  setgroupprofile: setGroupProfilePicture,
  grouplink: inviteLink,
  revokelink: revokeLink,
  invite: inviteLink,
  staff: listAdmins,
  setmaxwarn: setWarnLimit,
  members: memberCount,
  admins: listAdmins,
  groupadmins: listAdmins,
  botadmin: botAdminReport,
  botstatus: botAdminReport,
  warn: warnMember,
  warnings: showWarnings,
  listwarn: showWarnings,
  warnlist: showWarnings,
  warnlimit: setWarnLimit,
  resetwarn: clearWarnings
};

module.exports = {
  /** every command name handled here (used by case.js for dispatch and prefix-free matching) */
  names: Object.keys(HANDLERS),
  has: (name) => Object.prototype.hasOwnProperty.call(HANDLERS, name),
  run: async (name, ctx) => {
    if (!Object.prototype.hasOwnProperty.call(HANDLERS, name)) return false;
    await HANDLERS[name]({ ...styledContext(ctx), command: name });
    return true;
  },
  sense
};
