# TALKLESS XMD

Telegram + WhatsApp bot project.

## Setup

1. Install Node.js 20.19+ and run `npm ci`.
2. Copy `.env.example` to `.env`.
3. Provide **at least one** entry point:
   - `TELEGRAM_BOT_TOKEN` — Telegram control (`/pair`, `/session`, `/webstatus`, announcements).
   - `NEON_DATABASE_URL` — website pairing over Neon. Apply `schema-talkless.sql` in the Neon SQL editor once.
4. Start with `npm start`.

Either one is enough. A Telegram token alone runs the bot with website pairing reported as `OFF (no database)`; a database alone runs it in website-only mode with Telegram reported as `OFF (no token)` — every Telegram handler is still registered but nothing is polled and sends are no-ops. With neither, the bot prints what is missing and exits with code 1.

Do not share `.env` or `database/sessions/` credentials. A Telegram token was exposed in an earlier uploaded copy; revoke it with BotFather and use a fresh token.

## Behavior changes

- Branding and owner details use TALKLESS XMD, the specified WhatsApp number and Telegram account.
- Retired brand aliases are not registered as commands or conversational triggers.
- WhatsApp preferences, custom owners, sticker mappings and anti-delete delivery are scoped to the active paired session.
- Every paired WhatsApp session reacts to **every** channel post it receives (`@newsletter`), plus the channel(s) in `TALKLESS_CHANNEL_JID` and any channel the session follows. Reactions are unconditional: there is no per-session off switch. Live posts are handled immediately and a two-minute history poll is the fallback.
- Private mode accepts commands only from that session's linked WhatsApp account and its own `sudo.json` entries; public mode opens ordinary commands to everyone while owner-only controls remain protected.
- New pairs do not automatically join groups/channels. Status auto-view and auto-like are enabled per session by default; the paired-session owner can turn either off.
- Social downloads include TikTok, Instagram, Facebook and Mediafire (plus the generic video command), with concise, cause-specific replies instead of a generic failure message. Mediafire downloads validate links and are capped at 60 MB. The WhatsApp menu follows the supplied seven-section stylized layout, lists each command on its own arrow-prefixed line, and keeps separate tappable PING and UPTIME buttons.
- Telegram `/menu` and `/help` use concise command-per-line sections, short profile/session/status replies, and separate Ping/Uptime buttons. The Telegram command picker includes the active owner and session controls.
- The WhatsApp linked-device online greeting in the paired chat has been removed; Telegram pairing notifications remain.
- Telegram announcements are opt-in with `/subscribe` and `/unsubscribe`. Owner `/broadcast <message>` previews the exact outgoing text and recipient count; sending requires `/broadcast_confirm <code>` within 10 minutes. `/broadcast_cancel <code>` cancels. Only opted-in private-chat users receive announcements.
- `.owner` sends a vCard contact card and a direct message button. Ping/status replies are compact; `.autoviewstatus` and `.autoreactstatus` are owner-controlled per paired session and default ON. Auto-view marks incoming statuses read; auto-reactions rotate through a configurable emoji list. Explicit owner OFF settings are preserved.
- Sticker tools include `.sticker2`, `.cropsticker`, and `.stickerinfo`; `.take tokens` embeds `tokens` as the sticker pack name, and `.take Pack Name | Author` sets both pack and author metadata.
- The `.logo`, `.textpro`, and `.namelogo` commands create a TALKLESS XMD text image in neon, fire, gold, pink, or matrix style using the existing Sharp dependency.
- Channel reactions are **always on** for every paired session: any post received from a `@newsletter` channel is reacted to automatically, and a slow history poll covers channels the session follows. There is no per-session off switch.
- Incoming calls are rejected by default (`anticall`), optionally with a text reply (`anticallmsg`), and the paired account is notified.
- Two command packs add the families that were missing from this build (`helper/pack-core.js`, `helper/pack-media.js`), bringing the registry to 435 commands: call/presence switches (`anticall`, `anticallmsg`, `alwaysonline`, `autoread`, `readreceipts`, `stealth`, `pinger`), owner tools (`broadcast`, `mygroups`, `creategc`, `newsletter`, `channelstatus`, `tostatus`, `setbotpp`, `delpp`, `getsession`, `resetbot`, `shutdown`, `disable`/`enable`, `settimezone`, `setownername`, `setownernumber`), group extras (`welcome`/`goodbye` with editable text, `groupstats`, `vcf`, `demoteall`, `approve`/`reject`, `inviteinfo`, `antiaudio`, `antigif`, `antivideo`, `anticontact`, `antispam`, `antibadword`, `antiall`, `antiforeign` + `setcountry`, `antikickall`, `addbadword`/`delbadword`), notes (`addnote`, `mynotes`, `delnote`, `note-remind`), anime & 60 reaction GIFs (nekos.best), `lyrics`, `soundcloud`, `twitter`/`x`, `snapchat`, `pinterest`, `trim`, `togif`, `tovideo`, `ptv`, `google`, `bible`/`quran` lookups, `tourl`/`uguu`, `shorturl`, `getdevice`, `npmstalk`, `gitstalk`, `repo`, `wachannel`, `checkwa`, `lid`, `myactivity`, `attp`, `circlesticker`, `crop`, 24 new procedural logo styles with `logomenu`, and fun commands (`flirt`, `insult`, `paranoia`, `wyr`, `gayrate`, `wasted`, `quotes`, …).

- Group tools include read-only `groupinfo`, `members`, `admins`, and `botadmin` (shows the bot's own role and whether it can delete/remove), plus `tagadmins` (caller must be a group admin or session owner). Actions and enforcement settings that require moderation rights verify the bot's current admin status before activation or execution; the bot re-reads the live group list once before refusing a moderation action.
- Run `npm run test:channel-reaction`, `npm run test:group-admin`, `npm run test:moderation` and `npm run test:pack` for focused regression checks of channel reactions, group command permissions/actions and the antilink/anti-mention engine.
- `poll`, `botinfo`, owner-only `getsettings`, AI writing helpers (`explain`, `summarize`, `rewrite`, `essay`, `poem`, `caption`, `tweet`, `email`), `define`, `weather`, `groupinfo`, and `members` are registered from `helper/additional-commands.js`. Existing `ping`, `uptime`, chat/story/translate, and common utility commands remain available.
- The sanitized distribution archive omits `.env`, linked WhatsApp credentials, pairing records, and session settings; link accounts again after deployment. The working project data is not included in the archive.
- Baileys is pinned to the current official `7.0.0-rc14` release. The bot sends native-flow quick replies through Baileys v7’s protobuf/relay path rather than the removed legacy `templateButtons` payload; this covers the menu, owner contact action and Tetris controls. Node.js 20.19+ is required for this CommonJS project to load the ESM-only Baileys release.
- Command reactions now show `👣` while a command runs, `✅` when dispatch completes, and `❌` if dispatch throws.

## Session IDs, Neon website pairing and the constant code

Ported from TALKLESS ULTRA; the Neon connection layer is copied unchanged (same
`NEON_DATABASE_URL` handling, IPv4-first DNS fix, TLS pool options, table names
and queries), so both bots can share one pairing website and one database.

- `helper/sessionId.js` — session-ID parser. Accepts `TALKLESS!<base64>`, bare base64, URL-safe base64, code-fenced base64, raw `creds.json` JSON and double-encoded JSON. `/session <string>` in Telegram validates, saves `database/sessions/<phone>/creds.json`, registers the pair and connects.
- `helper/talkless-neon.js` — website pairing channel. Polls `talkless_pairing_requests` every 3s, generates the code for the requested number, writes it back, marks the row `connected` when the socket opens, mirrors live sessions into `talkless_sessions`, and also drains the `talkless_session_submissions` (pasted session) queue. A previous session folder is archived (last 3 kept) instead of deleted, so the linked device keeps working.
- `helper/web-session-import.js` — claims `talkless_session_imports` rows pasted on the website's `/session` page, writes the credentials, connects, and only reports `connected` once Baileys actually opens the socket.
- `schema-talkless.sql` — the pairing tables to create once in Neon.

Pairing code: `settings.js → pairingCode: "TALKLESS"` is requested from WhatsApp for every pairing and is always displayed in capitals, so the code shown in Telegram, WhatsApp and the website is always `TALKLESS`. If WhatsApp rejects the custom value, the bot falls back to the code WhatsApp generates rather than failing the pairing.

`/webstatus` (owner) reports whether the Neon channel is configured, reachable and which host it is talking to.

## Telegram keyboard (ported from TALKLESS ULTRA)

`/start` sends a persistent reply keyboard with coloured buttons — Telegram colours a reply-keyboard button through its `style` field (`primary` / `danger`), which is how the ULTRA build arranged them:

| Row | Buttons |
|---|---|
| 1 | 🔗 `PAIR XMD` (primary) · 🗑️ `DEL PAIR` (danger) |
| 2 | 📋 `LIST PAIRED` (primary) · 👤 `MY PROFILE` (primary) |
| 3 | 💾 `SESSION ID` (primary) · ⚙️ `MENU` (primary) |

Tapping **🔗 PAIR XMD** asks how you want to link: **📲 Pair directly** (send the number, get the code) or **🆔 Paste session ID** (paste a session from the website), plus a short 📖 how-it-works page. The chosen prompt waits 10 minutes for the next message; `/cancel` aborts. 🗑️ DEL PAIR opens a one-tap list of your own sessions. If Telegram rejects the styling fields on an older Bot API, the same layout is resent without colours instead of failing.

## Console styling

`helper/logger.js` carries the TALKLESS ULTRA console look:

- `FORCE_COLOR=3` and `chalk.level = 3`, so colour survives a panel/VPS console that is not a TTY.
- `rainbow()` — HSV-driven truecolour gradient (hue cycles ~every 70 characters, phase shifts per block). Used for the startup art, the banner box and `logRainbow()`. If `lolcatjs` happens to be installed it is used byte-for-byte like the reference build; it is not a dependency.
- `[ TALKLESS XMD ]` brand tag on every tagged line, plus `logInfo` / `logSuccess` / `logWarn` / `logError`.
- WhatsApp and Telegram message boxes keep their brand colours with a rainbow header and word-aware wrapping at 55 columns.
- The startup banner now reports which entry points are live (`Telegram: ONLINE / OFF (no token)`, `Website: ONLINE / OFF (no database)`) instead of always claiming everything is connected.

- Group commands live in `helper/group-admin.js` (dispatched from `case.js`, like the sticker commands); the old handlers in `talkless.js` / `additional-commands.js` are removed. Every command senses the sender's live admin status (and the bot's, when it must change the group) and refuses non-admins. Admin-only: `add kick promote demote mute unmute lock unlock tagall hidetag tagadmins link revoke pin unpin del setname setdesc warn resetwarn warnlimit`; owner-only: `kickall`; open to members: `groupinfo members admins botadmin warnings`. Verified group admins can run group-scoped commands directly; bot-wide switches (`mode`, `private`, `public`, `chatbot`, `antidelete`, `antiedit`, sudo/owner lists) stay with the paired session.
- **Warnings** are shared by `.warn` and every anti-* rule (`helper/group-moderation.js`). Default limit 3, set per group by an admin with `.warnlimit <1-10>`. A member is removed on the *last* warning; admins and the bot itself are never warned or removed, and counters reset when a member leaves or is removed.
- **Antilink** (`antilink`) deletes the offending message, warns the sender and removes them on the last warning — exactly 3 strikes by default. Modes: `off | delete | warn | kick` (`on` = `warn`). Link-based commands such as `play` and `tiktok` are exempt, so an admin's own downloaders keep working.
- **Antigroup mention** (`antimentiongroup`) uses the same counter and flow instead of silently deleting. Detection covers `@everyone`/`@all`/`@here`/`@group`, WhatsApp group mentions and mass mentions of at least half the member list. `antisticker`, `antiimage`, `antiforward`, `antitag` and `antitagadmin` share that engine.
- **Bot-admin sensing**: the bot resolves its own role from the live participant list (phone JID, `@lid`, device suffix, `admin`/`superadmin`) on every group message, re-checks once when a protection needs to act, and refuses to fake enforcement. `.botadmin` / `.botstatus` reports the sensed role plus whether it can delete messages and remove members; protections warn the group once when the bot lacks admin rights.

- **Image creator** (`helper/image-maker.js`, `case "image"` in `case.js`): `.image <what to draw> | <name> [--square|--wide|--tall]` (aliases `img`, `createimage`, `genimage`, `imagine`). The AI picture is made from the description and the requested name is stamped on it as a caption banner; if the AI service is unreachable a locally drawn artwork carrying the name is sent instead.
- **Owner commands** (`helper/owner-commands.js`, owner-only): `block`, `unblock`, `blocklist`, `join <invite link>`, `leave`, `setbio`, `stats`, `restart` (needs a process manager such as pm2/Docker/panel auto-restart) and `ownerhelp`.
- **Smart replies** (`helper/smart-reply.js`): short status replies that start with an emoji (✅ ❌ ⚠️ ℹ️ …) are shown in a framed TALKLESS XMD card. Raw outputs (hex, passwords, JSON, `backtick` codes, the menu) are left untouched so they stay copyable.

- **Save status** (`helper/status-saver.js`): `.savestatus` saves the latest status (image, video, voice note or text), `.savestatus <number>` the latest from one contact, `.savestatus list` shows what is available, `.savestatus <n>` saves one from the list, `.savestatus all` saves up to 10, and replying to a status with `.savestatus` saves exactly that one. Results always arrive in your own chat as real image/video/audio (a copy is kept in `database/sessions/<number>/saved-media`). Statuses are remembered for 24 h and survive restarts. `.autosavestatus on|off` forwards every new status to your chat automatically.
- **Image styles** (`PRESETS` in `helper/image-maker.js`): `.flux`, `.realistic`, `.anime`, `.3d`, `.turbo`, `.neon`, `.cyberpunk`, `.fantasy`, `.watercolor`, `.oilpainting`, `.pixelart`, `.sketch`, `.cartoon`, `.vaporwave`, `.portrait`, `.wallpaper`, `.poster` — all take `<what to draw> | <name>`; `.imagestyles` lists them. Text logos: `.neonlogo`, `.firelogo`, `.goldlogo`, `.pinklogo`, `.matrixlogo`, `.icelogo`, `.sunsetlogo`, `.royallogo`, `.glitchlogo` (`.logostyles`).
- **More commands** (`helper/extra-commands.js`): image editors (reply to an image) `blur grayscale sepia invert brighten sharpen rotate flip mirror pixelate circle`; `ttp` (text sticker), `tomp3` (video → audio), `tts` (voice note); utilities `qr shorten ssweb currency crypto wiki ip`; fun `truth dare pickupline fact ship rate dog cat meme`.

Run the group/moderation checks with `npm run test:moderation` and `npm run test:group-admin` (plus `node test.js` / `node verify_changes.js` for the wider suite).
