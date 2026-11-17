// ============================================================
//   helper/logger.js  –  console output for TALKLESS XMD
// ------------------------------------------------------------
//   Console styling ported from TALKLESS ULTRA (helper/logger.js):
//     * colour is FORCED (chalk.level = 3) — a panel/VPS console is
//       not a TTY, so chalk would otherwise strip every escape code
//       and the output looked plain
//     * lolcatjs is used byte-for-byte when it happens to be
//       installed; otherwise the same rainbow is drawn with chalk
//     * every line carries a blue-bold [ TALKLESS XMD ] tag
//     * the startup art and box are drawn in rainbow
// ============================================================
'use strict';

process.env.FORCE_COLOR = process.env.FORCE_COLOR || '3';

const chalk = require('chalk');
const moment = require('moment-timezone');

try { chalk.level = 3; } catch (_) { /* older chalk */ }

const lolcat = (() => {
  try { return require('lolcatjs'); } catch { return null; }
})();

const BRAND = process.env.BOT_BRAND || 'TALKLESS XMD';
const VERSION = process.env.BOT_VERSION || '2.3.0';

/* ── palette ─────────────────────────────────────────────────── */

const colors = {
  brand: chalk.hex('#0066FF'),
  telegram: chalk.hex('#0088cc'),
  whatsapp: chalk.hex('#25D366'),
  system: chalk.hex('#FFA500'),
  error: chalk.hex('#FF0000'),
  success: chalk.hex('#00FF00'),
  user: chalk.hex('#FFD700'),
  command: chalk.hex('#FF00FF'),
  group: chalk.hex('#00CED1'),
  dm: chalk.hex('#FF69B4'),
  rainbow: chalk.hex('#00A2FF')
};

/* ── rainbow ─────────────────────────────────────────────────── */

function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60)       { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else              { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

// Cycles a full hue roughly every 70 characters and shifts a little on each
// banner, so consecutive blocks are coloured differently.
let phase = 0;
function rainbow(text) {
  let out = '';
  let colourIndex = phase;
  for (const ch of String(text)) {
    if (ch === '\n') { out += ch; continue; }
    const rgb = hsvToRgb((colourIndex * 5.1 + phase * 37) % 360, 1, 1);
    out += chalk.rgb(rgb[0], rgb[1], rgb[2])(ch);
    colourIndex += 1;
  }
  phase += 11;
  return out;
}

/** Rainbow through lolcatjs when available, otherwise through chalk. */
function rainbowPrint(text) {
  if (lolcat && typeof lolcat.fromString === 'function') {
    try { lolcat.fromString(String(text)); return; } catch { /* fall through */ }
  }
  console.log(rainbow(text));
}

/* ── tagged lines ────────────────────────────────────────────── */

const getTime = () => moment.tz('Africa/Nairobi').format('HH:mm:ss');
const tag = () => chalk.blue.bold(`[ ${BRAND} ]`);

const logRainbow = (text) => {
  if (String(text).includes('\n')) rainbowPrint(text);
  else console.log(rainbow(text));
};

const logInfo = (message) => console.log(`${tag()} ${colors.system(`[INFO] ${message}`)}`);
const logSuccess = (message) => console.log(`${tag()} ${colors.success(`[OK]   ${message}`)}`);
const logWarn = (message) => console.error(`${tag()} ${chalk.yellow(`[WARN] ${message}`)}`);
const logError = (message) => console.error(`${tag()} ${colors.error(`[ERR]  ${message}`)}`);

/* ── message boxes ───────────────────────────────────────────── */

const WIDTH = 59;
const bar = (color, char) => color(char.repeat(WIDTH));

/** Word-aware wrap; falls back to a hard split for very long tokens. */
function wrapText(text, width = 55) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/)) {
      if (!word) continue;
      while (word.length > width) {
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!line) { line = word; continue; }
      if ((line + ' ' + word).length <= width) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

const printMessage = (message) => {
  wrapText(message).forEach((line, i) => {
    console.log(i === 0 ? `  ${chalk.bold('Message: ')}${chalk.white(line)}` : `           ${chalk.white(line)}`);
  });
};

const boxHeader = (color, title) => {
  console.log('\n' + bar(color, '═'));
  console.log(rainbow(title));
  console.log(bar(color, '─'));
};

const boxFooter = (color) => console.log(bar(color, '═') + '\n');

const logTelegram = (data) => {
  const { userId, username, firstName, action = '', message, messageType = 'text' } = data;
  const c = colors.telegram;

  boxHeader(c, `  TELEGRAM  •  ${String(messageType).toUpperCase()}  •  ${getTime()}  `);
  console.log(`  ${chalk.bold('User: ')}${colors.user(`${firstName} (@${username || 'none'})`)}`);
  console.log(`  ${chalk.bold('User ID: ')}${chalk.yellow(userId)}`);
  console.log(`  ${chalk.bold('Action: ')}${String(action).toLowerCase().includes('group') ? colors.group(action) : colors.dm(action)}`);
  console.log(`  ${chalk.bold('Time: ')}${chalk.cyan(getTime())}`);
  console.log(bar(c, '─'));

  if (message) printMessage(message);

  boxFooter(c);
};

const logWhatsApp = (data) => {
  const { sender, senderName, chatType = 'text', chatName, command, message, isGroup, isOwner, isPaid } = data;
  const c = colors.whatsapp;

  boxHeader(c, `  WHATSAPP  •  ${String(chatType).toUpperCase()}  •  ${getTime()}  `);
  console.log(`  ${chalk.bold('User: ')}${colors.user(senderName || String(sender).split('@')[0])}`);
  console.log(`  ${chalk.bold('From: ')}${isGroup ? colors.group(chatName) : colors.dm('Direct Message')}`);
  console.log(`  ${chalk.bold('Command: ')}${command ? colors.command(command) : chalk.gray('none')}`);
  console.log(`  ${chalk.bold('Role: ')}${isOwner ? chalk.red('Owner') : isPaid ? chalk.yellow('Paid') : chalk.white('User')}`);
  console.log(bar(c, '─'));

  if (message) printMessage(message);

  boxFooter(c);
};

const logSystem = (message, type = 'info') => {
  const paint = type === 'error' ? colors.error : type === 'success' ? colors.success : colors.system;
  const icon = type === 'error' ? '❌' : type === 'success' ? '✅' : '📡';
  console.log(`${tag()} ${paint(`${icon} [${getTime()}] ${message}`)}`);
};

/* ── startup banner (rainbow) ─────────────────────────────────── */

const ART = `
 ████████╗ █████╗ ██╗     ██╗  ██╗██╗     ███████╗███████╗███████╗
 ╚══██╔══╝██╔══██╗██║     ██║ ██╔╝██║     ██╔════╝██╔════╝██╔════╝
    ██║   ███████║██║     █████╔╝ ██║     █████╗  ███████╗███████╗
    ██║   ██╔══██║██║     ██╔═██╗ ██║     ██╔══╝  ╚════██║╚════██║
    ██║   ██║  ██║███████╗██║  ██╗███████╗███████╗███████║███████║
    ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝╚══════╝╚══════╝╚══════╝

 ███╗   ███╗██╗███╗   ██╗██╗   ██████╗  ██████╗ ████████╗
 ████╗ ████║██║████╗  ██║██║   ██╔══██╗██╔═══██╗╚══██╔══╝
 ██╔████╔██║██║██╔██╗ ██║██║   ██████╔╝██║   ██║   ██║
 ██║╚██╔╝██║██║██║╚██╗██║██║   ██╔══██╗██║   ██║   ██║
 ██║ ╚═╝ ██║██║██║ ╚████║██║   ██████╔╝╚██████╔╝   ██║
 ╚═╝     ╚═╝╚═╝╚═╝  ╚═══╝╚═╝   ╚═════╝  ╚═════╝    ╚═╝
`;

/**
 * @param {{telegram?: boolean, website?: boolean}} [modes]
 *   Which entry points are configured; the banner reports them instead of
 *   always claiming everything is online.
 */
const logBanner = (modes = {}) => {
  console.clear();
  rainbowPrint(ART);

  const BOX = 46;
  const row = (plain, colored) =>
    chalk.blue('║') + ' ' + colored + ' '.repeat(Math.max(0, BOX - 1 - plain.length)) + chalk.blue('║');

  const telegramState = modes.telegram === undefined ? 'ONLINE' : modes.telegram ? 'ONLINE' : 'OFF (no token)';
  const websiteState = modes.website === undefined ? 'ONLINE' : modes.website ? 'ONLINE' : 'OFF (no database)';

  console.log(rainbow('╔' + '═'.repeat(BOX) + '╗'));
  console.log(row(`👑 ${BRAND} 👑`, chalk.white.bold(`👑 ${BRAND} 👑`)));
  console.log(rainbow('╠' + '═'.repeat(BOX) + '╣'));
  console.log(row(`Version : ${VERSION} Dark Edition`, chalk.white('Version : ') + chalk.cyan(`${VERSION} Dark Edition`)));
  console.log(row('Mode    : Premium System', chalk.white('Mode    : ') + chalk.cyan('Premium System')));
  console.log(row(`Telegram: ${telegramState}`,
    chalk.white('Telegram: ') + (modes.telegram === false ? chalk.yellow(telegramState) : chalk.green(telegramState))));
  console.log(row(`Website : ${websiteState}`,
    chalk.white('Website : ') + (modes.website === false ? chalk.yellow(websiteState) : chalk.green(websiteState))));
  console.log(row('Status  : ONLINE', chalk.white('Status  : ') + chalk.green('ONLINE')));
  console.log(rainbow('╚' + '═'.repeat(BOX) + '╝'));
  console.log('');
};

module.exports = {
  BRAND,
  VERSION,
  colors,
  rainbow,
  rainbowPrint,
  logRainbow,
  logTelegram,
  logWhatsApp,
  logSystem,
  logInfo,
  logSuccess,
  logWarn,
  logError,
  logBanner,
  getTime
};
