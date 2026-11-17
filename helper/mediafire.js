const axios = require("axios");
const path = require("path");

const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function assertMediafireUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("That is not a valid link."); }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !(host === "mediafire.com" || host.endsWith(".mediafire.com"))) {
    throw new Error("Only HTTPS Mediafire links are supported.");
  }
  return parsed;
}

async function getFollowingMediafireRedirects(initialUrl, responseType = "text") {
  let currentUrl = initialUrl;
  for (let hops = 0; hops <= 6; hops++) {
    assertMediafireUrl(currentUrl);
    const response = await axios.get(currentUrl, {
      responseType,
      maxRedirects: 0,
      timeout: 25000,
      maxContentLength: MAX_DOWNLOAD_BYTES,
      maxBodyLength: MAX_DOWNLOAD_BYTES,
      validateStatus: () => true,
      headers: { "User-Agent": USER_AGENT, Accept: "*/*" }
    });
    if (REDIRECT_CODES.has(response.status)) {
      const location = response.headers.location;
      if (!location) throw new Error("Mediafire returned an invalid redirect.");
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    if (response.status !== 200) throw new Error(`Mediafire returned HTTP ${response.status}.`);
    return { response, finalUrl: currentUrl };
  }
  throw new Error("Mediafire redirected too many times.");
}

function cleanFileName(value) {
  const cleaned = path.basename(String(value || "mediafire_file").replace(/[\r\n]/g, ""))
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .trim()
    .slice(0, 180);
  return cleaned || "mediafire_file";
}

function extractPageFileName(html) {
  const match = html.match(/class=["'][^"']*dl-btn-label[^"']*["'][^>]*title=["']([^"']+)["']/i)
    || html.match(/<div[^>]*class=["'][^"']*filename[^"']*["'][^>]*>([^<]+)<\/div>/i)
    || html.match(/<title>\s*([^<]+?)\s*-\s*Mediafire\s*<\/title>/i);
  return match ? match[1].trim() : "";
}

function extractDownloadUrl(html, pageUrl) {
  const button = html.match(/<a\b[^>]*id=["']downloadButton["'][^>]*>/i)
    || html.match(/<a\b(?=[^>]*href=["'][^"']+["'])[^>]*id=["']downloadButton["'][^>]*>/i);
  const href = button && button[0].match(/href=["']([^"']+)["']/i);
  if (!href) throw new Error("Could not find a Mediafire download link for this file.");
  const value = href[1].replace(/&amp;/g, "&");
  const resolved = new URL(value, pageUrl).toString();
  assertMediafireUrl(resolved);
  return resolved;
}

function filenameFromHeaders(headers, fallback) {
  const disposition = headers["content-disposition"] || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const ordinary = disposition.match(/filename\s*=\s*"?([^";]+)"?/i);
  let name = fallback;
  try {
    if (encoded) name = decodeURIComponent(encoded[1]);
    else if (ordinary) name = decodeURIComponent(ordinary[1]);
  } catch {}
  return cleanFileName(name);
}

async function downloadMediafire(input) {
  const raw = String(input || "").match(/https?:\/\/[^\s]+/i)?.[0] || String(input || "").trim();
  const page = assertMediafireUrl(raw);
  if (!/(^|\/)file(?:_premium)?\//i.test(page.pathname)) {
    throw new Error("Use a Mediafire file link (not a folder or profile link).");
  }

  const pageResult = await getFollowingMediafireRedirects(page.toString(), "text");
  const html = String(pageResult.response.data || "");
  if (/invalid or deleted file|has been removed|no longer available/i.test(html)) {
    throw new Error("This Mediafire file is unavailable.");
  }
  const pageName = extractPageFileName(html);
  const directUrl = extractDownloadUrl(html, pageResult.finalUrl);
  const fileResult = await getFollowingMediafireRedirects(directUrl, "arraybuffer");
  const buffer = Buffer.from(fileResult.response.data || []);
  if (!buffer.length) throw new Error("Mediafire returned an empty file.");
  if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error("The file is too large to send on WhatsApp (60 MB limit).");
  const urlName = path.basename(new URL(fileResult.finalUrl).pathname);
  const headerName = filenameFromHeaders(fileResult.response.headers, pageName || urlName);
  return {
    buffer,
    fileName: headerName,
    mimetype: fileResult.response.headers["content-type"]?.split(";")[0] || "application/octet-stream",
    size: buffer.length
  };
}

module.exports = { downloadMediafire, assertMediafireUrl, cleanFileName, MAX_DOWNLOAD_BYTES };
