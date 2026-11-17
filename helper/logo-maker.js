const sharp = require("sharp");

const STYLES = {
  neon: { bg: ["#0f0c29", "#302b63"], color: "#00f5ff", glow: "#00f5ff", font: "Orbitron, Arial Black, sans-serif" },
  fire: { bg: ["#1a0000", "#7a1f00"], color: "#ffb300", glow: "#ff3d00", font: "Bebas Neue, Impact, sans-serif" },
  gold: { bg: ["#141414", "#2b2b2b"], color: "#ffd700", glow: "#b8860b", font: "Bebas Neue, Impact, sans-serif" },
  pink: { bg: ["#3a0ca3", "#f72585"], color: "#ffffff", glow: "#ff9ecb", font: "Pacifico, cursive, sans-serif" },
  ice: { bg: ["#06202e", "#0b5d7a"], color: "#e6fbff", glow: "#7fe3ff", font: "Orbitron, Arial Black, sans-serif" },
  sunset: { bg: ["#2b1055", "#ff6a3d"], color: "#fff3d6", glow: "#ffb347", font: "Pacifico, cursive, sans-serif" },
  royal: { bg: ["#0b0b3b", "#3a1c71"], color: "#f5d76e", glow: "#b388ff", font: "Bebas Neue, Impact, sans-serif" },
  glitch: { bg: ["#050505", "#1a1a1a"], color: "#ffffff", glow: "#ff2a6d", font: "Orbitron, Arial Black, sans-serif", glitch: true },
  matrix: { bg: ["#000000", "#003b00"], color: "#00ff41", glow: "#00ff41", font: "Orbitron, Arial Black, sans-serif" },
  aqua: { bg: ["#001f3f", "#00b4d8"], color: "#e0ffff", glow: "#00e5ff", font: "Orbitron, Arial Black, sans-serif" },
  blood: { bg: ["#1a0000", "#5c0000"], color: "#ff4d4d", glow: "#8b0000", font: "Bebas Neue, Impact, sans-serif" },
  bronze: { bg: ["#2b1a0d", "#8c5a2b"], color: "#ffd9a0", glow: "#cd7f32", font: "Bebas Neue, Impact, sans-serif" },
  chrome: { bg: ["#0a0a0a", "#4d4d4d"], color: "#f5f5f5", glow: "#c0c0c0", font: "Orbitron, Arial Black, sans-serif" },
  copper: { bg: ["#1f1108", "#b87333"], color: "#ffe3c2", glow: "#e07b39", font: "Bebas Neue, Impact, sans-serif" },
  crystal: { bg: ["#0b132b", "#6ea8fe"], color: "#ffffff", glow: "#a5d8ff", font: "Orbitron, Arial Black, sans-serif" },
  darkmagic: { bg: ["#0d001a", "#3a0066"], color: "#d0a3ff", glow: "#7b2ff7", font: "Pacifico, cursive, sans-serif" },
  diamond: { bg: ["#08131a", "#5ee7ff"], color: "#ffffff", glow: "#b9f3ff", font: "Orbitron, Arial Black, sans-serif" },
  dragon: { bg: ["#0a1a0a", "#1f5f1f"], color: "#b6ff6b", glow: "#39ff14", font: "Bebas Neue, Impact, sans-serif" },
  glow: { bg: ["#000000", "#101010"], color: "#ffffff", glow: "#00ffd5", font: "Orbitron, Arial Black, sans-serif" },
  gradient: { bg: ["#ff6a3d", "#7b2ff7"], color: "#ffffff", glow: "#ffd166", font: "Pacifico, cursive, sans-serif" },
  iceglow: { bg: ["#031720", "#0a3d62"], color: "#dff9ff", glow: "#48dbfb", font: "Orbitron, Arial Black, sans-serif" },
  lightning: { bg: ["#0a0a1a", "#2c2c54"], color: "#fff200", glow: "#00d2ff", font: "Bebas Neue, Impact, sans-serif" },
  moon: { bg: ["#050816", "#1b1b3a"], color: "#e6e6fa", glow: "#9d9dff", font: "Pacifico, cursive, sans-serif" },
  phoenix: { bg: ["#1a0500", "#c0392b"], color: "#ffd166", glow: "#ff7b00", font: "Bebas Neue, Impact, sans-serif" },
  platinum: { bg: ["#101014", "#5a5a66"], color: "#f8f9fa", glow: "#d6d6e0", font: "Orbitron, Arial Black, sans-serif" },
  rainbow: { bg: ["#ff0000", "#7b2ff7"], color: "#ffffff", glow: "#ffee00", font: "Pacifico, cursive, sans-serif" },
  shadow: { bg: ["#000000", "#1c1c1c"], color: "#bfbfbf", glow: "#4a4a4a", font: "Bebas Neue, Impact, sans-serif" },
  silver: { bg: ["#0d0d0d", "#3d3d3d"], color: "#e8e8e8", glow: "#a8a8a8", font: "Bebas Neue, Impact, sans-serif" },
  smoke: { bg: ["#111111", "#3a3a3a"], color: "#dcdcdc", glow: "#777777", font: "Orbitron, Arial Black, sans-serif" },
  steel: { bg: ["#0f1419", "#2f3e46"], color: "#d6e2e9", glow: "#84a98c", font: "Bebas Neue, Impact, sans-serif" },
  sun: { bg: ["#3d1f00", "#ff9f1c"], color: "#fff3b0", glow: "#ffbf00", font: "Pacifico, cursive, sans-serif" },
  titanium: { bg: ["#0b0c10", "#455a64"], color: "#eceff1", glow: "#90a4ae", font: "Orbitron, Arial Black, sans-serif" },
  wizard: { bg: ["#12002e", "#5f0f9e"], color: "#e6c3ff", glow: "#c77dff", font: "Pacifico, cursive, sans-serif" },
};

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
}[char]));

async function makeLogo(text, styleName = "neon") {
  const name = String(text || "").trim();
  if (!name) throw new Error("A name is required");
  if (name.length > 48) throw new Error("Keep the name to 48 characters or fewer");
  const style = STYLES[String(styleName).toLowerCase()] || STYLES.neon;
  const width = 1280, height = 720;
  const fontSize = Math.max(42, Math.min(180, Math.floor(1080 / Math.max(1, name.length * 0.62))));
  let circles = "";
  for (let i = 0; i < 25; i++) {
    const x = Math.floor(Math.random() * width);
    const y = Math.floor(Math.random() * height);
    const radius = Math.floor(Math.random() * 50) + 10;
    circles += `<circle cx="${x}" cy="${y}" r="${radius}" fill="#fff" opacity="0.04"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${style.bg[0]}"/><stop offset="1" stop-color="${style.bg[1]}"/></linearGradient>
      <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="16" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    </defs>
    <rect width="100%" height="100%" fill="url(#bg)"/>
    ${circles}
    <rect x="30" y="30" width="1220" height="660" fill="none" stroke="${style.color}" stroke-width="6" filter="url(#glow)"/>
    ${style.glitch ? `<text x="652" y="366" text-anchor="middle" dominant-baseline="middle" font-family="${style.font}" font-size="${fontSize}px" font-weight="bold" fill="#00e5ff" opacity="0.75">${escapeXml(name)}</text><text x="628" y="354" text-anchor="middle" dominant-baseline="middle" font-family="${style.font}" font-size="${fontSize}px" font-weight="bold" fill="#ff2a6d" opacity="0.75">${escapeXml(name)}</text>` : ""}
    <text x="640" y="360" text-anchor="middle" dominant-baseline="middle" font-family="${style.font}" font-size="${fontSize}px" font-weight="bold" fill="${style.color}" stroke="#fff" stroke-width="2" paint-order="stroke" filter="url(#glow)">${escapeXml(name)}</text>
    <text x="640" y="650" text-anchor="middle" font-family="Arial,sans-serif" font-size="30px" fill="#fff" fill-opacity="0.85">Created by TALKLESS XMD</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = { makeLogo, STYLES };
