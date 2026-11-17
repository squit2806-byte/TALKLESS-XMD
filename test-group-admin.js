const assert = require('assert');
const ga = require('./helper/group-admin.js');
const mk = (over = {}) => {
  const out = { replies: [], sent: [], updates: [], settings: [], warns: {}, groupSettings: {} };
  const parts = [
    { id: '1000@s.whatsapp.net', admin: 'superadmin' },   // bot
    { id: '2000@s.whatsapp.net', admin: 'admin' },
    { id: '3000@s.whatsapp.net' }, { id: '4000@s.whatsapp.net' }
  ];
  const ctx = {
    isGroup: true, isOwner: false, isSudo: false, isAdmin: true, isBotAdmin: true, botPhoneNum: '1000',
    participants: parts, sender: 'g@g.us', msgSender: '2000@s.whatsapp.net', m: {}, prefix: '.', args: [], text: '',
    contextInfo: {}, getGroupTargets: () => [],
    talkless: { user: { id: '1000:1@s.whatsapp.net' }, sendMessage: async (...a) => out.sent.push(a),
      groupMetadata: async () => ({ subject: 'T', participants: parts, announce: true }),
      groupUpdateSubject: async (...a) => out.settings.push(['subject', ...a]) },
    talklessreply: async (t) => out.replies.push(t),
    groupParticipantsUpdate: async (g, l, a) => out.updates.push([l, a]),
    groupSettingUpdate: async (g, s) => out.settings.push(s),
    addWarn: (g, u) => (out.warns[u] = (out.warns[u] || 0) + 1), resetWarn: (g, u) => { out.warns[u] = 0; }, getWarns: (g, u) => out.warns[u] || 0,
    getGroupSettings: () => out.groupSettings,
    setGroupSetting: (g, k, v) => { out.groupSettings[k] = v; out.settings.push([k, v]); },
    ...over };
  return { ctx, out };
};
(async () => {
  // non-admin is refused, nothing executes
  let { ctx, out } = mk({ isAdmin: false, getGroupTargets: () => ['3000@s.whatsapp.net'] });
  await ga.run('kick', ctx);
  assert.equal(out.updates.length, 0); assert.match(out.replies[0], /Admins only/);
  // admin kicks member, skips admin + bot
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net', '2000@s.whatsapp.net', '1000@s.whatsapp.net'] }));
  await ga.run('kick', ctx);
  assert.deepEqual(out.updates, [[['3000@s.whatsapp.net'], 'remove']]);
  // bot not admin
  ({ ctx, out } = mk({ isBotAdmin: false, getGroupTargets: () => ['3000@s.whatsapp.net'] }));
  await ga.run('promote', ctx); assert.equal(out.updates.length, 0); assert.match(out.replies[0], /not an admin/);
  // promote / demote rules
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net'] })); await ga.run('promote', ctx);
  assert.deepEqual(out.updates, [[['3000@s.whatsapp.net'], 'promote']]);
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net'] })); await ga.run('demote', ctx); assert.equal(out.updates.length, 0);
  // add: existing skipped, new added
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net', '5000@s.whatsapp.net'] })); await ga.run('add', ctx);
  assert.deepEqual(out.updates, [[['5000@s.whatsapp.net'], 'add']]);
  // owner (non-admin) allowed; kickall owner-only
  ({ ctx, out } = mk({ isAdmin: false, isOwner: true })); await ga.run('mute', ctx); assert.deepEqual(out.settings, ['announcement']);
  ({ ctx, out } = mk({ isAdmin: true })); await ga.run('kickall', ctx); assert.equal(out.updates.length, 0);
  ({ ctx, out } = mk({ isOwner: true })); await ga.run('kickall', ctx); assert.deepEqual(out.updates, [[['3000@s.whatsapp.net', '4000@s.whatsapp.net'], 'remove']]);
  // metadata error / DM
  ({ ctx, out } = mk({ groupMetadataError: 'x' })); await ga.run('lock', ctx); assert.equal(out.settings.length, 0);
  ({ ctx, out } = mk({ isGroup: false })); await ga.run('tagall', ctx); assert.match(out.replies[0], /group chat/);
  // read-only open to everyone
  ({ ctx, out } = mk({ isAdmin: false })); await ga.run('admins', ctx); assert.match(out.sent[0][1].text, /GROUP ADMINS/);
  ({ ctx, out } = mk({ isAdmin: false })); await ga.run('groupinfo', ctx); assert.match(out.replies[0], /Members: 4/);
  // warn: 3 strikes kicks, admins protected
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net'] }));
  for (let i = 0; i < 3; i++) await ga.run('warn', ctx);
  assert.deepEqual(out.updates, [[['3000@s.whatsapp.net'], 'remove']]); assert.equal(out.warns['3000@s.whatsapp.net'], 0);
  ({ ctx, out } = mk({ getGroupTargets: () => ['2000@s.whatsapp.net'] })); await ga.run('warn', ctx); assert.match(out.replies[0], /can't be warned/);
  // the bot can never be warned or removed, even if it is not an admin
  ({ ctx, out } = mk({
    participants: [{ id: '1000@s.whatsapp.net' }, { id: '3000@s.whatsapp.net' }],
    getGroupTargets: () => ['1000@s.whatsapp.net']
  }));
  await ga.run('warn', ctx);
  assert.match(out.replies[0], /can't warn myself/);
  assert.equal(out.updates.length, 0);

  // LID admin matching: member listed by lid, mention by phone
  ({ ctx, out } = mk({ participants: [{ id: '77@lid', phoneNumber: '3000@s.whatsapp.net' }, { id: '1000@s.whatsapp.net', admin: 'admin' }], getGroupTargets: () => ['3000@s.whatsapp.net'] }));
  await ga.run('kick', ctx); assert.deepEqual(out.updates, [[['77@lid'], 'remove']]);
  // pin needs reply
  ({ ctx, out } = mk()); await ga.run('del', ctx); assert.match(out.replies[0], /Reply to a message/);

  // configurable warning limit — 2 strikes instead of the default 3
  ({ ctx, out } = mk({ getGroupTargets: () => ['3000@s.whatsapp.net'], getWarnLimit: () => 2 }));
  await ga.run('warn', ctx);
  assert.equal(out.updates.length, 0);
  assert.match(out.sent[0][1].text, /1\/2/);
  await ga.run('warn', ctx);
  assert.deepEqual(out.updates, [[['3000@s.whatsapp.net'], 'remove']]);
  assert.match(out.sent[1][1].text, /reached 2\/2 warnings/);
  assert.equal(out.warns['3000@s.whatsapp.net'], 0);

  // warnlimit persists per group
  ({ ctx, out } = mk({ args: ['4'] }));
  await ga.run('warnlimit', ctx);
  assert.equal(out.groupSettings.warnlimit, 4);
  ({ ctx, out } = mk({ args: ['99'] }));
  await ga.run('warnlimit', ctx); assert.match(out.replies[0], /between 1 and 10/);
  ({ ctx, out } = mk({ args: [] }));
  await ga.run('warnlimit', ctx); assert.match(out.replies[0], /Warn limit/);

  // bot admin sensing is reported honestly
  ({ ctx, out } = mk({ isBotAdmin: true, botRole: 'admin' }));
  await ga.run('botadmin', ctx); assert.match(out.replies[0], /admin ✅/);
  ({ ctx, out } = mk({ isBotAdmin: false, botRole: 'member' }));
  await ga.run('botadmin', ctx); assert.match(out.replies[0], /not an admin/);
  ({ ctx, out } = mk({ isBotAdmin: false, botRole: 'unknown', botAdminKnown: false }));
  await ga.run('botadmin', ctx); assert.match(out.replies[0], /couldn't verify/);

  // group commands refuse when the bot role cannot be verified
  ({ ctx, out } = mk({ isBotAdmin: false, botAdminKnown: false, getGroupTargets: () => ['3000@s.whatsapp.net'] }));
  await ga.run('kick', ctx); assert.equal(out.updates.length, 0); assert.match(out.replies[0], /couldn't confirm my own admin role/);

  console.log('group-admin behaviour: all', 'passed');
})().catch((e) => { console.error(e); process.exit(1); });
