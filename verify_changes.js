const assert = require('assert');
const fs = require('fs');
const { askChatbot, cleanReply, buildPrompt } = require('./helper/chatbot');

async function main() {
  assert.strictEqual(cleanReply('Google smiles\n\nRemember: hidden'), "TALKLESS XMD 😊");
  assert.ok(buildPrompt('hello', { botName: "TALKLESS XMD" }).includes('User: hello'));

  let calls = 0;
  const answer = await askChatbot('hello', {
    botName: "TALKLESS XMD",
    timeoutMs: 3000,
    endpoints: [{
      name: 'fake',
      url: (prompt) => `https://example.test/?q=${encodeURIComponent(prompt)}`,
      parse: (data) => data.result
    }],
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ result: 'Hello from the test provider.' })
    })
  });
  calls += 1;
  assert.strictEqual(answer, 'Hello from the test provider.');
  assert.strictEqual(calls, 1);

  const source = fs.readFileSync('case.js', 'utf8');
  const commandSource = fs.readFileSync('talkless.js', 'utf8');
  const telegramSource = fs.readFileSync('index.js', 'utf8');
  const commands = require('./talkless');
  const groupAdmin = require('./helper/group-admin');
  const renderedWhatsAppMenu = commands.buildMenu({ prefix: '.', sessionFile: (name) => name, loadJSON: () => ({ publicMode: true, selfMode: false }) });
  const menuCommandRows = renderedWhatsAppMenu.split('\n').filter((line) => /^┃ ✦ [a-z0-9-]+$/i.test(line));
  const kickCalls = [];
  const replies = [];
  const kickCtx = {
    isGroup: true, isOwner: true, isAdmin: true, isBotAdmin: true,
    botPhoneNum: '1000',
    talkless: { user: { id: '1000@s.whatsapp.net', lid: '9999@lid' } },
    participants: [
      { id: '1000@s.whatsapp.net', admin: 'superadmin' },
      { id: '2000@s.whatsapp.net', admin: 'admin' },
      { id: '3000@s.whatsapp.net' },
      { id: '9999@lid' }
    ],
    sender: 'group@g.us', m: {}, prefix: '.',
    talklessreply: async (text) => replies.push(text),
    groupParticipantsUpdate: async (group, members, action) => kickCalls.push({ group, members, action })
  };
  await groupAdmin.run('kickall', kickCtx);
  assert.deepStrictEqual(kickCalls, [{ group: 'group@g.us', members: ['3000@s.whatsapp.net'], action: 'remove' }]);
  assert.ok(replies[0].includes('Removed: 1'));

  const deniedCalls = [];
  await groupAdmin.run('kickall', {
    ...kickCtx, isOwner: false,
    talklessreply: async () => {},
    groupParticipantsUpdate: async (...args) => deniedCalls.push(args)
  });
  assert.strictEqual(deniedCalls.length, 0);

  const profileMessages = [];
  await commands.run('getpp', {
    ...kickCtx,
    isGroup: false,
    sender: '5000@s.whatsapp.net',
    msgSender: '5000@s.whatsapp.net',
    args: [],
    getGroupTargets: () => [],
    talkless: {
      user: { id: '1000@s.whatsapp.net' },
      profilePictureUrl: async () => 'https://example.test/profile.jpg',
      sendMessage: async (...args) => profileMessages.push(args)
    }
  });
  assert.strictEqual(profileMessages[0][0], '5000@s.whatsapp.net');
  assert.strictEqual(profileMessages[0][1].image.url, 'https://example.test/profile.jpg');

  const checks = {
    musicSearch: source.includes('const searchMusicVideo') && source.includes('data?.items'),
    audioTranscode: source.includes('normalizeAudioForWhatsApp') && source.includes('audioCodec("libmp3lame")'),
    friendlyMusicErrors: source.includes('friendlyMusicError'),
    chatCommand: commandSource.includes('add(["chat", "ai", "ask"]'),
    offlineAiFallback: fs.readFileSync('helper/chatbot.js', 'utf8').includes('offlineReply'),
    stickerCommands: ['case "sticker"', 'case "take"', 'case "steal"', 'case "toimg"', 'case "save"'].every((needle) => source.includes(needle)),
    mediaHelpers: source.includes('downloadTargetMedia') && source.includes('mediaToSticker') && source.includes('saveMediaFile'),
    suppliedWhatsAppMenuLayout: menuCommandRows.length >= 120 && menuCommandRows.every((line) => /^┃ ✦ [a-z0-9-]+$/i.test(line)) && renderedWhatsAppMenu.includes('┏▣ ✦ 𝐓𝐀𝐋𝐊𝐋𝐄𝐒𝐒 𝐗𝐌𝐃 ✦') && ['𝐆𝐄𝐍𝐄𝐑𝐀𝐋', '𝐆𝐀𝐌𝐄𝐒', '𝐔𝐓𝐈𝐋𝐈𝐓𝐈𝐄𝐒', '𝐀𝐈 𝐂𝐇𝐀𝐓 & 𝐓𝐄𝐗𝐓', '𝐎𝐖𝐍𝐄𝐑', '𝐆𝐑𝐎𝐔𝐏'].every((section) => renderedWhatsAppMenu.includes(`┏▣ ✦ ${section} ✦`)) && ['┃ ✦ generate-song', '┃ ✦ autoreactstatus', '┃ ✦ antimentiongroup'].every((command) => renderedWhatsAppMenu.includes(command)),
    menuPingAndUptimeButtons: commandSource.includes('{ id: `${ctx.prefix || "."}ping`, text: "🏓 PING" }') && commandSource.includes('{ id: `${ctx.prefix || "."}uptime`, text: "⏱️ UPTIME" }') && commandSource.includes('sendInteractiveMessage(talkless, sender') && !commandSource.includes('Choose a quick status check'),
    requestedSocialDownloads: ['add(["tiktok", "tt", "tkdl"]', 'add(["instagram", "ig", "igdl"]', 'add(["facebook", "fb", "fbdl"]'].every((needle) => commandSource.includes(needle)) && !commandSource.includes('video2') && !commandSource.includes('pinterest') && !commandSource.includes('twitter'),
    legacyBrandTriggerDisabled: !source.includes("helloAdams") && !source.includes("helloQuestion"),
    visibleBrandTriggerDisabled: commandSource.includes("TALKLESS XMD") && !/adams|adam.?s\\s+tech/i.test(commandSource),
    tetrisGame: commandSource.includes('add("tetris"') && commandSource.includes('renderTetris') && commandSource.includes('rotate'),
    tetrisScreenControls: commandSource.includes('sendInteractiveMessage(ctx.talkless, ctx.sender') && commandSource.includes('id: `${ctx.prefix}tetris ${action}`') && commandSource.includes('⬅️ Left') && commandSource.includes('⬇️ Down') && commandSource.includes('⏹️ End'),
    utilityCommands: ['add(["hash", "sha256"]', 'add("binary"', 'add("json"', 'add("percentage"', 'add("timestamp"', 'add("fancy"'].every((needle) => commandSource.includes(needle)),
    musicApi: fs.existsSync('helper/music.js') && commandSource.includes('searchSong(ctx.text)'),
    musicAliases: ['case "music"', 'case "song"', 'case "mp3"', 'case "ytmusic"'].every((needle) => source.includes(needle)),
    commandReactions: source.includes('await reactToCommand("👣")') && source.includes('await reactToCommand("✅")') && !source.includes('commandReactionEmojis'),
    groupCommands: ['add', 'kick', 'kickall', 'promote', 'demote', 'mute', 'unmute', 'tagall', 'hidetag', 'link'].every((name) => groupAdmin.has(name)),
    groupApis: fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupParticipantsUpdate') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupSettingUpdate') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupInviteCode'),
    tagallEmojis: fs.readFileSync('helper/group-admin.js', 'utf8').includes('["🌝", "🌚", "🥺", "😫", "🤸", "🤾"]') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('TAGALL_EMOJIS'),
    aiAliases: ['add("chatgpt"', 'add("gemini"', 'add("translate"', 'add(preset.names, "AI"'].every((needle) => commandSource.includes(needle)),
    arbitraryEmojiCommands: source.includes('emojiCommands[emoji] = mappedCommand') && source.includes('if (!isCmd && emojiTrigger && emojiCommands[emojiTrigger])') && source.includes('normalizeTriggeredCommand'),
    antiDeleteGroupIdentity: source.includes('Group JID') && source.includes('_groupName') && source.includes('getGroupMetadataCached(talkless, chatId)'),
    antiDeletePrivateIdentity: source.includes('Name/Username') && source.includes('_privateNumber') && source.includes('getCachedContactName'),
    profilePictureCommand: ['add(["getpp", "pp", "profilepic"]', 'profilePictureUrl', 'image: { url: pictureUrl }'].every((needle) => commandSource.includes(needle)),
    sessionScopedAntiDelete: source.includes("Route only to this socket's local owner") && !source.includes("const _dirs = fs.existsSync(_sessDir)"),
    statusAutomationEnabled: source.includes('loadJSON(`${_dir}/autostatus.json`, { enabled: true })') && source.includes('loadJSON(`${_dir}/autolike.json`, { enabled: true })') && fs.readFileSync('whatsapp.js', 'utf8').includes('current.configured !== true'),
    rotatingStatusReactions: source.includes('const DEFAULT_STATUS_REACTIONS = ["❤️", "💖", "💘", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🩷", "🔥"]') && source.includes('Math.floor(Math.random() * _reactionEmojis.length)') && source.includes('readMessages([m.key])') && source.includes('statusReactionRecipients'),
    pairingDefaults: fs.readFileSync('whatsapp.js', 'utf8').includes('initializeSessionDefaults') && fs.readFileSync('whatsapp.js', 'utf8').includes('writeDefault("autostatus.json", { enabled: true, configured: false })') && fs.readFileSync('whatsapp.js', 'utf8').includes('writeDefault("autolike.json", { enabled: true, configured: false })'),
    plainPairCommand: fs.readFileSync('index.js', 'utf8').includes('/?pair'),
    linkPrompt: telegramSource.includes('pair_link:') && telegramSource.includes("callback_query"),
    noWhatsAppLinkedChatAnnouncement: !fs.readFileSync('whatsapp.js', 'utf8').includes('sendConnectionMessage') && !fs.readFileSync('whatsapp.js', 'utf8').includes('formatConnectionMessage'),
    mediafireDownloader: commandSource.includes('add(["mediafire", "mf", "mfdl"]') && fs.existsSync('helper/mediafire.js'),
    telegramBroadcastPreviewConfirm: telegramSource.includes('telegram_subscribers.json') && telegramSource.includes('/broadcast_confirm') && telegramSource.includes('pendingBroadcasts') && telegramSource.includes('subscribeTelegramUser') && telegramSource.includes('unsubscribeTelegramUser'),
    telegramCommandsModernized: telegramSource.includes('/menu\n/help\n/ping') && telegramSource.includes('<b>WHATSAPP</b>') && telegramSource.includes('<b>ANNOUNCEMENTS</b>') && telegramSource.includes("callback_data: 'tg_ping'") && telegramSource.includes("callback_data: 'tg_uptime'") && telegramSource.includes('setMyCommands'),
    baileyPinnedAndButtonReady: JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies['@whiskeysockets/baileys'] === '7.0.0-rc14' && fs.readFileSync('helper/interactive-buttons.js', 'utf8').includes('nativeFlowMessage') && !commandSource.includes('templateButtons')
  };
  for (const [name, passed] of Object.entries(checks)) {
    assert.ok(passed, `${name} check failed`);
  }
  console.log('verify_changes: all checks passed');
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
