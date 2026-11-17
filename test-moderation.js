/**
 * Regression tests for the shared moderation core:
 * antilink / anti-mention enforcement, warning limits and bot-admin sensing.
 * Run with: npm run test:moderation
 */
const assert = require("assert");
const moderation = require("./helper/group-moderation");

const makeStore = () => {
  const warns = {};
  return {
    warns,
    getWarns: (chat, jid) => warns[`${chat}|${jid}`] || 0,
    addWarn: (chat, jid) => (warns[`${chat}|${jid}`] = (warns[`${chat}|${jid}`] || 0) + 1),
    resetWarn: (chat, jid) => { warns[`${chat}|${jid}`] = 0; }
  };
};

const makeHarness = ({
  isBotAdmin = true, removeFails = false, limit = 3, participants = [], senderJid = "2000:3@s.whatsapp.net"
} = {}) => {
  const sent = [];
  const removed = [];
  const store = makeStore();
  let admin = isBotAdmin;
  let refreshCalls = 0;
  let roleKnown = true;
  const enforce = moderation.createEnforcer({
    chatId: "group@g.us",
    send: async (payload) => sent.push(payload),
    messageKey: { id: "MSG1" },
    senderJid,
    participants: () => participants,
    warnStore: store,
    warnLimit: limit,
    removeMember: async (jid) => {
      if (removeFails) throw new Error("not-admin");
      removed.push(jid);
    },
    isBotAdminNow: () => admin,
    botRoleKnown: () => roleKnown,
    refreshBotRole: async () => { refreshCalls += 1; return admin; },
    notifyOnce: () => true,
    logger: { error: () => {} }
  });
  return {
    sent, removed, store, enforce,
    setAdmin: (value) => { admin = value; },
    setRoleKnown: (value) => { roleKnown = value; },
    get refreshCalls() { return refreshCalls; }
  };
};

(async () => {
  // ── warn limit parsing ────────────────────────────────────────────────
  assert.strictEqual(moderation.parseWarnLimit(undefined), 3);
  assert.strictEqual(moderation.parseWarnLimit("2"), 2);
  assert.strictEqual(moderation.parseWarnLimit(0), 1);
  assert.strictEqual(moderation.parseWarnLimit(99), 10);
  assert.strictEqual(moderation.parseWarnLimit("abc", 4), 4);
  assert.strictEqual(moderation.warnLimitOf({ warnlimit: "5" }), 5);
  assert.strictEqual(moderation.warnLimitOf({}), 3);

  // ── identity / bot sensing ────────────────────────────────────────────
  const participants = [
    { id: "1000@s.whatsapp.net", admin: "superadmin" },
    { id: "2000:3@s.whatsapp.net" },
    { id: "77@lid", phoneNumber: "3000@s.whatsapp.net" }
  ];
  const botIds = moderation.identitySet({ id: "1000:2@s.whatsapp.net", lid: "999@lid" });
  assert.deepStrictEqual([...botIds].sort(), ["1000", "999"]);
  assert.strictEqual(moderation.botState(participants, botIds).role, "superadmin");
  assert.strictEqual(moderation.botState(participants, botIds).isAdmin, true);
  assert.strictEqual(moderation.botState(participants, moderation.identitySet("5555")).known, false);
  assert.strictEqual(moderation.canonicalJid(participants, "3000@s.whatsapp.net"), "77@lid");
  assert.deepStrictEqual(moderation.adminJids(participants), ["1000"]);

  // ── group mention sensing ─────────────────────────────────────────────
  const detect = (over = {}) => moderation.groupMentionSignals({
    text: "", contextInfo: {}, content: {}, participants, ...over
  });
  assert.strictEqual(detect({ text: "@everyone hello" }).reason, "everyone");
  assert.strictEqual(detect({ text: "@ALL hello" }).reason, "everyone");
  assert.strictEqual(detect({ text: "@\u200beveryone" }).reason, "everyone");
  assert.strictEqual(detect({ text: "hello @everyone" }).detected, true);
  assert.strictEqual(detect({ text: "just a normal message" }).detected, false);
  assert.strictEqual(detect({ text: "hi", contextInfo: { groupMentions: [{ groupSubject: "G" }] } }).reason, "group-mention");
  assert.strictEqual(detect({ text: "hi", content: { groupStatusMentionMessage: { message: {} } } }).reason, "group-mention");
  assert.strictEqual(
    detect({ text: "hi", contextInfo: { mentionedJid: ["1@s.whatsapp.net", "2@s.whatsapp.net", "3@s.whatsapp.net"] } }).detected,
    false,
    "3 mentions must not count as a group-wide mention"
  );
  const many = Array.from({ length: 5 }, (_, i) => `${i + 10}@s.whatsapp.net`);
  assert.strictEqual(detect({ text: "hi", contextInfo: { mentionedJid: many } }).reason, "mass-mention");
  assert.strictEqual(moderation.mentionReasonLabel("everyone"), "mentioning the whole group");

  // ── antilink: delete + warn 3 times, removed on the last warning ──────
  let h = makeHarness({ participants });
  await h.enforce("warn", "links", { target: "3000@s.whatsapp.net" });
  assert.strictEqual(h.sent[0].delete.id, "MSG1", "message must be deleted first");
  assert.match(h.sent[1].text, /Warning 1\/3/);
  await h.enforce("warn", "links", { target: "3000@s.whatsapp.net" });
  assert.match(h.sent[3].text, /Warning 2\/3/);
  assert.strictEqual(h.removed.length, 0, "no removal before the last warning");
  await h.enforce("warn", "links", { target: "3000@s.whatsapp.net" });
  assert.deepStrictEqual(h.removed, ["77@lid"], "removal targets the canonical member JID");
  assert.match(h.sent[5].text, /reached 3\/3 warnings and was removed/);
  assert.strictEqual(h.store.getWarns("group@g.us", "77@lid"), 0, "counter resets after removal");

  // ── configurable limit ────────────────────────────────────────────────
  h = makeHarness({ participants, limit: 2 });
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.strictEqual(h.removed.length, 0);
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.deepStrictEqual(h.removed, ["2000:3@s.whatsapp.net"]);

  // ── delete-only and kick modes ────────────────────────────────────────
  h = makeHarness({ participants });
  await h.enforce("delete", "links", { target: "2000@s.whatsapp.net" });
  assert.strictEqual(h.sent[0].delete.id, "MSG1");
  assert.match(h.sent[1].text, /Message deleted/);
  assert.strictEqual(h.removed.length, 0);

  h = makeHarness({ participants });
  await h.enforce("kick", "links", { target: "2000@s.whatsapp.net" });
  assert.deepStrictEqual(h.removed, ["2000:3@s.whatsapp.net"]);
  assert.match(h.sent[1].text, /was removed for links/);

  // off does nothing
  h = makeHarness({ participants });
  assert.strictEqual(await h.enforce("off", "links"), false);
  assert.strictEqual(h.sent.length, 0);

  // ── bot admin sensing before enforcing ───────────────────────────────
  h = makeHarness({ participants, isBotAdmin: false });
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.strictEqual(h.refreshCalls, 1, "the group list is re-read once before refusing");
  assert.match(h.sent[0].text, /I'm not a group admin/);
  assert.strictEqual(h.store.getWarns("group@g.us", "2000:3@s.whatsapp.net"), 0, "no strike without admin rights");
  assert.strictEqual(h.removed.length, 0);

  // an unverifiable role is reported as such, not as "not an admin"
  h = makeHarness({ participants, isBotAdmin: false });
  h.setRoleKnown(false);
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.match(h.sent[0].text, /couldn't verify my admin role/);
  assert.strictEqual(h.store.getWarns("group@g.us", "2000:3@s.whatsapp.net"), 0);

  // promotion detected by the refresh
  h = makeHarness({ participants, isBotAdmin: false });
  h.setAdmin(true);
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.strictEqual(h.sent[0].delete.id, "MSG1", "acts after the refreshed role says admin");

  // removal failure keeps the warning message honest
  h = makeHarness({ participants, removeFails: true, limit: 1 });
  await h.enforce("warn", "links", { target: "2000@s.whatsapp.net" });
  assert.match(h.sent[1].text, /couldn't remove them/);

  // ── the offender defaults to the message sender when no target is given ─
  // (this is how case.js calls the enforcer for every anti-* rule)
  h = makeHarness({ participants });
  await h.enforce("warn", "links");
  assert.strictEqual(h.sent[0].delete.id, "MSG1");
  assert.match(h.sent[1].text, /Warning 1\/3/);
  assert.match(h.sent[1].text, /@2000/, "the warning names the sender, not @undefined");
  assert.deepStrictEqual(h.sent[1].mentions, ["2000:3@s.whatsapp.net"]);
  await h.enforce("warn", "links");
  await h.enforce("warn", "links");
  assert.deepStrictEqual(h.removed, ["2000:3@s.whatsapp.net"], "the sender is removed on the last warning");

  // an unknown sender still deletes, and says so instead of inventing a member
  h = makeHarness({ participants, senderJid: null });
  await h.enforce("warn", "links");
  assert.strictEqual(h.sent[0].delete.id, "MSG1");
  assert.match(h.sent[1].text, /couldn't identify the sender/);
  assert.strictEqual(h.removed.length, 0);

  // ── antigroup mention uses the same warning flow ──────────────────────
  h = makeHarness({ participants });
  const signal = moderation.groupMentionSignals({ text: "@everyone hi", participants });
  await h.enforce("warn", moderation.mentionReasonLabel(signal.reason), { target: "2000:3@s.whatsapp.net" });
  assert.strictEqual(h.sent[0].delete.id, "MSG1");
  assert.match(h.sent[1].text, /Warning 1\/3/);
  assert.match(h.sent[1].text, /mentioning the whole group/);

  console.log("moderation behaviour: all passed");
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
