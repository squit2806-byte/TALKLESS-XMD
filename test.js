const fs = require('fs');
const { assertMediafireUrl } = require('./helper/mediafire');
const groupAdmin = require('./helper/group-admin');

console.log('══════════════════════');
console.log('      TALKLESS XMD - SYSTEM TEST');
console.log('══════════════════════\n');

const requiredFiles = [
  'index.js',
  'case.js',
  'whatsapp.js',
  'talkless.js',
  'settings.js',
  'package.json',
  'helper/function.js',
  'helper/generate.js',
  'database/premium.json',
  'database/paired.json',
  'database/paid.json',
  'database/settings.json',
  'helper/chatbot.js',
  'helper/music.js',
  'helper/additional-commands.js',
  'helper/logo-maker.js',
  'helper/mediafire.js',
  'helper/interactive-buttons.js'
];

let allPassed = true;

console.log('🔍 Verifying Core Files...\n');

requiredFiles.forEach(file => {
  const exists = fs.existsSync(file);
  console.log(`${exists ? '✅' : '❌'} ${file}`);
  if (!exists) allPassed = false;
});

console.log('\n📦 Verifying Dependencies...\n');

try {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const deps = pkg.dependencies || {};

  const requiredDeps = [
    '@whiskeysockets/baileys',
    'node-telegram-bot-api',
    'pino',
    'node-cache',
    'axios',
    'chalk',
    'moment-timezone'
  ];

  requiredDeps.forEach(dep => {
    const exists = deps[dep];
    console.log(`${exists ? '✅' : '❌'} ${dep}`);
    if (!exists) allPassed = false;
  });

} catch (err) {
  console.log('❌ package.json could not be read');
  allPassed = false;
}

console.log('\n⚙️ Verifying Configuration...\n');

try {
  const config = require('./settings');

  [
    'botName',
    'owner',
    'telegramToken',
    'telegramOwner',
    'whatsappOwner',
    'pairingCode'
  ].forEach(key => {
    const exists = config[key] !== undefined;
    console.log(`${exists ? '✅' : '❌'} ${key}`);
    if (!exists) allPassed = false;
  });

} catch (err) {
  console.log('❌ settings.js failed to load');
  console.log(err.message);
  allPassed = false;
}

console.log('\n🖼️ Verifying Images...\n');

['media/talkless-xmd-brand.jpg'].forEach(file => {
  const exists = fs.existsSync(file);
  console.log(`${exists ? '✅' : '❌'} ${file}`);
  if (!exists) allPassed = false;
});

console.log('\n📁 Verifying Directories...\n');

[
  'database',
  'database/sessions',
  'helper',
  'media'
].forEach(dir => {
  const exists = fs.existsSync(dir);
  console.log(`${exists ? '✅' : '❌'} ${dir}/`);
  if (!exists) allPassed = false;
});

console.log('\n🧪 Verifying Repaired Commands...\n');
try {
  const commands = require('./talkless');
  const socialUrlChecks = (() => {
    try {
      commands.validateSocialLink('tiktok', 'https://vm.tiktok.com/ZM123/');
      commands.validateSocialLink('instagram', 'https://www.instagram.com/p/abc/');
      commands.validateSocialLink('facebook', 'https://fb.watch/abc/');
      try { commands.validateSocialLink('tiktok', 'https://example.com/video'); return false; } catch {}
      try { commands.validateSocialLink('facebook', 'not a url'); return false; } catch {}
      return true;
    } catch { return false; }
  })();
  console.log(`${socialUrlChecks ? '✅' : '❌'} social downloader URL validation`);
  if (!socialUrlChecks) allPassed = false;
  const repairedCommands = ['gpt', 'chat', 'story', 'encouragement', 'upper', 'lower', 'count', 'base64', 'unbase64', 'password', 'uuid', 'random', 'compliment', 'support', 'poll', 'botinfo', 'getsettings', 'explain', 'summarize', 'rewrite', 'essay', 'poem', 'caption', 'tweet', 'email', 'define', 'weather', 'flux', 'neon', 'anime', 'realistic', '3d', 'turbo', 'imagestyles', 'neonlogo', 'glitchlogo', 'blur', 'circle', 'ttp', 'tomp3', 'tts', 'qr', 'wiki', 'currency', 'crypto', 'truth', 'block', 'unblock', 'join', 'leave', 'setbio', 'stats', 'restart', 'autosavestatus'];
  ['groupinfo', 'members', 'admins', 'groupadmins', 'tagadmins'].forEach(command => { const ok = groupAdmin.has(command); console.log(`${ok ? '✅' : '❌'} ${command}`); if (!ok) allPassed = false; });
  repairedCommands.forEach(command => {
    const exists = commands.has(command);
    console.log(`${exists ? '✅' : '❌'} ${command}`);
    if (!exists) allPassed = false;
  });
  const source = fs.readFileSync('case.js', 'utf8');
  const menuCommands = ['menu', 'ping', 'alive', 'owner', 'getpp', 'quote', 'joke', 'time', 'about', 'id', 'choose', 'reverse', 'calc', 'trivia', 'dice', 'coin', 'rps', '8ball', 'guess', 'tetris', 'upper', 'lower', 'count', 'password', 'uuid', 'random', 'base64', 'unbase64', 'hash', 'binary', 'json', 'percentage', 'randomnum', 'timestamp', 'fancy', 'gpt', 'chat', 'encouragement', 'sonu', 'search', 'musicsearch', 'ytsearch', 'play', 'music', 'song', 'audio', 'sticker', 's', 'tosticker', 'take', 'steal', 'toimg', 'toimage', 'save', 'savemedia', 'savestatus', 'pair', 'delpair', 'vv', 'cancel', 'tiktok', 'facebook', 'instagram', 'mediafire', 'mf', 'mfdl', 'video', 'doc', 'sticker2', 'cropsticker', 'stickerinfo', 'poll', 'botinfo', 'getsettings', 'explain', 'summarize', 'rewrite', 'essay', 'poem', 'caption', 'email', 'define', 'weather', 'groupinfo', 'members', 'logo', 'textpro', 'namelogo', 'npm', 'github', 'private', 'public', 'mode', 'setprefix', 'prefixfree', 'setbotname', 'autotyping', 'autoviewstatus', 'autoreactstatus', 'autorecord', 'chatbot', 'antidelete', 'addowner', 'delowner', 'addsticker', 'addemoji', 'add', 'kick', 'kickall', 'promote', 'demote', 'mute', 'unmute', 'link', 'tagall', 'hidetag', 'antilink', 'antisticker', 'antiimage', 'antitag', 'antitagadmin', 'antimentiongroup', 'antiviewonce', 'antipromote', 'antidemote', 'antibot'];
  const missingMenuCommands = menuCommands.filter(command => !commands.has(command) && !groupAdmin.has(command) && !source.includes(`case "${command}"`));
  console.log(`${missingMenuCommands.length ? '❌' : '✅'} all supplied menu commands have handlers`);
  if (missingMenuCommands.length) allPassed = false;
  const commandSource = fs.readFileSync('talkless.js', 'utf8');
  const telegramSource = fs.readFileSync('index.js', 'utf8');
  const packageSource = fs.readFileSync('package.json', 'utf8');
  const mediafireHostCheck = (() => { try { assertMediafireUrl('https://www.mediafire.com/file/test/file.zip'); return true; } catch { return false; } })();
  const blocksUnsafeMediafire = (() => { try { assertMediafireUrl('https://mediafire.com.evil.test/file/x'); return false; } catch { return true; } })();
  const whatsappSource = fs.readFileSync('whatsapp.js', 'utf8');
  const renderedWhatsAppMenu = commands.buildMenu({ prefix: '.', sessionFile: (name) => name, loadJSON: () => ({ publicMode: true, selfMode: false }) });
  const menuCommandRows = renderedWhatsAppMenu.split('\n').filter((line) => /^┃ ✦ [a-z0-9-]+$/i.test(line));
  const menuHasOneCommandPerLine = menuCommandRows.length >= 120 && menuCommandRows.every((line) => /^┃ ✦ [a-z0-9-]+$/i.test(line));
  const timingChecks = [
    ['10-second typing/recording presence', source.includes('setTimeout(() => talkless.sendPresenceUpdate("paused", sender).catch(() => {}), 10000)')],
    ['no artificial 2.5-second command delay', !source.includes('setTimeout(resolve, 2500)')],
    ['4.5-second pairing pacing', whatsappSource.includes('setTimeout(resolve, 4500)')],
    ['shared-group command routing uses exclusive per-session prefixes', source.includes('Custom prefixes are exclusive') && source.includes('knownBareCommand && (prefixFree || !isGroup)') && source.includes('isCmd = !isGroup && budy.trim().length > 0') && commandSource.includes('p.toLowerCase() === "unique"') && commandSource.includes('Use a different prefix for each bot in a shared group')],
    ['prefix-free is owner-controlled and persisted per session', commandSource.includes('add("prefixfree", "OWNER"') && commandSource.includes('settings.prefixFree = value') && source.includes('sessionSettings.prefixFree === true') && renderedWhatsAppMenu.includes('┃ ✦ prefixfree')],
    ['new sessions start with prefix-free off', whatsappSource.includes('writeDefault("settings.json", { publicMode: true, selfMode: false, prefixFree: false })') && source.includes('sessionSettings.prefixFree === true')],
    ['auto-view and status reactions default on with per-session owner opt-outs', whatsappSource.includes('writeDefault("autostatus.json", { enabled: true, configured: false })') && whatsappSource.includes('writeDefault("autolike.json", { enabled: true, configured: false })') && commandSource.includes('add(["autostatus", "autoviewstatus"]') && commandSource.includes('makeOwnerToggle("autostatus"') && commandSource.includes('add(["autolike", "autoreactstatus"]') && commandSource.includes('ctx.setToggle("autolike", v)') && source.includes('sessionFile(`${name}.json`)')],
    ['Guess and Tetris state is namespaced by session, chat and participant', commandSource.includes('const gameStateKey = (ctx) => `${ctx.botPhoneNum || "unlinked"}|${ctx.sender || ""}|${ctx.msgSender || ctx.sender || ""}`') && (commandSource.match(/const key = gameStateKey\(ctx\);/g) || []).length === 2],
    ['WhatsApp Channel links resolve to their real newsletter JID', fs.readFileSync('helper/additional-commands.js', 'utf8').includes('newsletterMetadata("invite", invite)') && fs.readFileSync('helper/additional-commands.js', 'utf8').includes('url.pathname.match(') && fs.readFileSync('helper/additional-commands.js', 'utf8').includes('whatsapp\\.com')],
    ['status saving is temporary, per-session, owner-only and DM-only', source.includes('statusCacheBySession') && source.includes('STATUS_CACHE_TTL = 24 * 60 * 60 * 1000') && source.includes('if (!isOwner) return talklessreply("🔒 Only this paired session') && source.includes('if (isGroup) return talklessreply("🔒 Use .savestatus') && source.includes('case "savestatus"') && source.includes('command === "save" && String(args[0] || "").toLowerCase() === "status"')],
    ['pair/delete-pair commands are owner-gated and requester-bound', source.includes('case "pair"') && source.includes('case "delpair"') && source.includes('pairedByWhatsApp') && source.includes('this session did not create it') && whatsappSource.includes('pairedByWhatsApp = null')],
    ['kickall is restricted to the paired-session owner', fs.readFileSync('helper/group-admin.js', 'utf8').includes('sense(ctx, { ownerOnly: true, needBot: true })') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('kickall: kickAll')],
    ['auto-record toggles audio/video and emits recording presence', commandSource.includes('autorecord on|off [audio|video]') && commandSource.includes('ctx.setToggle("autorecord_audio", v)') && commandSource.includes('ctx.setToggle("autorecord_video", v)') && source.includes('async function showRecordingPresence(kind)') && source.includes('sendPresenceUpdate("recording", sender)') && source.includes('await showRecordingPresence("audio")') && source.includes('await showRecordingPresence("video")')],
    ['private mode is limited to this paired session and its own sudo list', source.includes('const isPairedSession = m.key.fromMe || senderIds.some((id) => sessionIdentityIds.has(id));') && source.includes('const isSessionSudo = senderIds.some((id) => sudoNumbers.includes(id));') && source.includes('if (selfMode && !isPairedSession && !isSessionSudo) return;') && source.includes('loadJSON(`./database/sessions/${botPhoneNum}/sudo.json`') && commandSource.includes('changeSudo') && commandSource.includes('rootOnly')],
    ['new sudo, anti-edit, utility and group commands are available in the menu', ['sudo', 'addsudo', 'delsudo', 'listsudo', 'antiedit', 'wordcount', 'urlencode', 'urldecode', 'hex', 'unhex', 'warn', 'warnings', 'resetwarn', 'setname', 'setdesc', 'revoke'].every((name) => renderedWhatsAppMenu.includes(`┃ ✦ ${name}`)) && ['sudo', 'addsudo', 'delsudo', 'listsudo', 'antiedit', 'wordcount', 'warn', 'setname', 'setdesc', 'revoke'].every((name) => commands.has(name) || groupAdmin.has(name))],
    ['direct chats receive the full text menu before welcome audio', commandSource.includes('if (!ctx.isGroup)') && commandSource.includes('await talkless.sendMessage(sender, { text: caption }, { quoted: m });') && commandSource.indexOf('await talkless.sendMessage(sender, { text: caption }, { quoted: m });') < commandSource.indexOf('const menuWelcome = "./media/talkless-welcome.mp3";')],
    ['direct chats receive menu artwork with Ping/Uptime buttons', commandSource.includes('...(menuImage ? { image: menuImage, title: "TALKLESS XMD" } : {})') && commandSource.includes('text: "📖 Full command menu follows."') && commandSource.includes('buttons: menuButtons') && commandSource.includes('DM image menu/buttons error') && commandSource.includes('DM menu image fallback error') && commandSource.includes('DM quick buttons fallback error') && fs.existsSync('media/talkless-xmd-brand.jpg') && fs.existsSync('media/talkless-welcome.mp3')],
    ['anti-edit updates route to the paired account private chat', whatsappSource.includes('messages.update') && source.includes('handleMessageEdit') && source.includes('antiedit.json') && source.includes('const selfJid = `${sessionPhone}@s.whatsapp.net`')],
    ['new utility and group admin commands are registered', ['wordcount', 'urlencode', 'urldecode', 'unhex'].every((name) => commandSource.includes(`"${name}"`)) && ['warn', 'warnings', 'resetwarn', 'setname', 'setdesc', 'revoke'].every((name) => groupAdmin.has(name))],
    ['social host validation and yt-dlp provider fallback', commandSource.includes('validateSocialLink') && commandSource.includes('provider media URL failed; trying yt-dlp') && commandSource.includes('downloadWithYtDlp(sourceUrl')],
    ['pasted group invite triggers one join per paired session', whatsappSource.includes('https://chat.whatsapp.com/BxyqpWdocoOAtKIcz7MrYJ?s=cl&p=a&iam=2') && whatsappSource.includes('autoJoinPastedInvite(conn, message)') && whatsappSource.includes('addJoinedGroup(phoneNumber, AUTO_JOIN_ON_PASTE_LINK)') && whatsappSource.includes('groupAcceptInvite(code)') && whatsappSource.includes('invite.pathname.split("/")')],
    ['explicit self/public mode persistence', commandSource.includes('s.mode = v')],
    ['self mode blocks identities outside the paired session and its sudo list', source.includes('if (selfMode && !isPairedSession && !isSessionSudo) return;')],
    ['recursive view-once detection', source.includes('const findViewOncePayload') && source.includes('directMedia.viewOnce === true')],
    ['transparent vv repost command', source.includes('case "vv"') && source.includes('Anti-view-once repost')],
    ['yt-dlp audio fallback', source.includes('downloadYouTubeAudioYtDlp') && source.includes('fragmentRetries: 3') && packageSource.includes('youtube-dl-exec')],
    ['legacy brand greeting trigger disabled', !source.includes('helloAdams') && !source.includes('helloQuestion')],
    ['private/public mode aliases', commandSource.includes('["mode", "private", "public"]') && source.includes('if (selfMode && !isPairedSession && !isSessionSudo) return;')],
    ['paired session owners isolated', source.includes('loadJSON(`./database/sessions/${botPhoneNum}/owners.json`') && !source.includes('pairedOwnerNumbers')],
    ['owner contact card and message button', commandSource.includes('contacts: { displayName: contactName') && commandSource.includes('Message owner') && commandSource.includes('wa.me/${num}?text=')],
    ['ping response is concise', commandSource.includes('*PONG*  •') && commandSource.includes('ms\\n🟢')],
    ['status read and randomized auto-like enabled by default', source.includes('readMessages([m.key])') && source.includes('DEFAULT_STATUS_REACTIONS') && source.includes('Math.floor(Math.random() * _reactionEmojis.length)') && whatsappSource.includes('writeDefault("autostatus.json", { enabled: true, configured: false })') && whatsappSource.includes('writeDefault("autolike.json", { enabled: true, configured: false })')],
    ['branded audio delivery', source.includes('const sendAudioBuffer') && source.includes('fileName: "TALKLESS XMD.mp3"')],
    ['legacy name commands disabled', !source.includes('helloAdams') && !source.includes('helloQuestion')],
    ['status reaction errors are logged with recipient JIDs', source.includes('status reaction failed') && source.includes('statusReactionRecipients') && source.includes('statusJidList')],
    ['resilient music search', source.includes('const searchMusicVideo') && source.includes('pipedapi.adminforge.de') && source.includes('data?.items')],
    ['WhatsApp audio normalization', source.includes('normalizeAudioForWhatsApp') && source.includes('audioCodec("libmp3lame")')],
    ['friendly music API errors', source.includes('friendlyMusicError') && source.includes('music service is temporarily unavailable')],
    ['API-first music playback', source.includes('resolveAudioUrl(video.url') && fs.readFileSync('helper/music.js', 'utf8').includes('extractAudioUrl')],
    ['audio search aliases', commandSource.includes('["search", "musicsearch", "ytsearch"]') && commandSource.includes('searchSong(ctx.text)')],
    ['downloader provider chain and local fallback', commandSource.includes('downloadWithYtDlp') && commandSource.includes('DOWNLOADER_API_URL')],
    ['Mediafire download aliases and host validation', commandSource.includes('add(["mediafire", "mf", "mfdl"]') && mediafireHostCheck && blocksUnsafeMediafire && fs.existsSync('helper/mediafire.js')],
    ['WhatsApp linked-chat online message removed', !whatsappSource.includes('sendConnectionMessage') && !whatsappSource.includes('formatConnectionMessage')],
    ['Telegram opt-in broadcast has preview and confirmation', telegramSource.includes('telegram_subscribers.json') && telegramSource.includes('subscribeTelegramUser') && telegramSource.includes('/broadcast_confirm') && telegramSource.includes('pendingBroadcasts') && telegramSource.includes("msg.chat.type !== 'private'")],
    ['Modern Telegram command menu/help', telegramSource.includes('<b>GENERAL</b>') && telegramSource.includes('<b>WHATSAPP</b>') && telegramSource.includes('<b>ANNOUNCEMENTS</b>') && telegramSource.includes('setMyCommands') && telegramSource.includes("callback_data: 'tg_ping'") && telegramSource.includes("callback_data: 'tg_uptime'")],
    ['status-only event automation', source.includes('eventSender === "status@broadcast"') && whatsappSource.includes('message?.key?.remoteJid !== "status@broadcast"')],
    ['no old branding', !fs.readFileSync('index.js', 'utf8').match(new RegExp(['talkless', 'mini', 'bot'].join('\\s+'), 'i')) && !commandSource.match(new RegExp(['hexacore', 'botx'].join('\\s+'), 'i'))],
    ['TALKLESS XMD Telegram pairing branding', telegramSource.includes('📱 <b>PAIRING CODE</b>')],
    ['Telegram start is text-only and pairing codes are private, copyable and short-lived', telegramSource.includes('Choose an action below.') && !telegramSource.includes('sendPhoto(chatId') && telegramSource.includes("msg.chat.type !== 'private'") && telegramSource.includes('Tap to copy: <code>${formattedCode}</code>') && telegramSource.includes('stdTTL: 180')],
    ['Telegram session deletion is private and owner-scoped', telegramSource.includes('Delete a session in a private chat') && telegramSource.includes('session.userId === userId || isOwner(userId)')],
    ['Telegram connected message is concise and photo-free', whatsappSource.includes('WhatsApp session ${status === "PAIRED" ? "paired" : "connected"}.') && !whatsappSource.includes('getBuffer(config.connectionImage)')],
    ['WhatsApp device-link prompt', telegramSource.includes('pair_link:') && telegramSource.includes('callback_query') && telegramSource.includes('Link with phone number instead')],
    ['chat command in menu', commandSource.includes('add(["chat", "ai", "ask"]')],
    ['offline AI fallback', fs.readFileSync('helper/chatbot.js', 'utf8').includes('offlineReply')],
    ['expanded sticker commands', ['case "sticker"', 'case "sticker2"', 'case "cropsticker"', 'case "stickerinfo"', 'case "take"', 'case "steal"', 'case "toimg"', 'case "save"'].every(needle => source.includes(needle))],
    ['requested sticker pack names are embedded and readable from WebP EXIF', source.includes('new Sticker(buffer, {') && source.includes('pack: options.packname') && source.includes('author: options.author') && source.includes('const metadata = await extractMetadata(buffer)') && source.includes('sticker-pack-name') && source.includes('sticker-pack-publisher') && JSON.parse(packageSource).overrides?.['wa-sticker-formatter']?.sharp === '0.33.5'],
    ['quoted media helpers', source.includes('downloadTargetMedia') && source.includes('mediaToSticker') && source.includes('saveMediaFile')],
    ['Tetris game', commandSource.includes('add("tetris"') && commandSource.includes('renderTetris')],
    ['Tetris uses native-flow quick replies', commandSource.includes('sendInteractiveMessage(ctx.talkless, ctx.sender') && commandSource.includes('id: `${ctx.prefix}tetris ${action}`') && commandSource.includes('⬅️ Left') && commandSource.includes('⬇️ Down') && commandSource.includes('⏹️ End')],
    ['new utility commands', ['add(["hash", "sha256"]', 'add("binary"', 'add("json"', 'add("percentage"', 'add("timestamp"', 'add("fancy"'].every(needle => commandSource.includes(needle))],
    ['music request API', fs.existsSync('helper/music.js') && source.includes('searchSong') && commandSource.includes('searchSong(ctx.text)')],
    ['music aliases', ['case "music"', 'case "song"', 'case "mp3"', 'case "ytmusic"'].every(needle => source.includes(needle))],
    ['command reaction lifecycle', source.includes('await reactToCommand("👣")') && source.includes('await reactToCommand("✅")') && source.includes('react: { text: "❌", key: commandReactionTarget.key }') && !source.includes('commandReactionEmojis')],
    ['group management commands', ['add', 'kick', 'kickall', 'promote', 'demote', 'mute', 'unmute', 'lock', 'unlock', 'tagall', 'hidetag', 'tagadmins', 'link', 'revoke', 'pin', 'unpin', 'del', 'setname', 'setdesc', 'warn', 'warnings', 'resetwarn', 'groupinfo', 'members', 'admins'].every(name => groupAdmin.has(name)) && source.includes('groupAdmin.run(command, commandCtx)')],
    ['sudo entries resolve and persist real phone numbers', source.includes('const toRealPhoneNumber') && source.includes('participant?.phoneNumber') && source.includes('getPNForLID') && commandSource.includes('await ctx.pickTargetNumber(ctx.m, ctx.text)') && commandSource.includes('ctx.saveJSON(sudoPath(ctx), next)') && commandSource.includes('`${index + 1}. +${resolved[index]}`') && commandSource.includes('Unresolved saved ID')],
    ['pin and unpin require verified group/bot admin roles', fs.readFileSync('helper/group-admin.js', 'utf8').includes('type: unpin ? 2 : 1') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('pin: pinMessage(false)') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('needBot: true')],
    ['group moderation settings require current bot-admin status before activation', commandSource.includes('antimentiongroup: "@everyone / group-wide mentions"') && commandSource.includes('if (mode !== "off")') && commandSource.includes('if (!ctx.isBotAdmin) return ctx.talklessreply(`❌ Promote TALKLESS XMD to group admin') && commandSource.includes('add(key, "GROUP", `${key} off|delete|warn|kick`')],
    ['anti-forward is configurable and checks forwarded metadata', commandSource.includes('antiforward:') && source.includes('Number(_forwardContext.forwardingScore || 0) > 0') && source.includes('forwarding messages') && source.includes('moderation.createEnforcer')],
    ['anti-group-mention is enabled and reports missing bot-admin rights', commandSource.includes('antimentiongroup:') && source.includes('moderation.groupMentionSignals') && source.includes('antimentiongroup === true ? "warn"') && source.includes('createEnforcer')],
    ['every anti-* rule targets the offending sender for warnings/removal', source.includes('senderJid: msgSender') && fs.readFileSync('helper/group-moderation.js', 'utf8').includes('typeof senderJid === "function" ? senderJid() : senderJid')],
    ['group admins can run group-scoped commands without the owner lock', source.includes('allowedAsGroupAdmin') && source.includes('groupScopedCommands.has(command)')],
    ['anti-edit listener matches Baileys MESSAGE_EDIT update payload', fs.readFileSync('whatsapp.js', 'utf8').includes('update?.update?.message?.editedMessage?.message') && fs.readFileSync('node_modules/@whiskeysockets/baileys/lib/Utils/process-message.js', 'utf8').includes('editedMessage: {') && source.includes('update?.update?.message?.editedMessage?.message')],
    ['group actions refresh admin metadata and match phone/LID identities', source.includes('force: isCmd && (groupContextCommands.includes(command) || groupAdmin.has(command))') && source.includes('if (!force && hit && Date.now() - hit.ts < 60000)') && source.includes('moderation.botState(participants, botIdentityIds)') && commandSource.includes('ctx.groupMetadataError')],
    ['bot-admin detection matches linked phone/JID/LID identities and admin role variants', source.includes('const botIdentityIds = moderation.identitySet(') && source.includes('talkless.user?.phoneNumber') && source.includes('botLid') && source.includes('moderation.botState') && fs.readFileSync('helper/group-moderation.js', 'utf8').includes('participant.admin === "superadmin"')],
    ['all group messages use cached metadata for moderation checks', source.includes('const needsGroupMetadata = isGroup;') && source.includes('groupContextCommands.includes(command)')],
    ['LID-only sudo sender resolves to stored real phone number', source.includes('senderJids.filter((value) => /@(?:hosted\\.)?lid$/i.test(value))') && source.includes('const phoneNumber = normalizeJid(phoneJid)') && source.includes('senderIds.push(phoneNumber)')],
    ['kick refuses admin targets and reports skipped admins', fs.readFileSync('helper/group-admin.js', 'utf8').includes('is an admin — demote first') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('Skipped:') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('findMember(ctx, jid)')],
    ['group WhatsApp APIs', fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupParticipantsUpdate') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupSettingUpdate') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('groupInviteCode') && source.includes('groupParticipantsUpdate: (...params) => talkless.groupParticipantsUpdate(...params)')],
    ['tagall emoji rotation', fs.readFileSync('helper/group-admin.js', 'utf8').includes('["🌝", "🌚", "🥺", "😫", "🤸", "🤾"]') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('TAGALL_EMOJIS')],
    ["new group commands load admin metadata", ["groupinfo", "members", "admins", "groupadmins", "tagadmins", "pin", "unpin", "antiforward"].every((name) => source.includes(`"${name}"`))],
    ["tagadmins permission guard", fs.readFileSync('helper/group-admin.js', 'utf8').includes('tagadmins: tagAdmins') && fs.readFileSync('helper/group-admin.js', 'utf8').includes('Admins only — I checked the group\'s current admin list')],
    ['retired social download commands removed', !commandSource.includes('add(["twitter", "x"]') && !commandSource.includes('add(["pinterest", "pin"]') && !commandSource.includes('video2')],
    ['actionable social download errors', commandSource.includes('const explainDownloadFailure') && commandSource.includes('🔒 I couldn\'t access that ${platform} post') && commandSource.includes('🔗 That doesn\'t look like a supported ${platform} link') && commandSource.includes('⏳ The ${platform} download service is busy') && !commandSource.includes('Download failed. Check that the link is public and try again.')],
    ['WhatsApp menu matches supplied stylized layout', menuHasOneCommandPerLine && renderedWhatsAppMenu.includes('┏▣ ✦ 𝐓𝐀𝐋𝐊𝐋𝐄𝐒𝐒 𝐗𝐌𝐃 ✦') && renderedWhatsAppMenu.includes('┃ 🟢 𝐎𝐍𝐋𝐈𝐍𝐄 • 𝐏𝐔𝐁𝐋𝐈𝐂') && ['𝐆𝐄𝐍𝐄𝐑𝐀𝐋', '𝐆𝐀𝐌𝐄𝐒', '𝐔𝐓𝐈𝐋𝐈𝐓𝐈𝐄𝐒', '𝐀𝐈 𝐂𝐇𝐀𝐓 & 𝐓𝐄𝐗𝐓', '𝐎𝐖𝐍𝐄𝐑', '𝐆𝐑𝐎𝐔𝐏'].every(section => renderedWhatsAppMenu.includes(`┏▣ ✦ ${section} ✦`)) && ['┃ ✦ generate-song', '┃ ✦ autoreactstatus', '┃ ✦ antimentiongroup'].every(command => renderedWhatsAppMenu.includes(command))],
    ['Owner section is near the top of the menu', renderedWhatsAppMenu.indexOf('┏▣ ✦ 𝐆𝐄𝐍𝐄𝐑𝐀𝐋 ✦') < renderedWhatsAppMenu.indexOf('┏▣ ✦ 𝐎𝐖𝐍𝐄𝐑 ✦') && renderedWhatsAppMenu.indexOf('┏▣ ✦ 𝐎𝐖𝐍𝐄𝐑 ✦') < renderedWhatsAppMenu.indexOf('┏▣ ✦ 𝐆𝐀𝐌𝐄𝐒 ✦')],
    ['pin, unpin, anti-forward and anti-group-mention are in the menu', ['pin', 'unpin', 'antiforward', 'antimentiongroup'].every(name => renderedWhatsAppMenu.includes(`┃ ✦ ${name}`))],
    ['uptime reply hides paired-session phone number', commandSource.slice(commandSource.indexOf('add(["alive", "runtime", "uptime"]'), commandSource.indexOf('add("owner"')).includes('*Uptime:*') && !commandSource.slice(commandSource.indexOf('add(["alive", "runtime", "uptime"]'), commandSource.indexOf('add("owner"')).includes('botPhoneNum')],
    ['menu has native-flow Ping and Uptime buttons', commandSource.includes('{ id: `${ctx.prefix || "."}ping`, text: "🏓 PING" }') && commandSource.includes('{ id: `${ctx.prefix || "."}uptime`, text: "⏱️ UPTIME" }') && commandSource.includes('sendInteractiveMessage(talkless, sender') && !commandSource.includes('Choose a quick status check')],
    ['Baileys pinned to current release and Node-compatible', JSON.parse(packageSource).dependencies['@whiskeysockets/baileys'] === '7.0.0-rc14' && JSON.parse(packageSource).engines.node === '>=20.19.0'],
    ['native-flow quick-reply payload builder', fs.readFileSync('helper/interactive-buttons.js', 'utf8').includes('nativeFlowMessage') && fs.readFileSync('helper/interactive-buttons.js', 'utf8').includes('tag: "native_flow"') && fs.readFileSync('helper/interactive-buttons.js', 'utf8').includes('buttonParamsJson')]
  ];
  timingChecks.forEach(([label, exists]) => {
    console.log(`${exists ? '✅' : '❌'} ${label}`);
    if (!exists) allPassed = false;
  });
} catch (err) {
  console.log(`❌ Repaired command checks failed: ${err.message}`);
  allPassed = false;
}

console.log('\n══════════════════════');

if (allPassed) {
  console.log('✅ TALKLESS XMD SYSTEM VERIFIED');
  console.log('══════════════════════');
  console.log('');
  console.log('👑 TALKLESS XMD');
  console.log('⚡ Premium WhatsApp x Telegram Bot');
  console.log('🌑 Dark Edition');
  console.log('🚀 Status: READY');
  console.log('');
  console.log('Start with: npm start');
  console.log('');
} else {
  console.log('❌ TALKLESS XMD VALIDATION FAILED');
  console.log('══════════════════════');
  console.log('');
  console.log('⚠️ Fix the errors above and try again.');
  console.log('');
}

process.exitCode = allPassed ? 0 : 1;
