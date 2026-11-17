/**
 * Shared concise WhatsApp reply styling for TALKLESS XMD.
 * Ordinary replies are wrapped into readable short lines; menus and
 * copyable backtick content remain untouched.
 */
const BRAND = "𝐓𝐀𝐋𝐊𝐋𝐄𝐒𝐒 𝐗𝐌𝐃";
const LEADING_EMOJI = /^\p{Extended_Pictographic}/u;
const MAX_STYLED = 1500;
const MAX_LINE = 52;
const frame = (lines, title = BRAND) =>
  [`╭━〔 ${title} 〕`, ...lines.map((line) => (line.trim() ? `│ ${line}` : "│")), "╰━━━━━━━━━━━━━━━✦"].join("\n");

function wrapLine(line, width = MAX_LINE) {
  const words = String(line).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) current = word;
    else if (current.length + 1 + word.length <= width) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function smart(text, { title } = {}) {
  const raw = String(text ?? "");
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (/^[┏╭┃│]/.test(trimmed)) return raw;
  if (trimmed.includes("`")) return raw;

  const lines = trimmed.split("\n").flatMap((line) => wrapLine(line));
  const wrapped = lines.join("\n");
  if (wrapped.length <= MAX_STYLED && (LEADING_EMOJI.test(trimmed) || lines.length <= 4)) {
    return frame(lines, title);
  }
  return wrapped;
}

/** card({ title, rows: [[label, value], "plain line"], note }) */
function card({ title = "", rows = [], note = "" } = {}) {
  const lines = [];
  if (title) lines.push(`*${title}*`, "");
  for (const row of rows) {
    if (Array.isArray(row)) lines.push(...wrapLine(`➤ *${row[0]}:* ${row[1]}`));
    else lines.push(...wrapLine(String(row)));
  }
  if (note) lines.push("", ...wrapLine(`_${note}_`));
  return frame(lines);
}

/** Styles text sent through ctx.talkless.sendMessage; plain: true opts out. */
function styledContext(ctx) {
  if (!ctx?.talkless) return ctx;
  const talkless = new Proxy(ctx.talkless, {
    get(target, prop) {
      if (prop === "sendMessage") {
        return (jid, content, options) => {
          if (content && typeof content === "object" && "plain" in content) {
            const { plain, ...rest } = content;
            return target.sendMessage(jid, rest, options);
          }
          const next = content && typeof content.text === "string" && !content.contextInfo
            ? { ...content, text: smart(content.text) }
            : content;
          return target.sendMessage(jid, next, options);
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  return { ...ctx, talkless };
}

module.exports = { smart, card, frame, styledContext, BRAND };
