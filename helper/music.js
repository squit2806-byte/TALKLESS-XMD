const axios = require("axios");
const yts = require("yt-search");

const normalizeYoutubeUrl = (value) => {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)/i.test(raw)) return raw;
  const id = raw.match(/(?:[?&]v=|youtu\.be\/|youtube\.com\/(?:shorts|embed)\/)([A-Za-z0-9_-]{6,})/)?.[1];
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
};

const extractYoutubeId = (value) => String(value || "").match(/(?:[?&]v=|youtu\.be\/|youtube\.com\/(?:shorts|embed)\/)([A-Za-z0-9_-]{6,})/)?.[1] || null;

const normalizeSong = (item, query) => {
  if (!item || typeof item !== "object") return null;
  const url = normalizeYoutubeUrl(item.url || item.urlPath || item.webpage_url || item.webpageUrl || item.link)
    || (item.videoId || item.id ? `https://www.youtube.com/watch?v=${item.videoId || item.id}` : null);
  if (!url) return null;
  return {
    title: item.title || item.name || query,
    url,
    author: item.author?.name || item.uploaderName || item.uploader || item.channel?.name || "Unknown",
    duration: item.timestamp || item.duration?.timestamp || item.duration || "",
    views: item.views || item.viewCount || 0
  };
};

const isHttpUrl = (value) => typeof value === "string" && /^https?:\/\//i.test(value);

// Downloader APIs return several shapes: {url}, {download}, {data:{download}},
// or nested result/data objects. Walk only a bounded response tree and reject
// the original YouTube page URL so we never mistake metadata for audio.
const extractAudioUrl = (payload, sourceUrl = "", depth = 0, seen = new Set()) => {
  if (payload == null || depth > 5) return null;
  if (typeof payload === "string") {
    if (!isHttpUrl(payload) || payload === sourceUrl || /youtube\.com|youtu\.be/i.test(payload)) return null;
    return payload;
  }
  if (typeof payload !== "object" || seen.has(payload)) return null;
  seen.add(payload);
  const preferred = ["download", "downloadUrl", "download_url", "audio", "audioUrl", "audio_url", "mp3", "url", "link", "result", "data", "response"];
  for (const key of preferred) {
    if (!(key in payload)) continue;
    const hit = extractAudioUrl(payload[key], sourceUrl, depth + 1, seen);
    if (hit) return hit;
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const hit = extractAudioUrl(item, sourceUrl, depth + 1, seen);
      if (hit) return hit;
    }
  }
  return null;
};

const makeApiUrl = (template, videoUrl) => {
  const encoded = encodeURIComponent(videoUrl);
  const id = extractYoutubeId(videoUrl) || "";
  if (template.includes("{url}")) return template.replaceAll("{url}", encoded);
  if (template.includes("{videoId}")) return template.replaceAll("{videoId}", encodeURIComponent(id));
  return `${template}${template.includes("?") ? "&" : "?"}url=${encoded}`;
};

const audioApiTemplates = () => {
  const configured = String(process.env.MUSIC_AUDIO_API_URL || "").trim();
  const templates = configured ? [configured] : [];
  // These are optional public adapters. A failed/HTML/expired provider is
  // skipped immediately, so the bot continues through the remaining fallbacks.
  templates.push(
    "https://api.agatz.xyz/api/ytmp3?url={url}",
    "https://api.drexapp.space/downloader/ytmp3?url={url}",
    "https://api.download-lagu-mp3.com/@api/json/mp3/{videoId}"
  );
  return [...new Set(templates)];
};

const generateSongLyrics = async (prompt, { timeout = 20000 } = {}) => {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("Provide a song prompt.");
  const base = String(process.env.SONU_API_URL || "https://api.omegatech.app/api/ai/Sonu-ultra").trim();
  const endpoint = `${base}${base.includes("?") ? "&" : "?"}action=generate&prompt=${encodeURIComponent(text)}`;
  const response = await axios.get(endpoint, {
    timeout,
    headers: { Accept: "application/json", "User-Agent": "TALKLESS XMD-Music/1.0" },
    validateStatus: (status) => status >= 200 && status < 500
  });
  const lyrics = response.data?.data?.result?.data?.lyrics || response.data?.result?.data?.lyrics || response.data?.lyrics;
  if (!response.data?.success || !lyrics) {
    throw new Error(response.data?.message || `Sonu API returned no lyrics (${response.status})`);
  }
  return { prompt: response.data?.data?.prompt || text, lyrics: String(lyrics).trim(), source: response.data?.source || "Omegatech" };
};

const resolveAudioUrl = async (videoUrl, { timeout = 12000 } = {}) => {
  const sourceUrl = normalizeYoutubeUrl(videoUrl);
  if (!sourceUrl) throw new Error("Invalid YouTube video URL");
  const errors = [];
  try {
    const response = await axios.post("https://api.cobalt.tools/", {
      url: sourceUrl,
      downloadMode: "audio",
      audioFormat: "mp3",
      filenameStyle: "pretty"
    }, {
      timeout,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Origin: "https://cobalt.tools",
        "User-Agent": "TALKLESS XMD-Music/1.0"
      },
      validateStatus: (status) => status >= 200 && status < 500
    });
    const cobaltUrl = extractAudioUrl(response.data, sourceUrl);
    if (cobaltUrl) return cobaltUrl;
    errors.push(`api.cobalt.tools: ${response.data?.error?.code || `no playable URL (${response.status})`}`);
  } catch (error) {
    errors.push(`api.cobalt.tools: ${error.message}`);
  }
  for (const template of audioApiTemplates()) {
    const endpoint = makeApiUrl(template, sourceUrl);
    try {
      const response = await axios.get(endpoint, {
        timeout,
        maxContentLength: 2 * 1024 * 1024,
        headers: {
          Accept: "application/json, audio/mpeg, audio/*",
          "User-Agent": "TALKLESS XMD-Music/1.0",
          ...(process.env.MUSIC_AUDIO_API_KEY ? { "X-API-Key": process.env.MUSIC_AUDIO_API_KEY, Authorization: `Bearer ${process.env.MUSIC_AUDIO_API_KEY}` } : {})
        },
        validateStatus: (status) => status >= 200 && status < 500
      });
      const contentType = String(response.headers?.["content-type"] || "").toLowerCase();
      if (contentType.startsWith("audio/") || contentType.includes("application/octet-stream")) {
        return response.request?.res?.responseUrl || endpoint;
      }
      if (contentType.includes("text/html")) throw new Error("audio API returned HTML instead of JSON");
      const audioUrl = extractAudioUrl(response.data, sourceUrl);
      if (audioUrl) return audioUrl;
      throw new Error(`audio API returned no playable URL (${response.status})`);
    } catch (error) {
      let host = endpoint;
      try { host = new URL(endpoint).hostname; } catch {}
      errors.push(`${host}: ${error.message}`);
    }
  }
  const failure = new Error("No configured audio API returned a playable URL");
  failure.causes = errors;
  throw failure;
};

async function searchSong(query) {
  const text = String(query || "").trim();
  if (!text) throw new Error("Provide a song title or YouTube link.");
  const direct = normalizeYoutubeUrl(text);
  if (direct) return normalizeSong({ title: "YouTube audio", url: direct }, text);
  const result = await yts(text);
  return normalizeSong(result.videos?.[0], text);
}

const createSongRequest = (query, result) => ({
  query: String(query || "").trim(),
  title: result?.title || String(query || "").trim(),
  url: result?.url || null,
  author: result?.author || "Unknown",
  duration: result?.duration || "",
  views: result?.views || 0,
  requestedAt: Date.now()
});

module.exports = {
  searchSong,
  createSongRequest,
  normalizeSong,
  normalizeYoutubeUrl,
  extractYoutubeId,
  extractAudioUrl,
  resolveAudioUrl,
  generateSongLyrics
};
