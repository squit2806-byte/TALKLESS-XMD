/**
 * Regression tests for the added command packs.
 * Runs only local/offline handlers; network commands are smoke-checked for
 * registration instead of being executed.
 *
 * Run with: npm run test:pack
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const sharp = require("sharp");
const commands = require("./talkless");
const groupAdmin = require("./helper/group-admin");

const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "tlx-session-"));
const sessionFile = (name) => path.join(sessionDir, name);
const loadJSON = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};
const saveJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));

const sharedGroupSettings = {};

const makeCtx = (over = {}) => {
  const out = { replies: [], sent: [] };
  const groupSettings = sharedGroupSettings;
  const ctx = {
    talkless: {
      sendMessage: async (chat, payload) => { out.sent.push([chat, payload]); return payload; },
      sendPresenceUpdate: async () => {},
      groupFetchAllParticipating: async () => ({}),
      groupMetadata: async () => ({ subject: "Test group", participants: [], desc: "" })
    },
    m: { key: { id: "M1" } },
    sender: "120363000000000000@g.us",
    msgSender: "254700111222@s.whatsapp.net",
    botPhoneNum: "254700000000",
    botName: "TALKLESS XMD",
    prefix: ".",
    isGroup: true,
    isOwner: true,
    isSudo: false,
    isAdmin: true,
    isBotAdmin: true,
    botRole: "admin",
    participants: [
      { id: "254700111222@s.whatsapp.net", admin: null },
      { id: "254700333444@s.whatsapp.net", admin: "admin" }
    ],
    args: [],
    text: "",
    contextInfo: {},
    sessionFile,
    loadJSON,
    saveJSON,
    getToggle: () => ({ enabled: false }),
    setToggle: () => {},
    getGroupSettings: () => groupSettings,
    setGroupSetting: (chat, key, value) => { groupSettings[key] = value; },
    getWarnLimit: () => 3,
    talklessreply: async (text) => { out.replies.push(text); return text; },
    getMediaBuffer: async () => sharp({ create: { width: 64, height: 64, channels: 3, background: "#3366ff" } }).png().toBuffer(),
    ...over
  };
  return { ctx, out, groupSettings };
};

const run = async (name, yes = {}) => {
  const { ctx, out, groupSettings } = makeCtx(yes);
  await commands.run(name, ctx);
  return { out, groupSettings };
};

(async () => {
  // ── registration ──────────────────────────────────────────────────────
  const names = commands.names();
  assert.ok(names.length > 350, `expected a large command set, got ${names.length}`);
  const expected = [
    "anticall", "anticallmsg", "alwaysonline", "autoread", "readreceipts", "stealth",
    "broadcast", "mygroups", "creategc", "newsletter", "tostatus", "setbotpp", "delpp",
    "disable", "enable", "welcome", "setwelcome", "goodbye", "setgoodbye", "groupstats",
    "vcf", "demoteall", "approve", "reject", "inviteinfo", "antiaudio", "antigif", "antivideo",
    "anticontact", "antispam", "antibadword", "antiall", "antibody", "antikickall", "antiforeign",
    "setcountry", "addbadword", "delbadword", "badwords", "checkwa", "lid", "myactivity",
    "attp", "circlesticker", "crop", "setmenuimage", "addnote", "mynotes", "delnote", "note-remind",
    "lyrics", "soundcloud", "twitter", "snapchat", "trim", "togif", "tovideo", "ptv",
    "waifu", "neko", "husby", "kiss", "hug", "slap", "bible", "biblelist", "biblerandom",
    "quran", "ayah", "quranrandom", "tourl", "shorturl", "getdevice", "npmstalk", "gitstalk",
    "repo", "wachannel", "flirt", "insult", "paranoia", "wyr", "gayrate", "wasted", "quotes",
    "getjid", "getsession", "resetbot", "settimezone", "setownername"
  ];
  const missing = expected.filter((name) => !names.includes(name));
  assert.deepStrictEqual(missing, [], `missing commands: ${missing.join(", ")}`);

  // ── menu exposes the new sections ─────────────────────────────────────
  const menu = commands.buildMenu({ prefix: ".", sessionFile, loadJSON });
  for (const section of ["𝐀𝐍𝐈𝐌𝐄", "𝐑𝐄𝐀𝐂𝐓𝐈𝐎𝐍𝐒", "𝐑𝐄𝐋𝐈𝐆𝐈𝐎𝐍", "𝐍𝐎𝐓𝐄𝐒", "𝐓𝐎𝐎𝐋𝐒", "𝐂𝐎𝐍𝐕𝐄𝐑𝐓", "𝐅𝐔𝐍"]) {
    assert.ok(menu.includes(`┏▣ ✦ ${section} ✦`), `menu is missing the ${section} section`);
  }
  for (const command of ["anticall", "welcome", "attp", "lyrics", "bible", "addnote", "kiss", "waifu"]) {
    assert.ok(menu.includes(`┃ ✦ ${command}`), `menu is missing ${command}`);
  }

  // ── owner switches persist per session ────────────────────────────────
  let { out } = await run("anticall", { args: ["off"] });
  assert.strictEqual(loadJSON(sessionFile("anticall.json"), {}).enabled, false);
  assert.match(out.replies[0], /Anti-call\* is now \*OFF/);
  ({ out } = await run("anticall"));
  assert.match(out.replies[0], /Anti-call\* is \*OFF/);
  ({ out } = await run("anticall", { args: ["on"] }));
  assert.strictEqual(loadJSON(sessionFile("anticall.json"), {}).enabled, true);

  ({ out } = await run("anticallmsg", { text: "Please text me instead" }));
  assert.strictEqual(loadJSON(sessionFile("anticall.json"), {}).message, "Please text me instead");
  assert.match(out.replies[0], /Please text me instead/);
  ({ out } = await run("anticallmsg", { text: "off" }));
  assert.strictEqual(loadJSON(sessionFile("anticall.json"), {}).message, "");

  await run("alwaysonline", { args: ["on"] });
  assert.strictEqual(loadJSON(sessionFile("alwaysonline.json"), {}).enabled, true);
  await run("autoread", { args: ["on"] });
  assert.strictEqual(loadJSON(sessionFile("autoread.json"), {}).enabled, true);
  await run("stealth", { args: ["on"] });
  assert.strictEqual(loadJSON(sessionFile("stealth.json"), {}).enabled, true);
  assert.strictEqual(loadJSON(sessionFile("autoread.json"), {}).enabled, false);
  assert.strictEqual(loadJSON(sessionFile("alwaysonline.json"), {}).enabled, false);

  // ── enable / disable ──────────────────────────────────────────────────
  await run("disable", { args: ["play"] });
  assert.deepStrictEqual(loadJSON(sessionFile("disabled.json"), []), ["play"]);
  await run("enable", { args: ["play"] });
  assert.deepStrictEqual(loadJSON(sessionFile("disabled.json"), []), []);

  // ── welcome / goodbye text ────────────────────────────────────────────
  const greeting = await run("setwelcome", { text: "Hi @{number}, welcome to {group}!" });
  assert.strictEqual(greeting.groupSettings.welcome, true);
  assert.strictEqual(greeting.groupSettings.welcometext, "Hi @{number}, welcome to {group}!");
  const bye = await run("setgoodbye", { args: ["off"] });
  assert.strictEqual(bye.groupSettings.goodbye, false);

  // ── new anti modes ────────────────────────────────────────────────────
  let anti = await run("antiaudio", { args: ["warn"] });
  assert.strictEqual(anti.groupSettings.antiaudio, "warn");
  anti = await run("antiall", { args: ["kick"] });
  assert.strictEqual(anti.groupSettings.antimentiongroup, "kick", "antiall shares the group-mention setting");
  anti = await run("antiforeign", { args: ["on"] });
  assert.match(anti.out.replies[0], /setcountry/, "antiforeign needs a country prefix first");
  await run("setcountry", { text: "254" });
  anti = await run("antiforeign", { args: ["on"] });
  assert.strictEqual(anti.groupSettings.antiforeign, true);

  anti = await run("addbadword", { text: "scam" });
  assert.strictEqual(anti.out.replies[0].includes("scam"), true);
  const banned = loadJSON(sessionFile("badwords.json"), {});
  assert.deepStrictEqual(banned["120363000000000000@g.us"], ["scam"]);
  ({ out } = await run("badwords"));
  assert.match(out.replies[0], /scam/);

  // ── notes ─────────────────────────────────────────────────────────────
  await run("addnote", { text: "shopping | milk, eggs" });
  const notes = loadJSON(sessionFile("notes.json"), {});
  assert.strictEqual(notes.shopping.text, "milk, eggs");
  ({ out } = await run("mynotes", { text: "shopping" }));
  assert.match(out.replies[0], /milk, eggs/);
  ({ out } = await run("mynotes"));
  assert.match(out.replies[0], /NOTES/);
  await run("delnote", { text: "shopping" });
  assert.deepStrictEqual(loadJSON(sessionFile("notes.json"), {}), {});

  // ── sticker tools produce real webp payloads ─────────────────────────
  ({ out } = await run("attp", { text: "TALKLESS" }));
  const sticker = out.sent[0]?.[1]?.sticker;
  assert.ok(Buffer.isBuffer(sticker) && sticker.length > 1000, "attp must return a sticker buffer");
  assert.strictEqual(sticker.slice(8, 12).toString(), "WEBP", "attp output must be webp");
  ({ out } = await run("crop"));
  assert.ok(Buffer.isBuffer(out.sent[0]?.[1]?.sticker), "crop must return a sticker buffer");
  ({ out } = await run("circlesticker"));
  assert.ok(Buffer.isBuffer(out.sent[0]?.[1]?.sticker), "circlesticker must return a sticker buffer");

  // ── diagnostics ───────────────────────────────────────────────────────
  ({ out } = await run("getdevice"));
  assert.match(out.replies[0], /HOST/);
  ({ out } = await run("getsession"));
  assert.match(out.replies[0], /\+254700000000/);
  ({ out } = await run("lid"));
  assert.match(out.replies[0], /254700111222/);
  ({ out } = await run("myactivity"));
  assert.match(out.replies[0], /activity|No commands/);
  ({ out } = await run("groupstats"));
  assert.match(out.replies[0], /Members/);
  ({ out } = await run("settimezone", { text: "Africa/Nairobi" }));
  assert.match(out.replies[0], /Africa\/Nairobi/);
  assert.strictEqual(loadJSON(sessionFile("timezone.json"), {}).value, "Africa/Nairobi");

  // ── owner-only guards ─────────────────────────────────────────────────
  ({ out } = await run("broadcast", { text: "hi", isOwner: false, isSudo: false }));
  assert.match(out.replies[0], /Only this session's owner/);
  assert.strictEqual(out.sent.length, 0);

  // ── channel reactions are unconditional, anticall is wired ────────────
  const wa = fs.readFileSync("whatsapp.js", "utf8");
  assert.ok(wa.includes('jid.endsWith("@newsletter")'), "react to any channel post");
  assert.ok(!wa.includes("if (sessionSettings.enabled === false) return;"), "channel reactions must not have an off gate");
  assert.ok(wa.includes("setupCallGuard(conn, phoneNumber)"), "call guard is registered");
  assert.ok(wa.includes("setupPresenceLoop(conn, phoneNumber)"), "presence loop is registered");
  assert.ok(wa.includes('conn.ev.on("call"'), "call events are handled");
  assert.ok(wa.includes("groupSettings.welcome === true"), "welcome is sent from the participants handler");

  // ── aliases resolve to the same handler ───────────────────────────────
  assert.strictEqual(commands.run.length > 0, true);
  assert.ok(groupAdmin.has("setmaxwarn"), "setmaxwarn alias is registered");
  assert.ok(groupAdmin.has("setgname") && groupAdmin.has("grouplink") && groupAdmin.has("staff"));

  console.log("command pack behaviour: all passed");
  fs.rmSync(sessionDir, { recursive: true, force: true });
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
