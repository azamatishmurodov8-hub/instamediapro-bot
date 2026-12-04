require("dotenv").config();
const { Bot, InputFile, InlineKeyboard } = require("grammy");
const axios = require("axios");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const FormData = require("form-data");
const yts = require("yt-search");
const { Ytdl, chooseFormat, createPoTokenProvider } = require("@distube/ytdl-core");
const { instagramGetUrl } = require("instagram-url-direct");
const { Shazam } = require("node-shazam");
const shazamioCore = require("shazamio-core");

const BOT_TOKEN = process.env.BOT_TOKEN || "";
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || "";
const RAPIDAPI_HOST =
  process.env.RAPIDAPI_HOST ||
  "instagram-downloader-download-instagram-stories-videos4.p.rapidapi.com";
const AUDD_TOKEN = process.env.AUDD_TOKEN || "";

const FFMPEG_BIN =
  process.env.FFMPEG_BIN ||
  (fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg");
const FFPROBE_BIN =
  process.env.FFPROBE_BIN ||
  (fs.existsSync("/opt/homebrew/bin/ffprobe") ? "/opt/homebrew/bin/ffprobe" : "ffprobe");
const WHISPER_BIN =
  process.env.WHISPER_BIN ||
  (fs.existsSync("/usr/local/bin/whisper-cli")
    ? "/usr/local/bin/whisper-cli"
    : fs.existsSync("/opt/homebrew/bin/whisper-cli")
    ? "/opt/homebrew/bin/whisper-cli"
    : "whisper-cli");
const WHISPER_MODEL = path.join(__dirname, "models", "ggml-tiny.bin");
const YTDLP_BIN = fs.existsSync("/usr/local/bin/yt-dlp")
  ? "/usr/local/bin/yt-dlp"
  : fs.existsSync("/opt/homebrew/bin/yt-dlp")
  ? "/opt/homebrew/bin/yt-dlp"
  : fs.existsSync("/usr/bin/yt-dlp")
  ? "/usr/bin/yt-dlp"
  : "yt-dlp";
const BGUTIL_MAIN = "/bgutil/build/main.js";

const TMP_DIR = path.join(__dirname, "tmp");
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA_TG_BOT = "TelegramBot (like TwitterBot)";

const bot = BOT_TOKEN ? new Bot(BOT_TOKEN) : null;
const mediaStore = new Map();
const scTrackCache = new Map();
const sfTrackCache = new Map();
const audioFileIdCache = new Map();

let isShuttingDown = false;
let bgutilProc = null;

// ==========================================
// YORDAMCHI FUNKSIYALAR
// ==========================================

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

function formatDuration(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  if (!total) return "";
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function parseDurationToSec(durStr) {
  if (!durStr) return 0;
  const parts = String(durStr).trim().split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function sanitizeFilename(str) {
  const clean = String(str || "Musiqa")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return clean || "Musiqa";
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function uniqueTmp(prefix, ext = "") {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return path.join(TMP_DIR, `${prefix}_${id}${ext}`);
}

function rememberMap(map, key, val, max = 600) {
  if (!key || val === undefined || val === null) return;
  if (map.size >= max && !map.has(key)) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, val);
}

function runSpawn(bin, args, timeoutMs = 45000) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    let proc;

    const done = (ok, err = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok, err, stdout, stderr });
    };

    try {
      proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      return done(false, err);
    }

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch (_) {}
      done(false, new Error("Process timeout"));
    }, timeoutMs);

    proc.stdout.on("data", (chunk) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += chunk.toString("utf8");
    });
    proc.stderr.on("data", (chunk) => {
      if (stderr.length < 4 * 1024 * 1024) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => done(false, err));
    proc.on("close", (code) => done(code === 0, code === 0 ? null : new Error(`Exit ${code}`)));
  });
}

async function getAudioDurationSec(filePath) {
  const r = await runSpawn(
    FFPROBE_BIN,
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath],
    8000
  );
  const val = parseFloat(r.stdout.trim());
  if (Number.isFinite(val) && val > 0) return val;
  return 0;
}

// Har 15 daqiqada xotira va vaqtinchalik fayllarni tozalash
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of mediaStore.entries()) {
    if (now - (v.createdAt || 0) > 3 * 60 * 60 * 1000) {
      mediaStore.delete(k);
    }
  }
  try {
    for (const file of fs.readdirSync(TMP_DIR)) {
      const full = path.join(TMP_DIR, file);
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > 15 * 60 * 1000) {
        safeUnlink(full);
      }
    }
  } catch (_) {}
}, 15 * 60 * 1000).unref();

// ==========================================
// 0. BGUTIL YOUTUBE PO-TOKEN SERVER (127.0.0.1:4416)
// ==========================================

async function startBgutilServer() {
  if (!fs.existsSync(BGUTIL_MAIN) || isShuttingDown) return;
  try {
    bgutilProc = spawn(process.execPath, [BGUTIL_MAIN, "--port", "4416", "--host", "127.0.0.1"], {
      cwd: "/bgutil",
      stdio: ["ignore", "pipe", "pipe"],
    });
    bgutilProc.on("exit", (code) => {
      bgutilProc = null;
      if (!isShuttingDown) {
        console.warn(`⚠️ BgUtil POT server to'xtadi (code=${code}), 3s dan keyin qayta yoqiladi...`);
        setTimeout(() => startBgutilServer(), 3000);
      }
    });
    // Server ko'tarilishini kutish (maks 2.5 soniya)
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        await axios.get("http://127.0.0.1:4416/ping", { timeout: 500 });
        console.log("✅ BgUtil YouTube PO-Token server (127.0.0.1:4416) tayyor!");
        return;
      } catch (_) {}
    }
  } catch (e) {
    console.error("BgUtil ishga tushish xatosi:", e.message);
  }
}

// ==========================================
// 1. SEFON.PRO ENGINE (STUDIO MP3, 0.5s TEZLIK, BOT-BLOKSIZ)
// ==========================================

function decodeSefonUrl(dataUrl, dataKey) {
  try {
    let s = String(dataUrl || "").replace(/^#/, "");
    if (!s || !dataKey) return null;
    const digits = String(dataKey).split("").reverse();
    for (const d of digits) {
      s = s.split(d).reverse().join(d);
    }
    const decoded = Buffer.from(s, "base64").toString("utf8");
    if (!decoded) return null;
    return decoded.startsWith("http") ? decoded : `https://sefon.pro${decoded}`;
  } catch (_) {
    return null;
  }
}

function parseSefonHtml(html) {
  const results = [];
  const blocks = String(html).split(/<div\s+class="mp3"/i).slice(1);
  const seen = new Set();

  for (const block of blocks) {
    const idMatch = block.match(/data-mp3_id="(\d+)"/i);
    const urlMatch = block.match(/class="[^"]*url_protected[^"]*"[^>]*data-url="([^"]+)"\s+data-key="([^"]+)"/i);
    if (!idMatch || !urlMatch) continue;

    const sfId = idMatch[1];
    if (seen.has(sfId)) continue;
    const streamUrl = decodeSefonUrl(urlMatch[1], urlMatch[2]);
    if (!streamUrl) continue;
    seen.add(sfId);

    const artistMatch = block.match(/<div\s+class="artist_name"[^>]*>([\s\S]*?)<\/div>/i);
    const songMatch = block.match(/<div\s+class="song_name"[^>]*>([\s\S]*?)<\/div>/i);
    const durMatch = block.match(/<span\s+class="value"[^>]*>\s*(\d{1,2}:\d{2})\s*<\/span>/i);

    const artist = decodeHtmlEntities(artistMatch?.[1] || "Artist");
    const title = decodeHtmlEntities(songMatch?.[1] || "Musiqa");
    const duration = durMatch ? durMatch[1] : "";
    const durationSec = parseDurationToSec(duration);

    if (durationSec > 0 && (durationSec < 30 || durationSec > 720)) continue;

    const mapped = {
      source: "sf",
      id: `sf_${sfId}`,
      sfId,
      title,
      artist,
      duration,
      durationSec,
      url: streamUrl,
      referer: "https://sefon.pro/",
    };
    rememberMap(sfTrackCache, sfId, mapped, 800);
    results.push(mapped);
  }
  return results;
}

async function searchSefon(query, limit = 10) {
  try {
    const res = await axios.get("https://sefon.pro/search/", {
      params: { q: query },
      headers: { "User-Agent": UA_BROWSER },
      timeout: 7000,
    });
    return parseSefonHtml(String(res.data)).slice(0, limit);
  } catch (_) {
    return [];
  }
}

async function fetchSefonTrackById(sfId) {
  try {
    const res = await axios.get(`https://sefon.pro/mp3/${sfId}/`, {
      headers: { "User-Agent": UA_BROWSER },
      timeout: 7000,
      maxRedirects: 5,
    });
    const html = String(res.data);
    // Avval sahifadagi to'g'ridan-to'g'ri "Скачать" tugmasini tekshiramiz
    const dlBtn = html.match(
      /<a[^>]*class="[^"]*download[^"]*url_protected[^"]*"[^>]*href="([^"]+)"[^>]*data-key="([^"]+)"/i
    );
    const parsedList = parseSefonHtml(html);
    const fromList = parsedList.find((x) => x.sfId === String(sfId)) || parsedList[0];

    const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    let artist = fromList?.artist || "Artist";
    let title = fromList?.title || "Musiqa";
    if (h1Match && (!fromList || title === "Musiqa")) {
      const h1Clean = decodeHtmlEntities(h1Match[1]);
      const parts = h1Clean.split(/\s+[-–—]\s+/);
      if (parts.length >= 2) {
        artist = parts[0].trim();
        title = parts.slice(1).join(" - ").trim();
      }
    }

    const directUrl = dlBtn ? decodeSefonUrl(dlBtn[1], dlBtn[2]) : fromList?.url;
    if (!directUrl) return null;

    const track = {
      source: "sf",
      id: `sf_${sfId}`,
      sfId: String(sfId),
      title,
      artist,
      duration: fromList?.duration || "",
      durationSec: fromList?.durationSec || 0,
      url: directUrl,
      referer: `https://sefon.pro/mp3/${sfId}/`,
    };
    rememberMap(sfTrackCache, String(sfId), track, 800);
    return track;
  } catch (_) {
    return null;
  }
}

async function downloadDirectMp3(track, outBase) {
  const outPath = `${outBase}.mp3`;
  try {
    const res = await axios({
      url: track.url,
      method: "GET",
      responseType: "arraybuffer",
      headers: {
        "User-Agent": UA_BROWSER,
        Referer: track.referer || "https://sefon.pro/",
      },
      timeout: 25000,
      maxRedirects: 5,
      maxContentLength: 48 * 1024 * 1024,
    });
    const buf = Buffer.from(res.data);
    const headStr = buf.slice(0, 80).toString("utf8").toLowerCase();
    if (
      buf.length < 80000 ||
      headStr.includes("<html") ||
      headStr.includes("<!doctype") ||
      headStr.includes("failed to get file")
    ) {
      return null;
    }
    fs.writeFileSync(outPath, buf);
    return {
      path: outPath,
      title: track.title,
      author: track.artist,
      duration: track.duration || "",
    };
  } catch (_) {
    safeUnlink(outPath);
    return null;
  }
}

async function downloadSefonTrack(track, outBase) {
  if (track.url) {
    const direct = await downloadDirectMp3(track, outBase);
    if (direct) return direct;
  }
  // Agar vaqtinchalik CDN link muddati tugagan bo'lsa — sfId orqali yangi link olamiz
  if (track.sfId) {
    const refreshed = await fetchSefonTrackById(track.sfId);
    if (refreshed?.url) {
      track.title = refreshed.title || track.title;
      track.artist = refreshed.artist || track.artist;
      track.duration = refreshed.duration || track.duration;
      track.url = refreshed.url;
      track.referer = refreshed.referer;
      return await downloadDirectMp3(track, outBase);
    }
  }
  return null;
}

// ==========================================
// 2. SOUNDCLOUD ENGINE (BEPUL, CHEKSIZ, 12x PARALLEL HLS)
// ==========================================

let cachedScClientId = null;
let cachedScClientIdTime = 0;

async function getSoundCloudClientId(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedScClientId && now - cachedScClientIdTime < 10 * 60 * 60 * 1000) {
    return cachedScClientId;
  }
  try {
    const home = await axios.get("https://soundcloud.com", {
      headers: { "User-Agent": UA_BROWSER },
      timeout: 10000,
    });
    const scriptUrls = [
      ...String(home.data).matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js/g),
    ].map((m) => m[0]);

    for (const sUrl of scriptUrls.slice(-6).reverse()) {
      try {
        const js = await axios.get(sUrl, {
          headers: { "User-Agent": UA_BROWSER },
          timeout: 8000,
        });
        const match = String(js.data).match(/client_id:"([a-zA-Z0-9]{20,40})"/);
        if (match && match[1]) {
          cachedScClientId = match[1];
          cachedScClientIdTime = now;
          return cachedScClientId;
        }
      } catch (_) {}
    }
  } catch (e) {
    console.error("SoundCloud client_id xatosi:", e.message);
  }
  return cachedScClientId;
}

function splitArtistFromTitleIfNeeded(rawTitle, rawArtist) {
  let title = decodeHtmlEntities(rawTitle || "Musiqa");
  let artist = decodeHtmlEntities(rawArtist || "Artist");
  const sepMatch = title.match(/^([^—–\-]{2,45})\s+[—–\-]\s+(.{2,})$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    if (!artist || artist === "Artist" || left.toLowerCase().includes(artist.toLowerCase())) {
      artist = left;
      title = right;
    } else {
      // Masalan uploader DJ nomi bo'lib, sarlavhada "Miyagi - Minor" yozilgan bo'lsa
      artist = left;
      title = right;
    }
  }
  return { title, artist };
}

function mapSoundCloudTrack(t) {
  const durSec = Math.round((t.duration || 0) / 1000);
  const metaArtist = t.publisher_metadata?.artist || t.user?.username || "Artist";
  const { title, artist } = splitArtistFromTitleIfNeeded(t.title, metaArtist);
  const mapped = {
    source: "sc",
    id: `sc_${t.id}`,
    scId: String(t.id),
    title,
    artist,
    rawTitle: decodeHtmlEntities(t.title || ""),
    duration: formatDuration(durSec),
    durationSec: durSec,
    scTrack: t,
  };
  rememberMap(scTrackCache, mapped.scId, mapped, 800);
  return mapped;
}

function isPlayableScTranscoding(x) {
  if (!x || x.snipped) return false;
  const proto = String(x.format?.protocol || "").toLowerCase();
  const mime = String(x.format?.mime_type || "").toLowerCase();
  const preset = String(x.preset || "").toLowerCase();
  if (proto !== "progressive" && proto !== "hls") return false;
  if (proto.includes("encrypt") || preset.includes("encrypt")) return false;
  if (!mime || mime === "audio/mpegurl") return false;
  return true;
}

function rankScTranscoding(x) {
  const proto = String(x.format?.protocol || "").toLowerCase();
  const mime = String(x.format?.mime_type || "").toLowerCase();
  if (proto === "progressive" && mime.includes("mpeg")) return 1;
  if (proto === "progressive") return 2;
  if (proto === "hls" && mime.includes("mpeg")) return 3;
  if (proto === "hls" && mime.includes("mp4")) return 4;
  if (proto === "hls" && (mime.includes("ogg") || mime.includes("opus"))) return 5;
  return 6;
}

async function searchSoundCloud(query, limit = 10) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getSoundCloudClientId(attempt === 1);
    if (!cid) return [];
    try {
      const res = await axios.get("https://api-v2.soundcloud.com/search/tracks", {
        params: { q: query, client_id: cid, limit: Math.max(limit, 14) },
        headers: { "User-Agent": UA_BROWSER },
        timeout: 8000,
      });
      const list = Array.isArray(res.data?.collection) ? res.data.collection : [];
      const playable = list.filter((t) => {
        if (!t || !t.id) return false;
        const durSec = (t.duration || 0) / 1000;
        if (durSec < 30 || durSec > 660) return false;
        if (t.policy === "SNIP" || t.policy === "BLOCK") return false;
        const trans = (t.media?.transcodings || []).filter(isPlayableScTranscoding);
        return trans.length > 0;
      });
      return playable.slice(0, limit).map(mapSoundCloudTrack);
    } catch (e) {
      const status = e.response?.status;
      if ((status === 401 || status === 403) && attempt === 0) continue;
      return [];
    }
  }
  return [];
}

async function fetchSoundCloudTrackById(scId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getSoundCloudClientId(attempt === 1);
    if (!cid) return null;
    try {
      const res = await axios.get(`https://api-v2.soundcloud.com/tracks/${scId}`, {
        params: { client_id: cid },
        headers: { "User-Agent": UA_BROWSER },
        timeout: 8000,
      });
      if (res.data && res.data.id) return mapSoundCloudTrack(res.data);
    } catch (e) {
      if ((e.response?.status === 401 || e.response?.status === 403) && attempt === 0) continue;
      return null;
    }
  }
  return null;
}

async function downloadSoundCloudTrack(track, outBase) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getSoundCloudClientId(attempt === 1);
    if (!cid) return null;

    let scTrack = track.scTrack;
    if (!scTrack && track.scId) {
      const fetched = await fetchSoundCloudTrackById(track.scId);
      if (fetched) {
        scTrack = fetched.scTrack;
        track.title = fetched.title;
        track.artist = fetched.artist;
        track.duration = fetched.duration;
      }
    }
    if (!scTrack?.media?.transcodings?.length) return null;

    const orderedTrans = scTrack.media.transcodings
      .filter(isPlayableScTranscoding)
      .sort((a, b) => rankScTranscoding(a) - rankScTranscoding(b));
    if (!orderedTrans.length) return null;

    let needAuthRetry = false;

    for (let tIdx = 0; tIdx < orderedTrans.length; tIdx++) {
      const chosen = orderedTrans[tIdx];
      const mime = String(chosen.format?.mime_type || "").toLowerCase();
      const isMp3 = mime.includes("mpeg");
      const isOggOpus = mime.includes("ogg") || mime.includes("opus");
      const subBase = `${outBase}_${attempt}_${tIdx}`;
      const outPath = isMp3 || isOggOpus ? `${subBase}.mp3` : `${subBase}.m4a`;

      try {
        const sRes = await axios.get(chosen.url, {
          params: { client_id: cid },
          headers: { "User-Agent": UA_BROWSER },
          timeout: 10000,
        });
        const streamUrl = sRes.data?.url;
        if (!streamUrl) continue;

        if (chosen.format?.protocol === "progressive") {
          const dl = await axios.get(streamUrl, {
            headers: { "User-Agent": UA_BROWSER },
            responseType: "arraybuffer",
            timeout: 30000,
          });
          fs.writeFileSync(outPath, Buffer.from(dl.data));
        } else {
          const m3u8Res = await axios.get(streamUrl, {
            headers: { "User-Agent": UA_BROWSER },
            timeout: 10000,
          });
          const m3u8Text = String(m3u8Res.data || "");
          // Shifrlangan DRM (#EXT-X-KEY) oqimlarni darhol o'tkazib yuboramiz!
          if (m3u8Text.includes("#EXT-X-KEY")) {
            continue;
          }

          const lines = m3u8Text
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);

          const segUrls = [];
          for (const line of lines) {
            const mapMatch = line.match(/#EXT-X-MAP:URI="([^"]+)"/);
            if (mapMatch) segUrls.push(mapMatch[1]);
            else if (!line.startsWith("#")) segUrls.push(line);
          }
          if (!segUrls.length) continue;

          const buffers = new Array(segUrls.length);
          let idx = 0;
          const workerCount = Math.min(12, segUrls.length);
          await Promise.all(
            Array.from({ length: workerCount }, async () => {
              while (idx < segUrls.length) {
                const current = idx++;
                const segRes = await axios.get(segUrls[current], {
                  headers: { "User-Agent": UA_BROWSER },
                  responseType: "arraybuffer",
                  timeout: 15000,
                });
                buffers[current] = Buffer.from(segRes.data);
              }
            })
          );

          const rawExt = isOggOpus ? ".ogg" : isMp3 ? ".mp3.raw" : ".m4a.raw";
          const rawPath = `${subBase}${rawExt}`;
          fs.writeFileSync(rawPath, Buffer.concat(buffers));

          if (isOggOpus) {
            await runSpawn(
              FFMPEG_BIN,
              ["-i", rawPath, "-vn", "-c:a", "libmp3lame", "-b:a", "192k", outPath, "-y"],
              30000
            );
          } else {
            const remuxArgs = isMp3
              ? ["-i", rawPath, "-vn", "-c:a", "copy", outPath, "-y"]
              : ["-i", rawPath, "-vn", "-c:a", "copy", "-movflags", "+faststart", outPath, "-y"];
            const r = await runSpawn(FFMPEG_BIN, remuxArgs, 25000);
            if (!r.ok || !fs.existsSync(outPath) || fs.statSync(outPath).size < 50000) {
              const mp3Fallback = `${subBase}_re.mp3`;
              await runSpawn(
                FFMPEG_BIN,
                ["-i", rawPath, "-vn", "-c:a", "libmp3lame", "-b:a", "192k", mp3Fallback, "-y"],
                30000
              );
              safeUnlink(rawPath);
              if (fs.existsSync(mp3Fallback) && fs.statSync(mp3Fallback).size > 50000) {
                safeUnlink(outPath);
                return {
                  path: mp3Fallback,
                  title: track.title,
                  author: track.artist,
                  duration: track.duration,
                };
              }
            }
          }
          safeUnlink(rawPath);
        }

        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 50000) {
          return {
            path: outPath,
            title: track.title,
            author: track.artist,
            duration: track.duration,
          };
        }
        safeUnlink(outPath);
      } catch (e) {
        safeUnlink(outPath);
        const status = e.response?.status;
        if ((status === 401 || status === 403) && attempt === 0) {
          needAuthRetry = true;
          break;
        }
      }
    }

    if (needAuthRetry) continue;
  }
  return null;
}

// ==========================================
// 3. UZHITS.NET & MUZONOV.NET (320KBPS MP3)
// ==========================================

let uzhitsCooldownUntil = 0;

function parseUzhitsHtml(html) {
  const results = [];
  const regex = /data-track="([^"]+\.mp3)"[^>]*data-title="([^"]*)"[^>]*data-artist="([^"]*)"/gi;
  let m;
  const seen = new Set();
  while ((m = regex.exec(html)) !== null) {
    const url = m[1].trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = decodeHtmlEntities(m[2] || "Musiqa");
    const artist = decodeHtmlEntities(m[3] || "Uzbek Music");
    results.push({
      source: "mp3",
      id: `uz_${Buffer.from(url).toString("base64url").slice(-16)}`,
      title,
      artist,
      duration: "",
      durationSec: 0,
      url,
      referer: "https://uzhits.net/",
    });
  }
  return results;
}

async function searchUzhits(query, useHomepage = false) {
  if (Date.now() < uzhitsCooldownUntil) return [];
  try {
    const url = useHomepage
      ? "https://uzhits.net/"
      : `https://uzhits.net/index.php?do=search&subaction=search&story=${encodeURIComponent(query)}`;
    const res = await axios.get(url, {
      headers: { "User-Agent": UA_BROWSER },
      timeout: 6500,
    });
    return parseUzhitsHtml(String(res.data)).slice(0, 10);
  } catch (e) {
    if (e.response?.status === 429) {
      uzhitsCooldownUntil = Date.now() + 60 * 1000;
    }
    return [];
  }
}

function parseMuzonovHtml(html) {
  const results = [];
  const blocks = String(html).split(/<div[^>]*class="top-song\b/i).slice(1);
  const seen = new Set();
  for (const block of blocks) {
    const urlMatch = block.match(/class="mp3-link"[^>]*rel="([^"]+\.mp3)"/i);
    if (!urlMatch) continue;
    const url = urlMatch[1].trim();
    if (seen.has(url)) continue;
    seen.add(url);

    const artistMatch = block.match(/class="top-song-author"[^>]*>([\s\S]*?)<\/span>/i);
    const songMatch = block.match(/class="top-song-song"[^>]*>([\s\S]*?)<\/span>/i);
    const durMatch = block.match(/<div class="song-size">\s*(\d{1,2}:\d{2})\s*<\/div>/i);

    const artist = decodeHtmlEntities(artistMatch?.[1] || "Artist");
    const title = decodeHtmlEntities(songMatch?.[1] || "Musiqa");
    const duration = durMatch ? durMatch[1] : "";
    const durationSec = parseDurationToSec(duration);

    results.push({
      source: "mp3",
      id: `mz_${Buffer.from(url).toString("base64url").slice(-16)}`,
      title,
      artist,
      duration,
      durationSec,
      url,
      referer: "https://muzonov.net/",
    });
  }
  return results;
}

async function searchMuzonov(query) {
  try {
    const url = `https://muzonov.net/?do=search&subaction=search&story=${encodeURIComponent(query)}`;
    const res = await axios.get(url, {
      headers: { "User-Agent": UA_BROWSER },
      timeout: 6500,
    });
    return parseMuzonovHtml(String(res.data)).slice(0, 10);
  } catch (_) {
    return [];
  }
}

// ==========================================
// 4. YOUTUBE ENGINE (yt-search + BgUtil PO-Token yt-dlp)
// ==========================================

let poTokenProvider = null;
let ytdlClient = null;

async function getYtdl() {
  if (!ytdlClient) {
    try {
      poTokenProvider = await createPoTokenProvider({ timeoutMs: 10000 });
      ytdlClient = new Ytdl({ getPoToken: poTokenProvider });
    } catch (_) {
      ytdlClient = new Ytdl();
    }
  }
  return ytdlClient;
}

async function resetYtdl() {
  try {
    if (poTokenProvider) await poTokenProvider.dispose().catch(() => {});
  } catch (_) {}
  poTokenProvider = null;
  ytdlClient = null;
}

async function searchYouTube(query, limit = 8) {
  try {
    const ytRes = await yts(query);
    const vids = (ytRes?.videos || [])
      .filter((v) => v && v.videoId && !v.live && (v.seconds === 0 || (v.seconds >= 35 && v.seconds <= 660)))
      .slice(0, limit);

    return vids.map((v) => {
      const rawAuthor = decodeHtmlEntities((v.author?.name || "Music").replace(/\s*-\s*Topic$/i, ""));
      const { title, artist } = splitArtistFromTitleIfNeeded(
        v.title.replace(/\s*\((?:Official\s*(?:Music\s*)?(?:Video|Audio|Lyric\s*Video)|Lyrics?|HD|4K|Visualizer)\)/gi, ""),
        rawAuthor
      );
      return {
        source: "yt",
        id: `yt_${v.videoId}`,
        videoId: v.videoId,
        url: v.url || `https://www.youtube.com/watch?v=${v.videoId}`,
        title,
        artist,
        rawTitle: decodeHtmlEntities(v.title || ""),
        isTopic: /-\s*Topic$/i.test(v.author?.name || "") || /official\s*audio/i.test(v.title || ""),
        duration: v.timestamp || formatDuration(v.seconds),
        durationSec: Number(v.seconds) || parseDurationToSec(v.timestamp),
      };
    });
  } catch (_) {
    return [];
  }
}

async function downloadTrackFromYt(url, outBase, meta = {}) {
  // 1-urinish (ENG TEZKOR — ~2s): @distube/ytdl-core (Node 26 PO-Token bilan)
  try {
    const client = await getYtdl();
    const info = await Promise.race([
      client.getInfo(url),
      new Promise((_, rej) => setTimeout(() => rej(new Error("ytdl getInfo timeout")), 10000)),
    ]);
    const m4a = info.formats.find((f) => f.itag === 140);
    const format =
      m4a ||
      chooseFormat(info.formats, {
        quality: "highestaudio",
        filter: { hasAudio: true, hasVideo: false },
      }) ||
      info.formats.find((f) => f.hasAudio);

    if (format) {
      const isM4a = !!m4a || (format.container === "mp4" && format.audioCodec?.includes("mp4a"));
      const outPath = isM4a ? `${outBase}.m4a` : `${outBase}.mp3`;
      await new Promise((resolve, reject) => {
        const stream = client.download(info, { format });
        const timer = setTimeout(() => {
          stream.destroy();
          reject(new Error("ytdl stream timeout"));
        }, 16000);

        if (isM4a) {
          const writer = fs.createWriteStream(outPath);
          stream.pipe(writer);
          writer.on("finish", () => {
            clearTimeout(timer);
            resolve();
          });
          writer.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          stream.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
        } else {
          const ff = spawn(FFMPEG_BIN, [
            "-i",
            "pipe:0",
            "-vn",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            outPath,
            "-y",
          ]);
          stream.pipe(ff.stdin);
          ff.on("close", (code) => {
            clearTimeout(timer);
            code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`));
          });
          ff.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          stream.on("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
        }
      });

      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 70000) {
        return {
          path: outPath,
          title: info.videoDetails?.title || meta.title || "Musiqa",
          author: (info.videoDetails?.author?.name || meta.artist || "Artist").replace(/\s*-\s*Topic$/i, ""),
          duration: formatDuration(info.videoDetails?.lengthSeconds) || meta.duration || "",
        };
      }
      safeUnlink(outPath);
    }
  } catch (_) {
    await resetYtdl();
  }

  // 2-urinish (ZAXIRA): yt-dlp + Node JS runtime + BgUtil HTTP PO-Token
  const attemptArgsList = [
    [
      "--force-ipv4",
      "--no-warnings",
      "--no-playlist",
      "--js-runtimes",
      `node:${process.execPath}`,
      "-f",
      "ba[ext=m4a]/ba/b",
      "-x",
      "--audio-format",
      "m4a",
      "-o",
      `${outBase}.%(ext)s`,
      url,
    ],
    [
      "--force-ipv4",
      "--no-warnings",
      "--no-playlist",
      "--js-runtimes",
      `node:${process.execPath}`,
      "--extractor-args",
      "youtube:player_client=tv,android_vr,mweb",
      "-f",
      "ba[ext=m4a]/ba/b",
      "-x",
      "--audio-format",
      "m4a",
      "-o",
      `${outBase}.%(ext)s`,
      url,
    ],
  ];

  for (const args of attemptArgsList) {
    const r = await runSpawn(YTDLP_BIN, args, 35000);
    for (const ext of [".m4a", ".mp3", ".opus", ".webm"]) {
      const f = `${outBase}${ext}`;
      if (fs.existsSync(f) && fs.statSync(f).size > 70000) {
        return {
          path: f,
          title: meta.title || "Musiqa",
          author: meta.artist || "Artist",
          duration: meta.duration || "",
        };
      }
    }
    if (!r.ok && r.stderr) {
      const errLine = r.stderr.trim().split("\n").pop() || "";
      if (errLine) console.warn("yt-dlp ogohlantirish:", errLine.slice(0, 180));
    }
  }

  return null;
}

// ==========================================
// 5. CANONICAL METADATA + LYRICS + AQLLI MUSIQA QIDIRUVI
// ==========================================

const REMIX_TAGS_RE =
  /\b(remix|rmx|remake|rework|bootleg|mashup|slowed|reverb|sped\s*up|speed\s*up|nightcore|8d|cover|karaoke|instrumental|minus|ringtone|live\s*at|concert|tribute)\b|ремикс|кавер|караоке|минус|рингтон/i;

function normalizeText(str) {
  return String(str || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ʻʼ'’`"]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanSearchQuery(raw) {
  return String(raw || "")
    .replace(/\b(mp3|skachat|yuklab\s*olish|qoshiq|qo'shiq|musiqa|muzika|official\s*video|official\s*audio)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildUzbekVariantQuery(q) {
  const lower = q.toLowerCase();
  if (/\bxamdam\b/.test(lower)) return q.replace(/\bxamdam\b/gi, "Hamdam");
  if (/\bhamdam\b/.test(lower)) return q.replace(/\bhamdam\b/gi, "Xamdam");
  if (/\bshoxrux/i.test(lower)) return q.replace(/shoxrux/gi, "Shohruh");
  if (/\bshohruh/i.test(lower)) return q.replace(/shohruh/gi, "Shoxrux");
  return null;
}

async function resolveCanonicalTracks(query) {
  const cleanQ = cleanSearchQuery(query) || query;
  const [dzRes, itRes, lrcRes] = await Promise.allSettled([
    axios.get("https://api.deezer.com/search", {
      params: { q: cleanQ, limit: 4 },
      headers: { "User-Agent": UA_BROWSER },
      timeout: 3200,
    }),
    axios.get("https://itunes.apple.com/search", {
      params: { term: cleanQ, entity: "song", limit: 4 },
      headers: { "User-Agent": UA_BROWSER },
      timeout: 3200,
    }),
    axios.get("https://lrclib.net/api/search", {
      params: { q: cleanQ },
      headers: { "User-Agent": "InstaMediaProBot/3.0" },
      timeout: 3200,
    }),
  ]);

  const out = [];
  if (dzRes.status === "fulfilled" && Array.isArray(dzRes.value.data?.data)) {
    for (const d of dzRes.value.data.data.slice(0, 3)) {
      if (d?.title && d?.artist?.name) {
        out.push({
          artist: d.artist.name,
          title: d.title,
          durationSec: Number(d.duration) || 0,
          from: "deezer",
        });
      }
    }
  }
  if (itRes.status === "fulfilled" && Array.isArray(itRes.value.data?.results)) {
    for (const r of itRes.value.data.results.slice(0, 3)) {
      if (r?.trackName && r?.artistName) {
        out.push({
          artist: r.artistName,
          title: r.trackName,
          durationSec: Math.round((r.trackTimeMillis || 0) / 1000),
          from: "itunes",
        });
      }
    }
  }
  if (lrcRes.status === "fulfilled" && Array.isArray(lrcRes.value.data)) {
    for (const l of lrcRes.value.data.slice(0, 2)) {
      if (l?.trackName && l?.artistName) {
        out.push({
          artist: l.artistName,
          title: l.trackName.replace(new RegExp(`^${l.artistName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*-\\s*`, "i"), ""),
          durationSec: Math.round(Number(l.duration) || 0),
          from: "lrclib",
        });
      }
    }
  }
  return out;
}

function detectCategoryQuery(rawText) {
  const norm = normalizeText(rawText);
  const stripFiller = norm
    .replace(
      /\b(qoshiq|qoshiqlar|qoshiqlari|qoshiqni|musiqa|musiqalar|muzika|muzikalar|trek|treklar|xit|xitlar|yangi|eng|zor|top|song|songs|music|pesni|pesnya|mp3)\b/g,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();

  if (!stripFiller && /^(qoshiq|qoshiqlar|musiqa|muzika|xitlar|yangi)/.test(norm)) {
    return { type: "uzbek" };
  }
  if (/^(uzbek|uzbekcha|ozbek|ozbekcha|uzb|uz)$/.test(stripFiller)) return { type: "uzbek" };
  if (/^(rus|ruscha|russkiy|russkie|russian|rossiya)$/.test(stripFiller)) return { type: "russian" };
  if (/^(ingliz|inglizcha|english|eng|amerikancha|xorij|xorijiy|chet el)$/.test(stripFiller)) return { type: "english" };
  if (/^(turk|turkcha|turkish|turkiya)$/.test(stripFiller)) return { type: "turkish" };
  if (/^(arab|arabcha|arabic)$/.test(stripFiller)) return { type: "arabic" };
  if (/^(tojik|tojikcha|tajik)$/.test(stripFiller)) return { type: "tajik" };
  if (/^(qozoq|qozoqcha|kazakh|qazaq)$/.test(stripFiller)) return { type: "kazakh" };
  if (/^(hind|hindcha|indian|bollywood)$/.test(stripFiller)) return { type: "indian" };
  return null;
}

function scoreTrackRelevance(track, rawQuery, canonicalList = []) {
  const qNorm = normalizeText(cleanSearchQuery(rawQuery) || rawQuery);
  const qWords = qNorm.split(/\s+/).filter((w) => w.length >= 2);
  const artistNorm = normalizeText(track.artist);
  const titleNorm = normalizeText(track.title);
  const fullNorm = `${artistNorm} ${titleNorm}`.trim();
  const fullTokens = new Set(fullNorm.split(/\s+/).filter(Boolean));
  const rawHay = `${track.artist} ${track.rawTitle || track.title}`;

  let score = 0;

  // 1. So'zma-so'z aniq moslik (masalan "Konsta" -> "Konsta", "Константин" emas!)
  let matchedWords = 0;
  for (const w of qWords) {
    if (fullTokens.has(w)) {
      score += 24;
      matchedWords++;
    } else if (fullNorm.includes(w)) {
      score += 7;
    }
  }
  if (qWords.length > 0 && matchedWords === qWords.length) {
    score += 28;
  }
  if (qNorm.length >= 3 && (titleNorm === qNorm || artistNorm === qNorm || fullNorm === qNorm)) {
    score += 30;
  }

  // 2. Canonical (Deezer / iTunes / LRCLIB) bilan asl trek + davomiylik tekshiruvi
  for (let i = 0; i < Math.min(canonicalList.length, 4); i++) {
    const c = canonicalList[i];
    const cArtist = normalizeText(c.artist);
    const cTitle = normalizeText(c.title);
    if (!cTitle) continue;

    const firstArtistToken = cArtist.split(/\s+/)[0] || "";
    const titleMatches = titleNorm === cTitle || (cTitle.length >= 4 && titleNorm.includes(cTitle));
    const artistMatches =
      (cArtist.length >= 3 && (artistNorm.includes(cArtist) || fullNorm.includes(cArtist))) ||
      (firstArtistToken.length >= 4 && fullTokens.has(firstArtistToken));

    // Foydalanuvchi faqat xonanda nomini yozdimi yoki aniq qo'shiq / matn yozdimi?
    const isArtistOnlyQuery =
      cArtist.length >= 3 && (qNorm === cArtist || cArtist.includes(qNorm)) && !qNorm.includes(cTitle);

    if (titleMatches && artistMatches) {
      score += isArtistOnlyQuery ? 28 : i === 0 ? 55 : 35;
      if (c.durationSec > 0 && track.durationSec > 0) {
        const diff = Math.abs(track.durationSec - c.durationSec);
        if (diff <= 8) score += 26;
        else if (diff <= 18) score += 14;
        else if (diff > 60) score -= 20;
      }
      break;
    }
  }

  // 3. Foydalanuvchi so'ramagan remix / slowed / cover variantlariga jarima!
  const userWantsVariant = REMIX_TAGS_RE.test(rawQuery);
  const trackIsVariant = REMIX_TAGS_RE.test(rawHay);
  if (!userWantsVariant && trackIsVariant) {
    score -= 45;
  } else if (userWantsVariant && trackIsVariant) {
    score += 22;
  }

  // 4. To'g'ridan-to'g'ri studio MP3 (Sefon/MP3/SoundCloud) har doim YouTube'dan ustun (0.5s tezlik, 0% blok!)
  if (track.source === "sf" || track.source === "mp3") score += 18;
  else if (track.source === "sc") score += 14;
  else if (track.source === "yt") score += 2 + (track.isTopic ? 8 : 0);

  return score;
}

function normalizeSongTitleForDedupe(rawTitle, rawArtist) {
  let s = String(rawTitle || "")
    .split("|")[0]
    .split(" _ ")[0]
    .replace(/\(.*?\)|\[.*?\]/g, " ");
  const artistClean = normalizeText(rawArtist);
  let norm = normalizeText(s);
  if (artistClean && norm.startsWith(artistClean + " ")) {
    norm = norm.slice(artistClean.length).trim();
  }
  return norm || normalizeText(rawTitle);
}

function dedupeTracks(tracks, maxCount = 5) {
  const out = [];
  const seen = new Set();
  for (const t of tracks) {
    const artistKey = normalizeText(t.artist).split(/\s+/).slice(0, 2).join("_");
    const titleKey = normalizeSongTitleForDedupe(t.title, t.artist);
    const variantTag = (t.title.match(REMIX_TAGS_RE)?.[0] || "orig").toLowerCase();
    const key = `${artistKey}::${titleKey}::${variantTag}`;
    if (!titleKey || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= maxCount) break;
  }
  return out;
}

async function searchMusic(rawQuery) {
  const category = detectCategoryQuery(rawQuery);

  if (category) {
    let pool = [];
    if (category.type === "uzbek") {
      const [uzHome, scUz, sfUz] = await Promise.allSettled([
        searchUzhits("", true),
        searchSoundCloud("uzbek music 2026", 6),
        searchSefon("узбекские новинки", 6),
      ]);
      pool = [
        ...(uzHome.status === "fulfilled" ? uzHome.value.slice(0, 4) : []),
        ...(sfUz.status === "fulfilled" ? sfUz.value.slice(0, 3) : []),
        ...(scUz.status === "fulfilled" ? scUz.value.slice(0, 3) : []),
      ];
    } else if (category.type === "russian") {
      const [sf, mz, sc] = await Promise.allSettled([
        searchSefon("русские хиты", 6),
        searchMuzonov("хиты"),
        searchSoundCloud("russian hits", 5),
      ]);
      pool = [
        ...(sf.status === "fulfilled" ? sf.value.slice(0, 4) : []),
        ...(mz.status === "fulfilled" ? mz.value.slice(0, 3) : []),
        ...(sc.status === "fulfilled" ? sc.value.slice(0, 3) : []),
      ];
    } else if (category.type === "english") {
      const [sf, yt] = await Promise.allSettled([
        searchSefon("The Weeknd Billie Eilish Dua Lipa", 4),
        searchYouTube("top english pop hits official audio", 6),
      ]);
      pool = [
        ...(sf.status === "fulfilled" ? sf.value : []),
        ...(yt.status === "fulfilled" ? yt.value : []),
      ];
    } else if (category.type === "turkish") {
      const [sf, sc] = await Promise.allSettled([
        searchSefon("турецкие песни", 6),
        searchSoundCloud("turkish pop music", 6),
      ]);
      pool = [
        ...(sf.status === "fulfilled" ? sf.value : []),
        ...(sc.status === "fulfilled" ? sc.value : []),
      ];
    } else {
      const mapQuery = {
        arabic: "arabic hit song",
        tajik: "tajik music",
        kazakh: "kazakh hit song",
        indian: "bollywood hit song",
      };
      const q = mapQuery[category.type] || rawQuery;
      const [sf, sc, yt] = await Promise.allSettled([
        searchSefon(q, 5),
        searchSoundCloud(q, 6),
        searchYouTube(q, 5),
      ]);
      pool = [
        ...(sf.status === "fulfilled" ? sf.value : []),
        ...(sc.status === "fulfilled" ? sc.value : []),
        ...(yt.status === "fulfilled" ? yt.value : []),
      ];
    }
    return dedupeTracks(pool, 5);
  }

  const cleanQ = cleanSearchQuery(rawQuery) || rawQuery.trim();
  const uzVariant = buildUzbekVariantQuery(cleanQ);

  // 1-bosqich: Canonical metadata (Deezer/iTunes/LRCLIB) + 5 ta audio manba PARALLEL ishlaydi!
  const tasks = [
    resolveCanonicalTracks(cleanQ),
    searchSefon(cleanQ, 8),
    searchSoundCloud(cleanQ, 8),
    searchMuzonov(cleanQ),
    searchUzhits(cleanQ, false),
    searchYouTube(cleanQ, 6),
  ];
  if (uzVariant) {
    tasks.push(searchSefon(uzVariant, 5), searchSoundCloud(uzVariant, 5), searchMuzonov(uzVariant));
  }

  const settled = await Promise.allSettled(tasks);
  const canonical = settled[0].status === "fulfilled" ? settled[0].value : [];
  let combined = [];
  for (let i = 1; i < settled.length; i++) {
    if (settled[i].status === "fulfilled" && Array.isArray(settled[i].value)) {
      combined.push(...settled[i].value);
    }
  }

  // 2-bosqich: Agar foydalanuvchi qo'shiq matni (lyrics) yoki xato nom yozgan bo'lib,
  // Canonical aniq qo'shiqni topgan bo'lsa — aynan o'sha "Artist Title" bo'yicha ham natijalarni boyitamiz!
  if (canonical[0]) {
    const cTop = canonical[0];
    const canonicalQuery = `${cTop.artist} ${cTop.title}`.trim();
    const hasExactAlready = combined.some(
      (t) =>
        normalizeText(t.title).includes(normalizeText(cTop.title)) &&
        normalizeText(t.artist).includes(normalizeText(cTop.artist).split(/\s+/)[0] || "") &&
        !REMIX_TAGS_RE.test(`${t.artist} ${t.rawTitle || t.title}`)
    );

    if (!hasExactAlready) {
      const [cSf, cSc, cYt] = await Promise.allSettled([
        searchSefon(canonicalQuery, 5),
        searchSoundCloud(canonicalQuery, 5),
        searchYouTube(`${canonicalQuery} official audio`, 4),
      ]);
      if (cSf.status === "fulfilled") combined.push(...cSf.value);
      if (cSc.status === "fulfilled") combined.push(...cSc.value);
      if (cYt.status === "fulfilled") combined.push(...cYt.value);
    }
  }

  combined.sort(
    (a, b) => scoreTrackRelevance(b, cleanQ, canonical) - scoreTrackRelevance(a, cleanQ, canonical)
  );

  return dedupeTracks(combined, 5);
}

async function downloadPrimaryOnly(track, outBase) {
  if (track.source === "sf") return await downloadSefonTrack(track, outBase);
  if (track.source === "mp3" && track.url) return await downloadDirectMp3(track, outBase);
  if (track.source === "sc") return await downloadSoundCloudTrack(track, outBase);
  if (track.source === "yt") {
    const ytUrl = track.url || `https://www.youtube.com/watch?v=${track.videoId}`;
    return await downloadTrackFromYt(ytUrl, outBase, track);
  }
  return null;
}

async function downloadSelectedTrack(track, outBase) {
  // 1. Tanlangan manbaning o'zidan yuklash
  const primary = await downloadPrimaryOnly(track, outBase);
  if (primary) return primary;

  // 2. Avtomatik ko'p-manbali failover: aynan shu qo'shiqni qolgan barcha manbalardan topib yuklash!
  const fallbackQuery = `${track.artist && track.artist !== "Artist" ? track.artist : ""} ${
    track.title && track.title !== "Musiqa" ? track.title : ""
  }`
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!fallbackQuery) return null;

  const [sfRes, scRes, mzRes, ytRes] = await Promise.allSettled([
    track.source !== "sf" ? searchSefon(fallbackQuery, 4) : Promise.resolve([]),
    track.source !== "sc" ? searchSoundCloud(fallbackQuery, 4) : Promise.resolve([]),
    track.source !== "mp3" ? searchMuzonov(fallbackQuery) : Promise.resolve([]),
    track.source !== "yt" ? searchYouTube(fallbackQuery, 3) : Promise.resolve([]),
  ]);

  const alts = [
    ...(sfRes.status === "fulfilled" ? sfRes.value : []),
    ...(mzRes.status === "fulfilled" ? mzRes.value : []),
    ...(scRes.status === "fulfilled" ? scRes.value : []),
    ...(ytRes.status === "fulfilled" ? ytRes.value : []),
  ];

  alts.sort((a, b) => scoreTrackRelevance(b, fallbackQuery) - scoreTrackRelevance(a, fallbackQuery));

  for (const alt of alts.slice(0, 4)) {
    const res = await downloadPrimaryOnly(alt, `${outBase}_alt`);
    if (res) {
      return {
        path: res.path,
        title: track.title && track.title !== "Musiqa" ? track.title : res.title,
        author: track.artist && track.artist !== "Artist" ? track.artist : res.author,
        duration: res.duration || track.duration || "",
      };
    }
  }

  return null;
}

async function fetchFullSongFromCandidates(candidates, outBase) {
  for (const cand of candidates) {
    if (!cand?.title) continue;
    const query = `${cand.artist && cand.artist !== "Artist" ? cand.artist : ""} ${cand.title}`.trim();
    const tracks = await searchMusic(query);
    for (const candidateTrack of tracks.slice(0, 3)) {
      const dl = await downloadSelectedTrack(candidateTrack, outBase);
      if (dl) {
        return {
          ...dl,
          recognizedArtist: cand.artist || dl.author,
          recognizedTitle: cand.title || dl.title,
        };
      }
    }
  }
  return null;
}

// ==========================================
// 6. VIDEO / LINK YUKLOVCHI (INSTAGRAM + TIKTOK + YOUTUBE SHORTS)
// ==========================================

function extractInstagramInfo(text) {
  const shareMatch = text.match(
    /(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|instagr\.am)\/(share\/[A-Za-z0-9_/-]+)/i
  );
  if (shareMatch) {
    return {
      isShare: true,
      url: `https://www.instagram.com/${shareMatch[1]}`,
      kind: "reel",
      shortcode: null,
    };
  }
  const directMatch = text.match(
    /(?:https?:\/\/)?(?:www\.)?(?:instagram\.com|instagr\.am)\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i
  );
  if (directMatch) {
    const rawKind = directMatch[1].toLowerCase();
    const kind = rawKind === "reels" ? "reel" : rawKind;
    const shortcode = directMatch[2];
    return {
      isShare: false,
      url: `https://www.instagram.com/${kind}/${shortcode}/`,
      kind,
      shortcode,
    };
  }
  return null;
}

function extractVideoPlatformUrl(text) {
  const m = text.match(
    /https?:\/\/(?:www\.|vm\.|vt\.|m\.)?(?:tiktok\.com\/[^\s]+|youtube\.com\/(?:shorts\/|watch\?v=)[^\s]+|youtu\.be\/[^\s]+)/i
  );
  return m ? m[0] : null;
}

async function resolveInstagramShare(info) {
  if (!info.isShare) return info;
  try {
    const res = await axios.get(info.url, {
      headers: { "User-Agent": UA_BROWSER },
      maxRedirects: 5,
      timeout: 10000,
      validateStatus: () => true,
    });
    const finalUrl = res.request?.res?.responseUrl || res.headers?.location || "";
    const resolved = extractInstagramInfo(finalUrl);
    if (resolved && !resolved.isShare) return resolved;
  } catch (_) {}
  return info;
}

async function downloadUrlToFile(url, outPath, headers = {}, timeoutMs = 25000) {
  const res = await axios({
    url,
    method: "GET",
    responseType: "stream",
    headers: { "User-Agent": UA_BROWSER, ...headers },
    timeout: timeoutMs,
    maxRedirects: 5,
  });
  const ct = String(res.headers["content-type"] || "").toLowerCase();
  if (ct.includes("text/html")) {
    res.data.destroy();
    return null;
  }
  const writer = fs.createWriteStream(outPath);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      res.data.destroy();
      writer.destroy();
      reject(new Error("Stream timeout"));
    }, timeoutMs + 10000);
    res.data.pipe(writer);
    writer.on("finish", () => {
      clearTimeout(timer);
      resolve();
    });
    res.data.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    writer.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 5000) {
    return { path: outPath, contentType: ct };
  }
  safeUnlink(outPath);
  return null;
}

async function fetchViaProxyHost(host, kind, shortcode) {
  const targetUrl = `https://${host}/${kind}/${shortcode}/`;
  const res = await axios.get(targetUrl, {
    headers: { "User-Agent": UA_TG_BOT },
    responseType: "arraybuffer",
    timeout: 20000,
    maxRedirects: 5,
  });
  const ct = String(res.headers["content-type"] || "").toLowerCase();
  const buf = Buffer.from(res.data);

  if (ct.startsWith("video/") && buf.length > 50000) {
    const filePath = uniqueTmp("ig_vid", ".mp4");
    fs.writeFileSync(filePath, buf);
    return [{ type: "video", localFile: filePath }];
  }
  if (ct.startsWith("image/") && buf.length > 5000) {
    const filePath = uniqueTmp("ig_img", ".jpg");
    fs.writeFileSync(filePath, buf);
    return [{ type: "image", localFile: filePath }];
  }

  const html = buf.toString("utf8");
  const vidMatch =
    html.match(/property=["']og:video(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:video(?::secure_url)?["']/i);
  if (vidMatch && vidMatch[1]) {
    const rawHref = vidMatch[1].replace(/&amp;/g, "&");
    const mediaUrl = rawHref.startsWith("http") ? rawHref : `https://${host}${rawHref}`;
    const filePath = uniqueTmp("ig_vid", ".mp4");
    const dl = await downloadUrlToFile(mediaUrl, filePath, { "User-Agent": UA_TG_BOT }, 25000);
    if (dl && fs.statSync(dl.path).size > 50000) {
      return [{ type: "video", localFile: dl.path, url: mediaUrl }];
    }
  }

  const imgMatch =
    html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if (imgMatch && imgMatch[1] && !imgMatch[1].includes("favicon")) {
    const rawHref = imgMatch[1].replace(/&amp;/g, "&");
    const mediaUrl = rawHref.startsWith("http") ? rawHref : `https://${host}${rawHref}`;
    const filePath = uniqueTmp("ig_img", ".jpg");
    const dl = await downloadUrlToFile(mediaUrl, filePath, { "User-Agent": UA_TG_BOT }, 15000);
    if (dl && fs.statSync(dl.path).size > 5000) {
      return [{ type: "image", localFile: dl.path, url: mediaUrl }];
    }
  }

  return null;
}

async function fetchInstagramMedia(rawInfo) {
  const info = await resolveInstagramShare(rawInfo);
  const { kind, shortcode, url } = info;

  if (shortcode) {
    for (const host of ["kkinstagram.com", "eeinstagram.com"]) {
      try {
        const items = await fetchViaProxyHost(host, kind, shortcode);
        if (items?.length) return { info, items };
      } catch (_) {}
    }
  }

  try {
    const igData = await instagramGetUrl(url, { retries: 1, delay: 800 });
    const details = igData?.media_details || [];
    if (details.length > 0) {
      const items = [];
      for (const d of details.slice(0, 5)) {
        const isVid = d.type === "video";
        const filePath = uniqueTmp(isVid ? "ig_vid" : "ig_img", isVid ? ".mp4" : ".jpg");
        const dl = await downloadUrlToFile(d.url, filePath, {}, 25000).catch(() => null);
        if (dl) items.push({ type: isVid ? "video" : "image", localFile: dl.path, url: d.url });
      }
      if (items.length > 0) return { info, items };
    }
  } catch (_) {}

  try {
    const outBase = uniqueTmp("ig_ytdlp");
    await runSpawn(YTDLP_BIN, ["--no-warnings", "-f", "mp4/b", "-o", `${outBase}.%(ext)s`, url], 32000);
    for (const ext of [".mp4", ".mkv", ".webm"]) {
      const f = `${outBase}${ext}`;
      if (fs.existsSync(f) && fs.statSync(f).size > 50000) {
        return { info, items: [{ type: "video", localFile: f }] };
      }
    }
  } catch (_) {}

  if (RAPIDAPI_KEY) {
    try {
      const response = await axios.get(
        `https://${RAPIDAPI_HOST}/convert?url=${encodeURIComponent(url)}`,
        {
          headers: {
            "x-rapidapi-host": RAPIDAPI_HOST,
            "x-rapidapi-key": RAPIDAPI_KEY,
          },
          timeout: 20000,
        }
      );
      const mediaList = response.data?.media || [];
      if (mediaList.length > 0) {
        const items = [];
        for (const m of mediaList.slice(0, 5)) {
          const isVid = m.type === "video";
          const filePath = uniqueTmp(isVid ? "ig_vid" : "ig_img", isVid ? ".mp4" : ".jpg");
          const dl = await downloadUrlToFile(m.url, filePath, {}, 25000).catch(() => null);
          if (dl) items.push({ type: isVid ? "video" : "image", localFile: dl.path, url: m.url });
        }
        if (items.length > 0) return { info, items };
      }
    } catch (_) {}
  }

  return { info, items: [] };
}

async function fetchExternalVideoUrl(videoUrl) {
  const outBase = uniqueTmp("ext_vid");
  await runSpawn(
    YTDLP_BIN,
    [
      "--no-warnings",
      "--no-playlist",
      "--js-runtimes",
      `node:${process.execPath}`,
      "--max-filesize",
      "48M",
      "-f",
      "mp4[filesize<48M]/b[ext=mp4]/b",
      "--merge-output-format",
      "mp4",
      "-o",
      `${outBase}.%(ext)s`,
      videoUrl,
    ],
    45000
  );
  for (const ext of [".mp4", ".mkv", ".webm"]) {
    const f = `${outBase}${ext}`;
    if (fs.existsSync(f) && fs.statSync(f).size > 40000) return f;
  }
  return null;
}

async function extractAudioFromVideo(videoPath, audioOutPath) {
  let r = await runSpawn(
    FFMPEG_BIN,
    ["-i", videoPath, "-vn", "-c:a", "copy", "-movflags", "+faststart", audioOutPath, "-y"],
    25000
  );
  if (r.ok && fs.existsSync(audioOutPath) && fs.statSync(audioOutPath).size > 4000) {
    return audioOutPath;
  }
  const mp3Out = audioOutPath.replace(/\.[^.]+$/, ".mp3");
  r = await runSpawn(
    FFMPEG_BIN,
    ["-i", videoPath, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", mp3Out, "-y"],
    30000
  );
  if (r.ok && fs.existsSync(mp3Out) && fs.statSync(mp3Out).size > 4000) {
    return mp3Out;
  }
  return null;
}

async function downloadTelegramFileById(api, fileId, outPath) {
  try {
    const fileInfo = await api.getFile(fileId);
    if (!fileInfo?.file_path) return null;
    const tgUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${fileInfo.file_path}`;
    const res = await axios.get(tgUrl, { responseType: "arraybuffer", timeout: 25000 });
    fs.writeFileSync(outPath, Buffer.from(res.data));
    return fs.existsSync(outPath) && fs.statSync(outPath).size > 2000 ? outPath : null;
  } catch (_) {
    safeUnlink(outPath);
    return null;
  }
}

// ==========================================
// 7. MUSIQA ANIQLASH (TO'G'RILANGAN KO'P-OYNALI SHAZAM + AudD + WHISPER LYRICS)
// ==========================================

async function recognizeSnippetViaShazam(snippetPath) {
  let signatures = [];
  try {
    const bytes = fs.readFileSync(snippetPath);
    signatures = shazamioCore.recognizeBytes(bytes, 0, Number.MAX_SAFE_INTEGER);
    const shazam = new Shazam();

    // MUHIM: node-shazam kutubxonasidagi Math.floor(len/2) xatosisiz barcha haqiqiy imzolarni tekshiramiz!
    const validSigs = signatures.filter((s) => s && s.samplems >= 2400);
    for (const sig of validSigs.slice(0, 3)) {
      const endpointUrl = new URL(shazam.endpoint.url());
      for (const [k, v] of Object.entries(shazam.endpoint.params())) {
        endpointUrl.searchParams.append(k, v);
      }
      const payload = {
        timezone: "Europe/Paris",
        signature: {
          uri: sig.uri,
          samplems: sig.samplems,
        },
        timestamp: Date.now(),
        context: {},
        geolocation: {},
      };
      const res = await axios.post(endpointUrl.toString(), payload, {
        headers: {
          ...shazam.headers("en-US"),
          "Content-Type": "application/json",
        },
        timeout: 8000,
      });
      if (res.data?.track?.title) {
        return {
          title: decodeHtmlEntities(res.data.track.title),
          artist: decodeHtmlEntities(res.data.track.subtitle || "Artist"),
          provider: "shazam",
        };
      }
    }
  } catch (e) {
    console.error("Shazam direct xatosi:", e.message);
  } finally {
    for (const sig of signatures) {
      try {
        sig.free();
      } catch (_) {}
    }
  }
  return null;
}

async function recognizeSnippetViaAudd(snippetPath) {
  if (!AUDD_TOKEN) return null;
  try {
    const form = new FormData();
    form.append("api_token", AUDD_TOKEN);
    form.append("file", fs.createReadStream(snippetPath));
    const auddRes = await axios.post("https://api.audd.io/", form, {
      headers: form.getHeaders(),
      timeout: 8000,
    });
    if (auddRes.data?.status === "success" && auddRes.data?.result?.title) {
      return {
        title: decodeHtmlEntities(auddRes.data.result.title),
        artist: decodeHtmlEntities(auddRes.data.result.artist || "Artist"),
        provider: "audd",
      };
    }
  } catch (_) {}
  return null;
}

async function recognizeSongCandidates(audioPath) {
  const totalDur = await getAudioDurationSec(audioPath);
  const offsets = [0];
  if (totalDur >= 18) {
    offsets.push(Math.max(2, Math.floor(totalDur * 0.35)));
  }
  if (totalDur >= 32) {
    offsets.push(Math.floor(totalDur * 0.65));
  }

  const candidates = [];
  const addCandidate = (c) => {
    if (!c?.title) return;
    const key = `${normalizeText(c.artist)}::${normalizeText(c.title)}`;
    if (!candidates.some((x) => `${normalizeText(x.artist)}::${normalizeText(x.title)}` === key)) {
      candidates.push(c);
    }
  };

  for (let i = 0; i < offsets.length; i++) {
    const startSec = offsets[i];
    const snip = uniqueTmp(`snip_${i}`, ".mp3");
    try {
      await runSpawn(
        FFMPEG_BIN,
        [
          "-ss",
          String(startSec),
          "-t",
          "12",
          "-i",
          audioPath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "44100",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "128k",
          snip,
          "-y",
        ],
        15000
      );
      if (!fs.existsSync(snip) || fs.statSync(snip).size < 4000) continue;

      // 1-oynada Shazam va AudD ni parallel tekshiramiz (Shazam birinchi ustuvorlikda!)
      if (i === 0) {
        const [shz, audd] = await Promise.all([
          recognizeSnippetViaShazam(snip),
          recognizeSnippetViaAudd(snip),
        ]);
        if (shz) addCandidate(shz);
        if (audd) addCandidate(audd);
        if (shz) break; // Shazam topgan bo'lsa keyingi oynalarga hojat yo'q
      } else {
        const shz = await recognizeSnippetViaShazam(snip);
        if (shz) {
          // Keyingi oynada Shazam topgan natijani ro'yxat boshiga qo'yamiz
          candidates.unshift(shz);
          break;
        }
      }
    } finally {
      safeUnlink(snip);
    }
  }

  // 3-bosqich zaxira: Agar Shazam ham, AudD ham topa olmasa — Whisper AI matni orqali qo'shiq qidirish!
  if (candidates.length === 0) {
    const transcript = await transcribeSpeech(audioPath);
    if (transcript && transcript.split(/\s+/).length >= 3) {
      const canon = await resolveCanonicalTracks(transcript.slice(0, 120));
      if (canon[0]) {
        addCandidate({
          title: canon[0].title,
          artist: canon[0].artist,
          provider: "lyrics_ai",
        });
      }
    }
  }

  return candidates;
}

async function fetchLyrics(artist, title) {
  try {
    const r = await axios.get("https://lrclib.net/api/search", {
      params: { q: `${artist} ${title}`.trim() },
      headers: { "User-Agent": "InstaMediaProBot/3.0" },
      timeout: 6000,
    });
    if (Array.isArray(r.data)) {
      const withLyrics = r.data.find((x) => x.plainLyrics && x.plainLyrics.trim().length > 20);
      if (withLyrics) return withLyrics.plainLyrics.trim();
    }
  } catch (_) {}

  if (AUDD_TOKEN) {
    try {
      const lRes = await axios.get("https://api.audd.io/findLyrics/", {
        params: { api_token: AUDD_TOKEN, q: `${artist} ${title}`.trim() },
        timeout: 6000,
      });
      if (lRes.data?.result?.[0]?.lyrics) {
        return String(lRes.data.result[0].lyrics).trim();
      }
    } catch (_) {}
  }

  return null;
}

async function transcribeSpeech(audioPath) {
  const wavPath = uniqueTmp("whisper", ".wav");
  try {
    if (!fs.existsSync(WHISPER_MODEL)) return null;

    await runSpawn(
      FFMPEG_BIN,
      ["-i", audioPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavPath, "-y"],
      25000
    );
    if (!fs.existsSync(wavPath)) return null;

    const r = await runSpawn(
      WHISPER_BIN,
      ["-m", WHISPER_MODEL, "-f", wavPath, "-l", "auto", "-t", "2", "-nt"],
      60000
    );

    const cleanLines = r.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length > 0 &&
          !l.startsWith("main:") &&
          !l.startsWith("whisper_") &&
          !l.startsWith("ggml_") &&
          !l.startsWith("system_info:") &&
          !/^[\[\(]\s*(music|blank_audio|applause|laughter|silence|музыка|аплодисменты|тишина)\s*[\]\)]$/i.test(l)
      );

    const text = cleanLines.join(" ").replace(/\s+/g, " ").trim();
    return text.length >= 2 ? text : null;
  } catch (_) {
    return null;
  } finally {
    safeUnlink(wavPath);
  }
}

// ==========================================
// 8. TELEGRAM BOT HANDLERLARI
// ==========================================

async function sendMediaWithAudioAndButtons(ctx, videoPath, mediaCacheKey, labelTitle = "Video") {
  let audioFileId = null;
  let extractedAudioPath = null;

  try {
    extractedAudioPath = await extractAudioFromVideo(videoPath, uniqueTmp("vid_aud", ".m4a"));
  } catch (_) {}

  const refId =
    mediaCacheKey || `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const keyboard = new InlineKeyboard()
    .text("📝 Video matni (AI)", `text:${refId}`)
    .text("🎵 Asl toʻliq musiqa", `music:${refId}`);

  const sentVid = await ctx.replyWithVideo(new InputFile(videoPath, "Video.mp4"), {
    caption: `🎬 <b>${escapeHtml(labelTitle)}</b>\n\n🤖 @InstaMediaPro_bot`,
    reply_markup: keyboard,
    supports_streaming: true,
    parse_mode: "HTML",
  });

  if (extractedAudioPath && fs.existsSync(extractedAudioPath)) {
    try {
      const ext = path.extname(extractedAudioPath) || ".m4a";
      const sentAud = await ctx.replyWithAudio(new InputFile(extractedAudioPath, `Video_Musiqasi${ext}`), {
        caption: `🎙 <b>Videodagi musiqa (Audio)</b>\n\n🤖 @InstaMediaPro_bot`,
        title: "Videodagi Musiqa",
        performer: "Original Audio",
        parse_mode: "HTML",
      });
      audioFileId = sentAud?.audio?.file_id || null;
    } catch (_) {}
    safeUnlink(extractedAudioPath);
  }

  rememberMap(
    mediaStore,
    refId,
    {
      audioFileId,
      videoFileId: sentVid?.video?.file_id || null,
      createdAt: Date.now(),
    },
    600
  );
}

async function handleVoiceOrMediaRecognition(ctx) {
  const mediaObj =
    ctx.message.voice || ctx.message.audio || ctx.message.video || ctx.message.video_note;
  if (!mediaObj?.file_id) return;

  if (mediaObj.file_size && mediaObj.file_size > 20 * 1024 * 1024) {
    return ctx.reply("⚠️ Fayl hajmi 20 MB dan katta. Iltimos, qisqaroq ovoz yoki video parcha yuboring.");
  }

  const waitMsg = await ctx.reply("🎧 Musiqa tinglanmoqda va aniqlanmoqda (Shazam AI)...");
  const rawPath = uniqueTmp("user_media", ".bin");
  const fullSongBase = uniqueTmp("shazam_full");

  try {
    const dlPath = await downloadTelegramFileById(ctx.api, mediaObj.file_id, rawPath);
    if (!dlPath) {
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      return ctx.reply("❌ Faylni o‘qib bo‘lmadi. Qaytadan yuborib ko‘ring.");
    }

    const candidates = await recognizeSongCandidates(dlPath);
    if (!candidates.length) {
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      return ctx.reply(
        "❌ Ushbu ovoz/videodagi musiqa aniqlanmadi. Musiqa aniqroq eshitilgan 5–15 soniyalik joyini yuborib ko‘ring yoki qo‘shiq nomini/so‘zlarini yozing."
      );
    }

    const topMatch = candidates[0];
    await ctx.api
      .editMessageText(
        ctx.chat.id,
        waitMsg.message_id,
        `🎵 Topildi: <b>${escapeHtml(topMatch.artist)} — ${escapeHtml(topMatch.title)}</b>\n📥 Toʻliq original versiyasi yuklanmoqda...`,
        { parse_mode: "HTML" }
      )
      .catch(() => {});

    const songFile = await fetchFullSongFromCandidates(candidates, fullSongBase);
    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});

    const finalArtist = songFile?.recognizedArtist || topMatch.artist;
    const finalTitle = songFile?.recognizedTitle || topMatch.title;
    const lyrKey = `l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    rememberMap(mediaStore, lyrKey, { artist: finalArtist, title: finalTitle, createdAt: Date.now() }, 600);
    const lyrKb = new InlineKeyboard().text("📝 Qoʻshiq matni", `lyrics:${lyrKey}`);

    if (songFile && fs.existsSync(songFile.path)) {
      const ext = path.extname(songFile.path) || ".mp3";
      const fileName = `${sanitizeFilename(`${finalArtist} - ${finalTitle}`)}${ext}`;
      await ctx.replyWithAudio(new InputFile(songFile.path, fileName), {
        caption:
          `🎵 <b>${escapeHtml(finalTitle)}</b>\n` +
          `👤 <b>Ijrochi:</b> ${escapeHtml(finalArtist)}\n\n` +
          `🤖 @InstaMediaPro_bot`,
        title: finalTitle,
        performer: finalArtist,
        reply_markup: lyrKb,
        parse_mode: "HTML",
      });
      safeUnlink(songFile.path);
    } else {
      await ctx.reply(
        `🎵 Musiqa aniqlandi: <b>${escapeHtml(finalArtist)} — ${escapeHtml(finalTitle)}</b>`,
        { reply_markup: lyrKb, parse_mode: "HTML" }
      );
    }
  } catch (e) {
    console.error("Ovoz/video Shazam xatosi:", e.message);
    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    await ctx.reply("❌ Musiqani aniqlashda xatolik yuz berdi.");
  } finally {
    safeUnlink(rawPath);
  }
}

async function handleCallbackQuery(ctx) {
  const data = ctx.callbackQuery.data || "";
  console.log(`🔘 Tugma bosildi [${ctx.from?.id} - ${ctx.from?.first_name}]: "${data}"`);

  // ==========================================
  // A) QO'SHIQ MATNI TUGMASI (lyrics:key)
  // ==========================================
  if (data.startsWith("lyrics:")) {
    const key = data.slice(7);
    const saved = mediaStore.get(key);
    if (!saved?.title) {
      return ctx.answerCallbackQuery({ text: "⚠️ Ma'lumot eskirgan.", show_alert: true });
    }
    await ctx.answerCallbackQuery({ text: "📝 Qoʻshiq matni qidirilmoqda..." }).catch(() => {});
    const lyrics = await fetchLyrics(saved.artist, saved.title);
    if (!lyrics) {
      return ctx.reply(
        `ℹ️ <b>${escapeHtml(saved.artist)} — ${escapeHtml(saved.title)}</b> qoʻshigʻining matni bazada topilmadi.`,
        { parse_mode: "HTML" }
      );
    }
    return ctx.reply(
      `📝 <b>${escapeHtml(saved.artist)} — ${escapeHtml(saved.title)}:</b>\n\n` +
        `${escapeHtml(lyrics.slice(0, 3600))}\n\n` +
        `🤖 @InstaMediaPro_bot`,
      { parse_mode: "HTML" }
    );
  }

  // ==========================================
  // B) MUSIQA YUKLASH TUGMALARI (sf:id | sc:id | yt:id | dl:id | ms:searchId:idx)
  // ==========================================
  if (
    data.startsWith("sf:") ||
    data.startsWith("sc:") ||
    data.startsWith("yt:") ||
    data.startsWith("dl:") ||
    data.startsWith("ms:") ||
    data.startsWith("dltrack:")
  ) {
    let track = null;

    if (data.startsWith("sf:")) {
      const sfId = data.slice(3);
      track = sfTrackCache.get(sfId) || (await fetchSefonTrackById(sfId)) || {
        source: "sf",
        id: `sf_${sfId}`,
        sfId,
        title: "Musiqa",
        artist: "Artist",
        duration: "",
      };
    } else if (data.startsWith("sc:")) {
      const scId = data.slice(3);
      track = scTrackCache.get(scId) || (await fetchSoundCloudTrackById(scId)) || {
        source: "sc",
        id: `sc_${scId}`,
        scId,
        title: "Musiqa",
        artist: "Artist",
        duration: "",
      };
    } else if (data.startsWith("yt:") || data.startsWith("dl:")) {
      const videoId = data.slice(3);
      track = {
        source: "yt",
        id: `yt_${videoId}`,
        videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        title: "Musiqa",
        artist: "Artist",
        duration: "",
      };
      try {
        const vInfo = await yts({ videoId });
        if (vInfo?.title) {
          const rawAuthor = (vInfo.author?.name || "Artist").replace(/\s*-\s*Topic$/i, "");
          const sp = splitArtistFromTitleIfNeeded(vInfo.title, rawAuthor);
          track.title = sp.title;
          track.artist = sp.artist;
          track.duration = vInfo.duration?.timestamp || "";
        }
      } catch (_) {}
    } else {
      const [, searchId, idxStr] = data.split(":");
      const idx = parseInt(idxStr, 10);
      const saved = mediaStore.get(searchId);
      if (saved?.tracks?.[idx]) track = saved.tracks[idx];
    }

    if (!track) {
      return ctx.answerCallbackQuery({
        text: "⚠️ Qidiruv natijasi eskirgan. Qo‘shiq nomini qaytadan yozing.",
        show_alert: true,
      });
    }

    await ctx.answerCallbackQuery({ text: "⏳ Musiqa yuklanmoqda..." }).catch(() => {});

    const cacheKey = track.id;
    const cachedFileId = cacheKey ? audioFileIdCache.get(cacheKey) : null;
    if (cachedFileId) {
      try {
        await ctx.replyWithAudio(cachedFileId, {
          caption:
            `🎵 <b>${escapeHtml(track.title)}</b>\n` +
            (track.duration ? `⏱ <b>Davomiyligi:</b> ${escapeHtml(track.duration)}\n` : "") +
            `👤 <b>Ijrochi:</b> ${escapeHtml(track.artist)}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          parse_mode: "HTML",
        });
        return;
      } catch (_) {
        audioFileIdCache.delete(cacheKey);
      }
    }

    const displayLabel =
      track.title && track.title !== "Musiqa"
        ? `${track.artist && track.artist !== "Artist" ? `${track.artist} — ` : ""}${track.title}`
        : "Musiqa";
    const statusMsg = await ctx.reply(`📥 <b>Yuklanmoqda:</b> ${escapeHtml(displayLabel)}...`, {
      parse_mode: "HTML",
    });
    ctx.replyWithChatAction("upload_voice").catch(() => {});

    const outBase = uniqueTmp("track");
    let musicInfo = null;
    try {
      musicInfo = await downloadSelectedTrack(track, outBase);
      if (musicInfo && fs.existsSync(musicInfo.path)) {
        const finalTitle = musicInfo.title || track.title || "Musiqa";
        const finalAuthor = musicInfo.author || track.artist || "Artist";
        const finalDuration = musicInfo.duration || track.duration || "";
        const ext = path.extname(musicInfo.path) || ".mp3";
        const fileName = `${sanitizeFilename(`${finalAuthor} - ${finalTitle}`)}${ext}`;

        const sent = await ctx.replyWithAudio(new InputFile(musicInfo.path, fileName), {
          caption:
            `🎵 <b>${escapeHtml(finalTitle)}</b>\n` +
            (finalDuration ? `⏱ <b>Davomiyligi:</b> ${escapeHtml(finalDuration)}\n` : "") +
            `👤 <b>Ijrochi:</b> ${escapeHtml(finalAuthor)}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          title: finalTitle,
          performer: finalAuthor,
          parse_mode: "HTML",
        });

        if (sent?.audio?.file_id && cacheKey) {
          rememberMap(audioFileIdCache, cacheKey, sent.audio.file_id, 600);
        }
        await ctx.api.deleteMessage(ctx.chat.id, statusMsg.message_id).catch(() => {});
      } else {
        await ctx.api
          .editMessageText(
            ctx.chat.id,
            statusMsg.message_id,
            "❌ Kechirasiz, ushbu musiqani yuklab bo‘lmadi. Ro‘yxatdagi boshqa raqamni tanlab ko‘ring."
          )
          .catch(() => {});
      }
    } catch (e) {
      console.error("Musiqa yuborish xatosi:", e.message);
      await ctx.api
        .editMessageText(
          ctx.chat.id,
          statusMsg.message_id,
          "❌ Musiqani yuborishda xatolik yuz berdi. Qayta urinib ko‘ring."
        )
        .catch(() => {});
    } finally {
      if (musicInfo?.path) safeUnlink(musicInfo.path);
    }
    return;
  }

  // ==========================================
  // C) VIDEO QO'SHIMCHA TUGMALARI (text:... | music:...)
  // ==========================================
  const colonIdx = data.indexOf(":");
  if (colonIdx === -1) return;
  const action = data.slice(0, colonIdx);
  const refId = data.slice(colonIdx + 1);
  if (action !== "text" && action !== "music") return;

  const savedMedia = mediaStore.get(refId);
  let igInfo = null;
  if (refId.startsWith("ig:")) {
    const parts = refId.split(":");
    const shortcode = parts[1];
    const kind = parts[2] || "reel";
    if (shortcode) {
      igInfo = {
        isShare: false,
        kind,
        shortcode,
        url: `https://www.instagram.com/${kind}/${shortcode}/`,
      };
    }
  } else if (savedMedia?.info) {
    igInfo = savedMedia.info;
  }

  if (!savedMedia && !igInfo) {
    return ctx.answerCallbackQuery({
      text: "⚠️ Ushbu media eskirgan. Havolani qayta yuboring.",
      show_alert: true,
    });
  }

  await ctx
    .answerCallbackQuery({
      text: action === "text" ? "📝 Video matni tahlil qilinmoqda..." : "🎵 Asl musiqa qidirilmoqda...",
    })
    .catch(() => {});

  const waitMsg = await ctx.reply(
    action === "text"
      ? "⏳ Video matni tayyorlanmoqda (AI)..."
      : "🔍 Videodagi asl toʻliq musiqa aniqlanmoqda (Shazam AI)..."
  );

  let videoFile = null;
  let audioFile = null;
  const fullTrackBase = uniqueTmp("fullsong");

  try {
    // 1. Avval Telegram file_id keshidan 0.3 soniyada audioni olamiz (Instagramni qayta bezovta qilmaymiz!)
    if (savedMedia?.audioFileId) {
      audioFile = await downloadTelegramFileById(
        ctx.api,
        savedMedia.audioFileId,
        uniqueTmp("cached_aud", ".m4a")
      );
    }
    if (!audioFile && savedMedia?.videoFileId) {
      const cachedVid = await downloadTelegramFileById(
        ctx.api,
        savedMedia.videoFileId,
        uniqueTmp("cached_vid", ".mp4")
      );
      if (cachedVid) {
        videoFile = cachedVid;
        audioFile = await extractAudioFromVideo(videoFile, uniqueTmp("btn_aud", ".m4a"));
      }
    }

    // 2. Agar server qayta yongan bo'lsa — Instagramdan olamiz
    if (!audioFile && igInfo) {
      const fetched = await fetchInstagramMedia(igInfo);
      const vidItem = fetched.items.find((x) => x.type === "video");
      if (vidItem?.localFile) videoFile = vidItem.localFile;
      for (const it of fetched.items) {
        if (it.localFile && it.localFile !== videoFile) safeUnlink(it.localFile);
      }
      if (videoFile && fs.existsSync(videoFile)) {
        audioFile = await extractAudioFromVideo(videoFile, uniqueTmp("btn_aud", ".m4a"));
      }
    }

    if (!audioFile || !fs.existsSync(audioFile)) {
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      return ctx.reply("❌ Videodan ovozni ajratib bo‘lmadi. Havolani qaytadan yuboring.");
    }

    if (action === "text") {
      const [speechRes, songRes] = await Promise.allSettled([
        transcribeSpeech(audioFile),
        recognizeSongCandidates(audioFile),
      ]);

      const candidates = songRes.status === "fulfilled" ? songRes.value : [];
      const recognized = candidates[0] || null;
      let lyricsText = null;
      if (recognized) {
        lyricsText = await fetchLyrics(recognized.artist, recognized.title);
      }
      const speechText = speechRes.status === "fulfilled" ? speechRes.value : null;

      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});

      if (speechText && lyricsText) {
        return await ctx.reply(
          `📝 <b>Videodagi matn (AI Transkripsiya):</b>\n` +
            `“${escapeHtml(speechText.slice(0, 1200))}”\n\n` +
            `🎵 <b>Qoʻshiq matni (${escapeHtml(recognized.artist)} — ${escapeHtml(recognized.title)}):</b>\n` +
            `${escapeHtml(lyricsText.slice(0, 2200))}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          { parse_mode: "HTML" }
        );
      }
      if (speechText) {
        return await ctx.reply(
          `📝 <b>Videodagi matn (AI Transkripsiya):</b>\n\n` +
            `“${escapeHtml(speechText.slice(0, 3600))}”\n\n` +
            `🤖 @InstaMediaPro_bot`,
          { parse_mode: "HTML" }
        );
      }
      if (lyricsText) {
        return await ctx.reply(
          `📝 <b>Qoʻshiq matni (${escapeHtml(recognized.artist)} — ${escapeHtml(recognized.title)}):</b>\n\n` +
            `${escapeHtml(lyricsText.slice(0, 3600))}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          { parse_mode: "HTML" }
        );
      }
      if (recognized) {
        return await ctx.reply(
          `🎵 Videoda <b>${escapeHtml(recognized.artist)} — ${escapeHtml(recognized.title)}</b> musiqasi aniqlandi, ammo matni bazada topilmadi.`,
          { parse_mode: "HTML" }
        );
      }
      return await ctx.reply("ℹ️ Ushbu videoda aniq nutq yoki qoʻshiq matni aniqlanmadi.");
    }

    if (action === "music") {
      const candidates = await recognizeSongCandidates(audioFile);
      if (!candidates.length) {
        await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
        return await ctx.reply("❌ Ushbu videodagi musiqa nomi aniqlanmadi (original ovoz yoki nutq bo‘lishi mumkin).");
      }

      const first = candidates[0];
      await ctx.api
        .editMessageText(
          ctx.chat.id,
          waitMsg.message_id,
          `🎵 Topildi: <b>${escapeHtml(first.artist)} — ${escapeHtml(first.title)}</b>\n📥 Toʻliq original versiyasi yuklanmoqda...`,
          { parse_mode: "HTML" }
        )
        .catch(() => {});

      const songFile = await fetchFullSongFromCandidates(candidates, fullTrackBase);
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});

      const finalArtist = songFile?.recognizedArtist || first.artist;
      const finalTitle = songFile?.recognizedTitle || first.title;

      if (songFile && fs.existsSync(songFile.path)) {
        const ext = path.extname(songFile.path) || ".mp3";
        const fileName = `${sanitizeFilename(`${finalArtist} - ${finalTitle}`)}${ext}`;
        await ctx.replyWithAudio(new InputFile(songFile.path, fileName), {
          caption:
            `🎵 <b>Toʻliq Asl Musiqa</b>\n\n` +
            `👤 <b>Artist:</b> ${escapeHtml(finalArtist)}\n` +
            `🎼 <b>Nomi:</b> ${escapeHtml(finalTitle)}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          title: finalTitle,
          performer: finalArtist,
          parse_mode: "HTML",
        });
        safeUnlink(songFile.path);
      } else {
        await ctx.reply(
          `🎵 Musiqa aniqlandi: <b>${escapeHtml(finalArtist)} — ${escapeHtml(finalTitle)}</b>\n❌ Afsus, toʻliq faylini yuklab bo‘lmadi.`,
          { parse_mode: "HTML" }
        );
      }
    }
  } catch (e) {
    console.error(`Video [${action}] tugma xatosi:`, e.message);
    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    await ctx.reply("❌ So‘rovni bajarishda xatolik yuz berdi. Qayta urinib ko‘ring.");
  } finally {
    safeUnlink(videoFile);
    safeUnlink(audioFile);
  }
}

async function handleTextMessage(ctx) {
  const text = (ctx.message.text || "").trim();
  if (!text || text.startsWith("/")) return;

  console.log(`📩 Yangi xabar [${ctx.from?.id} - ${ctx.from?.first_name}]: "${text}"`);

  const igInfo = extractInstagramInfo(text);
  const extVideoUrl = !igInfo ? extractVideoPlatformUrl(text) : null;

  // ==========================================
  // REJIM 1: TIKTOK / YOUTUBE SHORTS HAVOLASI
  // ==========================================
  if (extVideoUrl) {
    const waitMsg = await ctx.reply("⏳ Video yuklanmoqda...");
    ctx.replyWithChatAction("upload_video").catch(() => {});
    let vidPath = null;
    try {
      vidPath = await fetchExternalVideoUrl(extVideoUrl);
      if (!vidPath) {
        await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
        return ctx.reply("❌ Ushbu havoladagi videoni yuklab bo‘lmadi.");
      }
      await sendMediaWithAudioAndButtons(ctx, vidPath, null, "Yuklangan Video");
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    } catch (e) {
      console.error("TikTok/Shorts xatosi:", e.message);
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      await ctx.reply("❌ Videoni yuklashda xatolik yuz berdi.");
    } finally {
      safeUnlink(vidPath);
    }
    return;
  }

  // ==========================================
  // REJIM 2: INSTAGRAM VIDEO / REELS / RASM YUKLASH
  // ==========================================
  if (igInfo) {
    const waitMsg = await ctx.reply("⏳ Instagram media yuklanmoqda...");
    ctx.replyWithChatAction("upload_video").catch(() => {});

    const cleanupFiles = [];
    try {
      const { info, items } = await fetchInstagramMedia(igInfo);
      if (!items || items.length === 0) {
        await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
        return ctx.reply(
          "❌ Ushbu Instagram postni yuklab bo‘lmadi. Post yopiq (private) bo‘lishi yoki havola noto‘g‘ri bo‘lishi mumkin."
        );
      }

      for (const item of items) {
        if (item.localFile) cleanupFiles.push(item.localFile);

        if (item.type === "video" && item.localFile && fs.existsSync(item.localFile)) {
          const refId = info.shortcode
            ? `ig:${info.shortcode}:${info.kind || "reel"}`
            : `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          await sendMediaWithAudioAndButtons(ctx, item.localFile, refId, "Instagram Video");
        } else if (item.type === "image" && item.localFile && fs.existsSync(item.localFile)) {
          await ctx.replyWithPhoto(new InputFile(item.localFile, "Instagram_Rasm.jpg"), {
            caption: `📸 <b>Instagram Rasm</b>\n\n🤖 @InstaMediaPro_bot`,
            parse_mode: "HTML",
          });
        }
      }

      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    } catch (err) {
      console.error("Instagram yuklash xatosi:", err.message);
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      await ctx.reply("❌ Media faylni yuklashda xatolik yuz berdi.");
    } finally {
      for (const f of cleanupFiles) safeUnlink(f);
    }
    return;
  }

  // ==========================================
  // REJIM 3: ANIQ MUSIQA QIDIRUVI (NOMI, XONANDA YOKI QO'SHIQ MATNI!)
  // ==========================================
  if (/^https?:\/\//i.test(text)) {
    return ctx.reply("ℹ️ Iltimos, Instagram, TikTok yoki YouTube havolasini yuboring — yoki musiqa nomini yozing.");
  }

  const searchWait = await ctx.reply(`🔍 <b>"${escapeHtml(text)}"</b> bo‘yicha qidirilmoqda...`, {
    parse_mode: "HTML",
  });

  try {
    const tracks = await searchMusic(text);

    if (!tracks || tracks.length === 0) {
      return await ctx.api
        .editMessageText(
          ctx.chat.id,
          searchWait.message_id,
          `❌ Kechirasiz, <b>"${escapeHtml(text)}"</b> bo‘yicha musiqa topilmadi. Qo‘shiq yoki ijrochi nomini boshqacharoq yozib ko‘ring.`,
          { parse_mode: "HTML" }
        )
        .catch(() => {});
    }

    const searchId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    rememberMap(mediaStore, searchId, { tracks, createdAt: Date.now() }, 600);

    let msgText = `🎵 <b>"${escapeHtml(text)}" bo‘yicha topilgan musiqalar:</b>\n\n`;
    const keyboard = new InlineKeyboard();
    const numEmojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"];

    tracks.forEach((track, idx) => {
      const durPart = track.duration ? ` (${track.duration})` : "";
      const label =
        track.artist && !track.title.toLowerCase().includes(track.artist.toLowerCase())
          ? `${track.artist} — ${track.title}`
          : track.title;
      msgText += `${numEmojis[idx]} <b>${escapeHtml(label)}</b>${durPart}\n`;

      // Muddatsiz (stateless) tugmalar — server qayta yonsa ham ishlaydi!
      let cbData = `ms:${searchId}:${idx}`;
      if (track.source === "sf" && track.sfId) cbData = `sf:${track.sfId}`;
      else if (track.source === "sc" && track.scId) cbData = `sc:${track.scId}`;
      else if (track.source === "yt" && track.videoId) cbData = `yt:${track.videoId}`;

      keyboard.text(numEmojis[idx], cbData);
    });

    msgText += `\n👇 <i>Yuklab olish uchun pastdagi raqamni bosing:</i>`;

    await ctx.api.editMessageText(ctx.chat.id, searchWait.message_id, msgText, {
      reply_markup: keyboard,
      parse_mode: "HTML",
    });
  } catch (err) {
    console.error("Qidiruv xatosi:", err.message);
    await ctx.api
      .editMessageText(ctx.chat.id, searchWait.message_id, "❌ Qidirishda xatolik yuz berdi.")
      .catch(() => {});
  }
}

if (bot) {
  bot.command("start", async (ctx) => {
    console.log(`👋 /start [${ctx.from?.id} - ${ctx.from?.first_name}]`);
    await ctx.reply(
      `👋 <b>Assalomu alaykum, ${escapeHtml(ctx.from?.first_name || "do‘stim")}!</b>\n\n` +
        `⚡ <b>InstaMediaPro Bot v3.0</b> xizmatingizda:\n\n` +
        `1️⃣ <b>Aniq musiqa qidirish:</b>\n` +
        `   • Qoʻshiq nomi, ijrochi yoki <b>qoʻshiq matnidan parcha</b> yozing (masalan: <code>Jaloliddin</code>, <code>Miyagi Minor</code>, <code>Blinding Lights</code>, <code>uzbekcha</code>)\n` +
        `   • Bot asl (original) musiqalarni 1–5 roʻyxatda chiqaradi!\n\n` +
        `2️⃣ <b>Ovoz yoki videodan musiqani topish (Shazam):</b>\n` +
        `   • Ovozli xabar (voice), video, dumaloq video yoki audio yuboring — bot qoʻshiqni taniydi va <b>toʻliq MP3</b> faylini tashlab beradi!\n\n` +
        `3️⃣ <b>Instagram / TikTok / YouTube Shorts:</b>\n` +
        `   • Havolani yuboring — video, ajratilgan audio, <b>📝 AI matn</b> va <b>🎵 Asl toʻliq musiqa</b> bir zumda tayyor!\n\n` +
        `<i>Hoziroq qoʻshiq nomini yozib yoki havola yuborib sinab koʻring!</i>`,
      { parse_mode: "HTML" }
    );
  });

  bot.on("message:text", (ctx) => {
    handleTextMessage(ctx).catch((err) => console.error("handleTextMessage xatosi:", err.message));
  });

  bot.on(["message:voice", "message:audio", "message:video", "message:video_note"], (ctx) => {
    handleVoiceOrMediaRecognition(ctx).catch((err) =>
      console.error("handleVoiceOrMediaRecognition xatosi:", err.message)
    );
  });

  bot.on("callback_query:data", (ctx) => {
    handleCallbackQuery(ctx).catch((err) => console.error("handleCallbackQuery xatosi:", err.message));
  });

  bot.catch((err) => {
    console.error("Bot middleware xatosi:", err.message);
  });
}

// ==========================================
// AVTO-DIAGNOSTIKA VA ISHGA TUSHIRISH
// ==========================================

async function runSelfDiagnostics() {
  console.log("🩺 Server avto-diagnostikasi boshlandi...");
  try {
    const ffCheck = await runSpawn(FFMPEG_BIN, ["-version"], 5000);
    const whCheck = await runSpawn(WHISPER_BIN, ["--help"], 5000);
    console.log(
      `🩺 Tizim: ffmpeg=${ffCheck.ok ? "OK" : "MISSING"}, whisper-cli=${whCheck.ok ? "OK" : "MISSING"}, model=${
        fs.existsSync(WHISPER_MODEL) ? "OK" : "MISSING"
      }`
    );

    const tracks = await searchMusic("The Weeknd Blinding Lights");
    console.log(
      `🩺 Musiqa qidiruv ("The Weeknd Blinding Lights"): topildi=${tracks.length} -> #1 [${tracks[0]?.source}] ${tracks[0]?.artist} — ${tracks[0]?.title} (${tracks[0]?.duration})`
    );

    if (tracks[0]) {
      const testOut = uniqueTmp("diag_music");
      const dl = await downloadSelectedTrack(tracks[0], testOut);
      if (dl && fs.existsSync(dl.path)) {
        const sizeKb = Math.round(fs.statSync(dl.path).size / 1024);
        console.log(`🩺 Musiqa yuklash TEST OK: ${dl.author} - ${dl.title} (${sizeKb} KB)`);
        safeUnlink(dl.path);
      } else {
        console.error("🩺 Musiqa yuklash TEST FAIL!");
      }
    }

    const uzTracks = await searchMusic("Jaloliddin Ahmadaliyev");
    console.log(
      `🩺 O'zbekcha qidiruv TEST: topildi=${uzTracks.length} -> #1 [${uzTracks[0]?.source}] ${uzTracks[0]?.artist} — ${uzTracks[0]?.title}`
    );

    console.log("🩺 Avto-diagnostika yakunlandi!");
  } catch (e) {
    console.error("🩺 Diagnostika xatosi:", e.message);
  }
}

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`🛑 ${signal} signali qabul qilindi, bot to'xtatilmoqda...`);
  try {
    if (bgutilProc) bgutilProc.kill("SIGTERM");
  } catch (_) {}
  try {
    if (bot) await bot.stop();
  } catch (_) {}
  await resetYtdl();
  process.exit(0);
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

async function runBot() {
  if (!BOT_TOKEN || !bot) {
    console.error("❌ BOT_TOKEN topilmadi! .env yoki server environment o'zgaruvchisini tekshiring.");
    process.exit(1);
  }
  console.log(`⚡ InstaMediaPro_bot v3.0 (Node ${process.version}) ishga tushmoqda...`);
  await startBgutilServer();
  setTimeout(() => runSelfDiagnostics(), 1500);

  while (!isShuttingDown) {
    try {
      await bot.start({
        drop_pending_updates: true,
        onStart: (botInfo) => {
          console.log(`✅ @${botInfo.username} v3.0 muvaffaqiyatli ulandi va xabarlarni kutmoqda!`);
        },
      });
    } catch (err) {
      if (isShuttingDown) break;
      console.error("⚠️ bot.start xatosi:", err.message);
      console.log("⏳ 4 soniyadan so'ng qayta ulanadi...");
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
  }
}

if (require.main === module) {
  runBot();
}

module.exports = {
  searchMusic,
  downloadSelectedTrack,
  recognizeSongCandidates,
  fetchFullSongFromCandidates,
  fetchInstagramMedia,
  extractInstagramInfo,
  extractAudioFromVideo,
};
