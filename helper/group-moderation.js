/**
 * TALKLESS XMD — shared group moderation core.
 *
 * One source of truth for:
 *   • member/admin identity matching (phone JID, @lid, device suffix)
 *   • sensing whether the bot itself is an admin, and with which role
 *   • the warning counter used by `warn` and by the anti-* protections
 *     (delete + warn N times, remove on the last warning)
 *   • group-wide mention (@everyone / group mention / mass mention) detection
 *
 * Used by case.js (message enforcement), helper/group-admin.js (commands)
 * and talkless.js (group settings commands).
 */

const DEFAULT_WARN_LIMIT = 3;
const MIN_WARN_LIMIT = 1;
const MAX_WARN_LIMIT = 10;

// `@everyone`, `@all`, `@here`, `@group` — with optional zero-width padding.
const MENTION_ALL_PATTERN = /@[\u200b-\u200d\ufeff]*(?:everyone|everybody|all|here|group)\b/i;
const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/g;

// ----------------------------- identity helpers -----------------------------

/** "1234:7@s.whatsapp.net" → "1234" */
const digits = (value) => String(value || "").split("@")[0].split(":")[0].replace(/\D/g, "");

/** "1234:7@s.whatsapp.net" → "1234:7" (keeps the device suffix) */
const bareId = (value) => String(value || "").split("@")[0];

const isAdminEntry = (participant) =>
  participant?.admin === true || participant?.admin === "admin" || participant?.admin === "superadmin";

const roleOf = (participant) => {
  if (!participant) return "unknown";
  if (participant.admin === "superadmin") return "superadmin";
  return isAdminEntry(participant) ? "admin" : "member";
};

/** Every numeric identity a participant may be listed under. */
const identitiesOf = (participant) =>
  [participant?.id, participant?.jid, participant?.phoneNumber, participant?.lid]
    .filter(Boolean)
    .map(digits)
    .filter(Boolean);

/** The JID to use when addressing/removing a participant. */
const memberJid = (participant) =>
  participant?.id || participant?.jid || participant?.phoneNumber || participant?.lid || null;

const findParticipant = (participants, jid) => {
  const list = Array.isArray(participants) ? participants : [];
  if (!jid || !list.length) return null;
  const exact = list.find((p) => String(p?.id || "") === String(jid) || String(p?.jid || "") === String(jid));
  if (exact) return exact;
  const want = digits(jid);
  if (!want) return null;
  return list.find((p) => identitiesOf(p).includes(want)) || null;
};

/**
 * Stable key for warning counters. Resolves a phone JID / @lid / device JID
 * to the participant's canonical id so `.warn @user` and an antilink strike
 * always land on the same counter.
 */
const canonicalJid = (participants, jid) => memberJid(findParticipant(participants, jid)) || jid;

/**
 * Normalised set of identities. Accepts raw JIDs/numbers, arrays, or
 * Baileys-style user objects ({ id, lid, jid, phoneNumber }).
 */
const identitySet = (...values) => {
  const out = new Set();
  const push = (value) => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) return value.forEach(push);
    if (typeof value === "object") {
      return [value.id, value.jid, value.lid, value.phoneNumber].forEach(push);
    }
    const num = digits(value);
    if (num) out.add(num);
  };
  values.forEach(push);
  return out;
};

/** Locate the bot inside the participant list. */
const botMember = (participants, identities) => {
  const ids = identities instanceof Set ? identities : identitySet(identities);
  if (!ids.size) return null;
  return (participants || []).find((p) => identitiesOf(p).some((id) => ids.has(id))) || null;
};

/**
 * Sense the bot's own admin state.
 * known=false means the group list didn't contain the bot (stale metadata or
 * identity mismatch) — callers should refresh instead of denying silently.
 */
const botState = (participants, identities) => {
  const member = botMember(participants, identities);
  if (!member) return { known: false, isAdmin: false, role: "unknown", jid: null };
  return { known: true, isAdmin: isAdminEntry(member), role: roleOf(member), jid: memberJid(member) };
};

const adminJids = (participants) =>
  (participants || [])
    .filter(isAdminEntry)
    .flatMap((p) => [p.id, p.jid, p.phoneNumber, p.lid])
    .filter(Boolean)
    .map(digits)
    .filter(Boolean);

// ------------------------------- warn limits --------------------------------

const parseWarnLimit = (value, fallback = DEFAULT_WARN_LIMIT) => {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(String(value).replace(/[^\d-]/g, ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_WARN_LIMIT, Math.max(MIN_WARN_LIMIT, parsed));
};

/** Warn limit for a group, admin-configurable via `.warnlimit 1-10`. */
const warnLimitOf = (groupSettings = {}) =>
  parseWarnLimit(groupSettings.warnlimit ?? groupSettings.warnLimit, DEFAULT_WARN_LIMIT);

/**
 * Increment a member's warnings.
 * store = { getWarns, addWarn, resetWarn } bound to the current session.
 */
const warnCount = (store, chatId, jid) => {
  try {
    return Number(store.getWarns(chatId, jid) || 0);
  } catch {
    return 0;
  }
};

const bumpWarn = (store, chatId, jid, limit = DEFAULT_WARN_LIMIT) => {
  const max = parseWarnLimit(limit);
  let count = 0;
  try {
    count = Number(store.addWarn(chatId, jid) || 0);
  } catch {
    count = 0;
  }
  count = Math.min(count, max);
  return { count, limit: max, remaining: Math.max(0, max - count), reached: count >= max };
};

const clearWarn = (store, chatId, jid) => {
  try {
    store.resetWarn(chatId, jid);
  } catch {
    /* counter cleanup is best-effort */
  }
};

// ------------------------------ enforcement --------------------------------

/**
 * Build the shared anti-* action runner.
 *
 * Modes: off | delete | warn | kick.
 * `warn` deletes the message, adds a strike and removes the member on the
 * LAST warning (per-group limit). The runner senses the bot's own admin role
 * and refreshes the participant list once before declining to act.
 *
 * All I/O is injected so the logic is unit-testable:
 *   send(payload)            → send a message in the chat
 *   messageKey               → key of the offending message (for delete)
 *   senderJid                → who sent the offending message (default target)
 *   participants()           → current participant list
 *   warnStore                → { getWarns, addWarn, resetWarn }
 *   warnLimit                → strikes before removal
 *   removeMember(jid)        → groupParticipantsUpdate remove
 *   isBotAdminNow()          → current sensed role
 *   botRoleKnown()           → false when the bot was not found in the list
 *   refreshBotRole()         → async re-read of the group list, returns bool
 *   notifyOnce(key)          → true when a throttled notice may be sent
 *   logger                   → optional { error }
 */
const createEnforcer = ({
  send,
  messageKey,
  chatId,
  senderJid = null,
  participants = () => [],
  warnStore,
  warnLimit = DEFAULT_WARN_LIMIT,
  removeMember,
  isBotAdminNow = () => false,
  botRoleKnown = () => true,
  refreshBotRole = async () => isBotAdminNow(),
  notifyOnce = () => true,
  logger = console
} = {}) => {
  const deliver = async (payload) => {
    try {
      await send(payload);
    } catch (error) {
      logger?.error?.("moderation message failed:", error?.message || error);
    }
  };

  // Resolve the offender once: explicit target → configured sender → none.
  const resolveMember = (target) => {
    const raw = target || (typeof senderJid === "function" ? senderJid() : senderJid);
    if (!raw) return { member: null, who: "the sender" };
    const member = canonicalJid(participants(), raw) || raw;
    return { member, who: `@${bareId(member)}` };
  };

  return async (mode, label, { target } = {}) => {
    if (!mode || mode === "off" || mode === false) return false;
    const setting = String(mode).toLowerCase();
    const action = ["delete", "warn", "kick"].includes(setting) ? setting : "warn";

    if (!isBotAdminNow() && !(await refreshBotRole())) {
      const known = botRoleKnown() !== false;
      if (notifyOnce("no-admin")) {
        await deliver({
          text: known
            ? `⚠️ *${label}* protection is ON, but I'm not a group admin — I can't delete messages or remove members.\n` +
              `👉 Promote TALKLESS XMD to admin and this rule works automatically.`
            : `⚠️ *${label}* protection is ON, but I couldn't verify my admin role in this group.\n` +
              `👉 Make sure TALKLESS XMD is still a member and an admin, then try again.`
        });
      }
      return true;
    }

    let deleted = false;
    try {
      await send({ delete: messageKey });
      deleted = true;
    } catch (error) {
      logger?.error?.(`Could not delete ${label} message:`, error?.message || error);
    }

    const { member, who } = resolveMember(target);
    const mentions = member ? [member] : [];

    if (action === "delete") {
      await deliver({
        text: deleted
          ? `🚫 ${who} — ${label} isn't allowed here. Message deleted.`
          : `⚠️ ${label} isn't allowed here, but I couldn't delete that message. Check my admin rights.`,
        mentions
      });
      return true;
    }

    // Without a resolved member there is nobody to warn or remove; the
    // offending message is already gone, so report instead of guessing.
    if (!member) {
      logger?.error?.(`Anti-${label}: offender JID could not be resolved`);
      await deliver({
        text: `⚠️ ${label} isn't allowed here${deleted ? " — message deleted" : ""}, but I couldn't identify the sender to warn them.`
      });
      return true;
    }

    if (action === "kick") {
      try {
        await removeMember(member);
        clearWarn(warnStore, chatId, member);
        await deliver({ text: `👢 ${who} was removed for ${label}.`, mentions });
      } catch (error) {
        logger?.error?.(`Anti-${label} kick failed:`, error?.message || error);
        await deliver({
          text: `⚠️ ${who} — ${label} isn't allowed here, but I couldn't remove them. Check my admin rights.`,
          mentions
        });
      }
      return true;
    }

    const state = bumpWarn(warnStore, chatId, member, warnLimit);
    if (!state.reached) {
      await deliver({
        text:
          `⚠️ *Warning ${state.count}/${state.limit}*\n${who} — ${label} isn't allowed here.\n` +
          `${state.remaining} more warning${state.remaining === 1 ? "" : "s"} and you'll be removed.`,
        mentions
      });
      return true;
    }

    try {
      await removeMember(member);
      clearWarn(warnStore, chatId, member);
      await deliver({
        text: `⛔ ${who} reached ${state.limit}/${state.limit} warnings and was removed for ${label}.`,
        mentions
      });
    } catch (error) {
      logger?.error?.(`Anti-${label} final-warning removal failed:`, error?.message || error);
      await deliver({
        text:
          `⚠️ ${who} reached ${state.limit}/${state.limit} warnings for ${label}, but I couldn't remove them.\n` +
          `Make sure TALKLESS XMD is an admin with "remove members" rights.`,
        mentions
      });
    }
    return true;
  };
};

// --------------------------- group mention sensing --------------------------

/**
 * Detect a group-wide mention:
 *   • literal @everyone / @all / @here / @group
 *   • WhatsApp group mentions (contextInfo.groupMentions / group status mention)
 *   • mass mention covering most of the member list
 */
const groupMentionSignals = ({ text = "", contextInfo = {}, content = {}, participants = [] } = {}) => {
  const body = String(text || "").replace(ZERO_WIDTH, "");
  const groupMentions = [
    ...(Array.isArray(contextInfo?.groupMentions) ? contextInfo.groupMentions : []),
    ...(content?.groupStatusMentionMessage ? [content.groupStatusMentionMessage] : []),
    ...(content?.groupMentionedMessage ? [content.groupMentionedMessage] : []),
    ...(contextInfo?.groupStatusMentionMessage ? [contextInfo.groupStatusMentionMessage] : [])
  ];
  const mentioned = new Set(
    (Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : []).map(digits).filter(Boolean)
  );
  const total = (participants || []).length;
  const threshold = Math.max(5, Math.ceil(total * 0.5));

  if (groupMentions.length) {
    return { detected: true, reason: "group-mention", mentions: mentioned.size, threshold };
  }
  if (MENTION_ALL_PATTERN.test(body)) {
    return { detected: true, reason: "everyone", mentions: mentioned.size, threshold };
  }
  if (total > 0 && mentioned.size >= threshold) {
    return { detected: true, reason: "mass-mention", mentions: mentioned.size, threshold };
  }
  return { detected: false, reason: "", mentions: mentioned.size, threshold };
};

/** Human label used in warnings. */
const mentionReasonLabel = (reason) =>
  ({
    everyone: "mentioning the whole group",
    "group-mention": "mentioning the whole group",
    "mass-mention": "mass-mentioning members"
  }[reason] || "mentioning the whole group");

module.exports = {
  DEFAULT_WARN_LIMIT,
  MIN_WARN_LIMIT,
  MAX_WARN_LIMIT,
  MENTION_ALL_PATTERN,
  digits,
  bareId,
  isAdminEntry,
  roleOf,
  identitiesOf,
  memberJid,
  findParticipant,
  canonicalJid,
  identitySet,
  botMember,
  botState,
  adminJids,
  parseWarnLimit,
  warnLimitOf,
  warnCount,
  bumpWarn,
  clearWarn,
  groupMentionSignals,
  mentionReasonLabel,
  createEnforcer
};
