/**
 * Image creation for TALKLESS XMD.
 *   .image <prompt> | <name> [--wide|--tall|--square]
 * The AI picture is generated from the prompt, then the requested name is
 * placed on it as a clean caption banner. If the AI service is unreachable a
 * locally drawn artwork (still carrying the name) is delivered instead, so the
 * request never ends in a bare failure.
 */
const axios = require("axios");
const crypto = require("crypto");
const sharp = require("sharp");
const { card } = require("./smart-reply");

const SIZES = {
  square: { width: 1024, height: 1024 },
  wide: { width: 1280, height: 720 },
  tall: { width: 720, height: 1280 }
};
// Every image command in one table. `model` is the AI model asked for; `suffix` is the style
// appended to what the user typed; `shape` is the default size (--square/--wide/--tall overrides it).
const PRESETS = {
  image:       { names: ["image", "img", "createimage", "genimage", "imagine"], model: "flux", suffix: "", desc: "Create any image (default AI model)" },
  flux:        { names: ["flux", "fluxpro"], model: "flux", suffix: "highly detailed, sharp focus, professional quality", desc: "FLUX model — detailed, high quality" },
  realistic:   { names: ["realistic", "fluxrealism", "realism"], model: "flux-realism", suffix: "photorealistic, natural lighting, 8k, ultra detailed", desc: "Photorealistic pictures" },
  anime:       { names: ["anime", "fluxanime"], model: "flux-anime", suffix: "anime style, vibrant colors, detailed illustration", desc: "Anime artwork" },
  threed:      { names: ["3d", "flux3d", "render3d"], model: "flux-3d", suffix: "3D render, octane render, soft studio lighting, high detail", desc: "3D rendered look" },
  turbo:       { names: ["turbo", "fast"], model: "turbo", suffix: "", desc: "Fastest model, quick drafts" },
  neon:        { names: ["neon", "neonart"], model: "flux", suffix: "neon glowing lights, cyberpunk night, vivid magenta and cyan glow, dark background, ultra detailed", desc: "Glowing neon artwork" },
  cyberpunk:   { names: ["cyberpunk", "cyber"], model: "flux", suffix: "cyberpunk city, neon rain, futuristic, cinematic lighting, highly detailed", desc: "Cyberpunk scenes" },
  fantasy:     { names: ["fantasy", "fantasyart"], model: "flux", suffix: "epic fantasy art, magical atmosphere, dramatic lighting, intricate details", desc: "Epic fantasy art" },
  watercolor:  { names: ["watercolor", "watercolour"], model: "flux", suffix: "watercolor painting, soft washes, paper texture, delicate brush strokes", desc: "Watercolor painting" },
  oilpainting: { names: ["oilpainting", "oilpaint"], model: "flux", suffix: "oil painting, rich textures, visible brush strokes, museum quality", desc: "Oil painting" },
  pixelart:    { names: ["pixelart", "pixel"], model: "flux", suffix: "pixel art, 16-bit retro game style, crisp pixels", desc: "Retro pixel art" },
  sketch:      { names: ["sketch", "pencil"], model: "flux", suffix: "detailed pencil sketch, graphite shading, hand drawn on paper", desc: "Pencil sketch" },
  cartoon:     { names: ["cartoon", "toon"], model: "flux", suffix: "cartoon style, bold outlines, bright flat colors, fun and playful", desc: "Cartoon style" },
  vaporwave:   { names: ["vaporwave", "synthwave"], model: "flux", suffix: "vaporwave aesthetic, pink and teal gradient, retro 80s, grid sunset", desc: "Vaporwave / synthwave" },
  portrait:    { names: ["portrait", "headshot"], model: "flux-realism", suffix: "studio portrait, soft lighting, shallow depth of field, detailed face", shape: "tall", desc: "Studio portrait" },
  wallpaper:   { names: ["wallpaper", "wall"], model: "flux", suffix: "wallpaper, ultra detailed, 4k, beautiful composition", shape: "tall", desc: "Phone wallpaper (tall)" },
  poster:      { names: ["poster", "posterart"], model: "flux", suffix: "movie poster design, bold typography space, dramatic composition", shape: "tall", desc: "Poster artwork" }
};
const COMMAND_TO_PRESET = {};
for (const [key, preset] of Object.entries(PRESETS)) for (const n of preset.names) COMMAND_TO_PRESET[n] = key;
const resolvePreset = (command) => PRESETS[COMMAND_TO_PRESET[String(command || "").toLowerCase()]] || PRESETS.image;

const MAX_PROMPT = 400;
const MAX_NAME = 40;

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

/** "a red dragon | Alex --wide"  ->  { prompt, name, shape } */
function parseImageRequest(text) {
  let raw = String(text || "").trim();
  let shape = null;
  raw = raw.replace(/(?:^|\s)--(square|wide|tall)\b/gi, (_, s) => { shape = s.toLowerCase(); return " "; }).trim();
  const [promptPart = "", ...rest] = raw.split("|");
  return {
    prompt: promptPart.trim().replace(/\s+/g, " "),
    name: rest.join("|").trim().replace(/\s+/g, " "),
    shape
  };
}

async function fetchAiImage(prompt, { width, height }, model = "flux") {
  let lastError;
  // try the requested model first, then the service default with a new seed
  for (const useModel of [model, ""]) {
    const seed = crypto.randomInt(1, 1e9);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&nologo=true${useModel ? `&model=${useModel}` : ""}`;
    try {
      const response = await axios.get(url, { responseType: "arraybuffer", timeout: 45000, headers: { "User-Agent": "TALKLESS-XMD/1.0" } });
      const type = String(response.headers["content-type"] || "");
      if (!type.startsWith("image/") || response.data.length < 2000) throw new Error("not an image");
      return Buffer.from(response.data);
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

/** Local artwork used when the AI service can't be reached; deterministic from the prompt. */
async function localArtwork(prompt, { width, height }) {
  const hash = crypto.createHash("sha256").update(prompt).digest();
  const hue = (i) => Math.round((hash[i] / 255) * 360);
  let shapes = "";
  for (let i = 0; i < 18; i++) {
    const x = Math.round((hash[(i * 3) % 32] / 255) * width);
    const y = Math.round((hash[(i * 3 + 1) % 32] / 255) * height);
    const r = 40 + Math.round((hash[(i * 3 + 2) % 32] / 255) * Math.min(width, height) * 0.22);
    shapes += `<circle cx="${x}" cy="${y}" r="${r}" fill="hsl(${(hue(i) + i * 17) % 360},80%,60%)" opacity="0.22"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue(0)},65%,18%)"/><stop offset="1" stop-color="hsl(${hue(5)},70%,38%)"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** Lays the requested name (and a small brand mark) over the picture. */
async function stampName(base, name, { width, height }) {
  const resized = await sharp(base).resize(width, height, { fit: "cover" }).toBuffer();
  const bannerHeight = Math.round(height * 0.17);
  const fontSize = Math.max(28, Math.min(Math.round(bannerHeight * 0.52), Math.floor((width * 0.86) / Math.max(1, name.length * 0.6))));
  const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="0.55" stop-color="#000" stop-opacity="0.62"/><stop offset="1" stop-color="#000" stop-opacity="0.8"/></linearGradient></defs>
    <rect x="0" y="${height - bannerHeight * 1.6}" width="${width}" height="${bannerHeight * 1.6}" fill="url(#fade)"/>
    ${name ? `<text x="${width / 2}" y="${height - bannerHeight * 0.42}" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-size="${fontSize}px" font-weight="bold" fill="#fff" stroke="#000" stroke-opacity="0.5" stroke-width="3" paint-order="stroke">${esc(name)}</text>` : ""}
    <text x="${width / 2}" y="${height - 16}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${Math.max(14, Math.round(width * 0.016))}px" fill="#fff" fill-opacity="0.75">✦ TALKLESS XMD</text>
  </svg>`;
  return sharp(resized).composite([{ input: Buffer.from(overlay) }]).jpeg({ quality: 92 }).toBuffer();
}

async function createImage(request, preset = PRESETS.image) {
  const shape = request.shape || preset.shape || "square";
  const size = SIZES[shape] || SIZES.square;
  const fullPrompt = [request.prompt, preset.suffix].filter(Boolean).join(", ");
  let base; let source = "ai";
  try {
    // The exact lettering of the name is drawn by us, so the AI only gets the picture description.
    base = await fetchAiImage(fullPrompt, size, preset.model);
  } catch {
    base = await localArtwork(request.prompt, size);
    source = "local";
  }
  return { image: await stampName(base, request.name, size), source };
}

/** Shared command body for .image / .img / .createimage / .genimage / .imagine */
async function runImageCommand(ctx) {
  const request = parseImageRequest(ctx.text);
  const preset = resolvePreset(ctx.command);
  const cmd = ctx.command || "image";
  if (!request.prompt) {
    return ctx.talklessreply(
      `🎨 *${preset.desc}*\n\n` +
      `Usage: ${ctx.prefix}${cmd} <what to draw> | <name>\n` +
      `Example: ${ctx.prefix}${cmd} a lion wearing a crown | Alex\n` +
      `Sizes: --square, --wide, --tall\n` +
      `All styles: ${ctx.prefix}imagestyles`
    );
  }
  if (request.prompt.length > MAX_PROMPT) return ctx.talklessreply(`❌ Keep the description under ${MAX_PROMPT} characters.`);
  if (request.name.length > MAX_NAME) return ctx.talklessreply(`❌ Keep the name under ${MAX_NAME} characters.`);
  await ctx.talklessreply(`⏳ Creating your image${request.name ? ` for *${request.name}*` : ""}… this can take up to a minute.`);
  try {
    const { image, source } = await createImage(request, preset);
    return ctx.talkless.sendMessage(ctx.sender, {
      image,
      caption: card({
        title: "Image ready",
        rows: [["Prompt", request.prompt], ...(request.name ? [["Name", request.name]] : []), ["Style", `${(preset.names[0])} · ${preset.model}`], ["Size", request.shape || preset.shape || "square"]],
        note: source === "local" ? "AI service busy — delivered a local artwork instead" : "Created by TALKLESS XMD"
      })
    }, { quoted: ctx.m });
  } catch (error) {
    console.error("image command failed:", error?.message || error);
    return ctx.talklessreply("❌ I couldn't create that image. Try a shorter description.");
  }
}

/** Text for .imagestyles */
function styleList(prefix = ".") {
  const rows = Object.values(PRESETS).map((p) => `➤ ${prefix}${p.names[0]} — ${p.desc}`);
  return card({
    title: "Image styles",
    rows: [...rows, "", `Format: ${prefix}<style> <what to draw> | <name>`, `Text logos: ${prefix}logostyles`],
    note: "Add --wide, --tall or --square to change the size"
  });
}

module.exports = { PRESETS, resolvePreset, styleList, parseImageRequest, createImage, stampName, localArtwork, runImageCommand, SIZES };
