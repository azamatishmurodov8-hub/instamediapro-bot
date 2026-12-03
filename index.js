const { Bot, InputFile, InlineKeyboard } = require("grammy");
const axios = require("axios");
const { exec, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const FormData = require("form-data");
const yts = require("yt-search");
const { Ytdl, chooseFormat, createPoTokenProvider } = require("@distube/ytdl-core");
const { instagramGetUrl } = require("instagram-url-direct");

const BOT_TOKEN = process.env.BOT_TOKEN || "9116531079:AAH5SvgJ54BQFGraDar5vsurix_txhjRiTI";
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || "3060c13eb0msh0e38d762e05eff2p17e1ccjsn142f3fe89ca7";
const RAPIDAPI_HOST = "instagram-downloader-download-instagram-stories-videos4.p.rapidapi.com";
const AUDD_TOKEN = process.env.AUDD_TOKEN || "45bfa4f2c8d79ff031413aff5f1f9657";

const FFMPEG_BIN =
  process.env.FFMPEG_BIN ||
  (fs.existsSync("/opt/homebrew/bin/ffmpeg") ? "/opt/homebrew/bin/ffmpeg" : "ffmpeg");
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
  : fs.existsSync("/usr/bin/yt-dlp")
  ? "/usr/bin/yt-dlp"
  : "yt-dlp";
const TMP_DIR = path.join(__dirname, "tmp");
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA_TG_BOT = "TelegramBot (like TwitterBot)";

const bot = new Bot(BOT_TOKEN);
const mediaStore = new Map();
const scTrackCache = new Map();
const audioFileIdCache = new Map();

console.log(`⚡ InstaMediaPro_bot v2.0 (Node ${process.version}) ishga tushmoqda...`);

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
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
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

function sanitizeFilename(str) {
  const clean = String(str || "Musiqa")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return clean || "Musiqa";
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function runExec(cmd, timeoutMs = 45000) {
  return new Promise((resolve) => {
    exec(cmd, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, err, stdout: stdout || "", stderr: stderr || "" });
    });
  });
}

function uniqueTmp(prefix, ext = "") {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return path.join(TMP_DIR, `${prefix}_${id}${ext}`);
}

function rememberFileId(key, fileId) {
  if (!key || !fileId) return;
  if (audioFileIdCache.size >= 500) {
    const firstKey = audioFileIdCache.keys().next().value;
    audioFileIdCache.delete(firstKey);
  }
  audioFileIdCache.set(key, fileId);
}

// Xotira va vaqtinchalik fayllarni har 15 daqiqada tozalash
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of mediaStore.entries()) {
    if (now - (v.createdAt || 0) > 2 * 60 * 60 * 1000) {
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
}, 15 * 60 * 1000);

// ==========================================
// 1. SOUNDCLOUD ENGINE (BEPUL, CHEKSIZ, BOT-BLOKSIZ)
// ==========================================

let cachedScClientId = null;
let cachedScClientIdTime = 0;

async function getSoundCloudClientId(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedScClientId && now - cachedScClientIdTime < 12 * 60 * 60 * 1000) {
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

function mapSoundCloudTrack(t) {
  const durSec = Math.round((t.duration || 0) / 1000);
  const rawTitle = decodeHtmlEntities(t.title || "Musiqa");
  const rawArtist = decodeHtmlEntities(t.publisher_metadata?.artist || t.user?.username || "Artist");
  const mapped = {
    source: "sc",
    id: `sc_${t.id}`,
    scId: String(t.id),
    title: rawTitle,
    artist: rawArtist,
    duration: formatDuration(durSec),
    durationSec: durSec,
    scTrack: t,
  };
  if (scTrackCache.size >= 500) {
    scTrackCache.delete(scTrackCache.keys().next().value);
  }
  scTrackCache.set(mapped.scId, mapped);
  return mapped;
}

async function searchSoundCloud(query, limit = 10) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const cid = await getSoundCloudClientId(attempt === 1);
    if (!cid) return [];
    try {
      const res = await axios.get("https://api-v2.soundcloud.com/search/tracks", {
        params: { q: query, client_id: cid, limit: Math.max(limit, 12) },
        headers: { "User-Agent": UA_BROWSER },
        timeout: 8000,
      });
      const list = Array.isArray(res.data?.collection) ? res.data.collection : [];
      const playable = list.filter((t) => {
        if (!t || !t.id) return false;
        const durSec = (t.duration || 0) / 1000;
        if (durSec < 30 || durSec > 660) return false; // 30s..11min (2 soatlik mikslarsiz)
        if (t.policy === "SNIP" || t.policy === "BLOCK") return false;
        const trans = (t.media?.transcodings || []).filter(
          (x) => !x.snipped && x.format?.mime_type !== "audio/mpegurl"
        );
        return trans.length > 0;
      });
      return playable.slice(0, limit).map(mapSoundCloudTrack);
    } catch (e) {
      const status = e.response?.status;
      if ((status === 401 || status === 403) && attempt === 0) {
        continue;
      }
      console.error("SoundCloud qidiruv xatosi:", e.message);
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

    const validTrans = scTrack.media.transcodings.filter(
      (x) => !x.snipped && x.format?.mime_type !== "audio/mpegurl"
    );
    if (!validTrans.length) return null;

    // Eng tez va sifatli format tanlash: 1) Progressive MP3, 2) AAC 160k HLS, 3) MP3 HLS, 4) boshqa HLS
    const chosen =
      validTrans.find((x) => x.format?.protocol === "progressive" && x.format?.mime_type?.includes("mpeg")) ||
      validTrans.find((x) => x.format?.protocol === "progressive") ||
      validTrans.find((x) => x.preset === "aac_160k") ||
      validTrans.find((x) => x.format?.mime_type?.includes("mp4")) ||
      validTrans.find((x) => x.format?.mime_type?.includes("mpeg")) ||
      validTrans[0];

    try {
      const sRes = await axios.get(chosen.url, {
        params: { client_id: cid },
        headers: { "User-Agent": UA_BROWSER },
        timeout: 10000,
      });
      const streamUrl = sRes.data?.url;
      if (!streamUrl) continue;

      const isMp3 = chosen.format?.mime_type?.includes("mpeg");
      const outPath = isMp3 ? `${outBase}.mp3` : `${outBase}.m4a`;

      if (chosen.format?.protocol === "progressive") {
        const dl = await axios.get(streamUrl, {
          headers: { "User-Agent": UA_BROWSER },
          responseType: "arraybuffer",
          timeout: 30000,
        });
        fs.writeFileSync(outPath, Buffer.from(dl.data));
      } else {
        // 12x parallel HLS segment yuklash — 10 barobar tezroq!
        const m3u8Res = await axios.get(streamUrl, {
          headers: { "User-Agent": UA_BROWSER },
          timeout: 10000,
        });
        const lines = String(m3u8Res.data)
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

        const rawPath = `${outBase}.raw`;
        fs.writeFileSync(rawPath, Buffer.concat(buffers));

        const remuxCmd = isMp3
          ? `"${FFMPEG_BIN}" -i "${rawPath}" -vn -c:a copy "${outPath}" -y`
          : `"${FFMPEG_BIN}" -i "${rawPath}" -vn -c:a copy -movflags +faststart "${outPath}" -y`;
        const r = await runExec(remuxCmd, 25000);
        safeUnlink(rawPath);

        if (!r.ok || !fs.existsSync(outPath)) {
          // Agar copy o'xshamasa qayta kodlash
          const rawRetry = `${outBase}.raw2`;
          fs.writeFileSync(rawRetry, Buffer.concat(buffers));
          await runExec(`"${FFMPEG_BIN}" -i "${rawRetry}" -vn -c:a libmp3lame -b:a 192k "${outBase}.mp3" -y`, 30000);
          safeUnlink(rawRetry);
          if (fs.existsSync(`${outBase}.mp3`) && fs.statSync(`${outBase}.mp3`).size > 50000) {
            return {
              path: `${outBase}.mp3`,
              title: track.title,
              author: track.artist,
              duration: track.duration,
            };
          }
        }
      }

      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 50000) {
        return {
          path: outPath,
          title: track.title,
          author: track.artist,
          duration: track.duration,
        };
      }
    } catch (e) {
      const status = e.response?.status;
      if ((status === 401 || status === 403) && attempt === 0) continue;
      console.error("SoundCloud yuklash xatosi:", e.message);
    }
  }
  return null;
}

// ==========================================
// 2. UZHITS.NET & MUZONOV.NET (TO'G'RIDAN-TO'G'RI 320KBPS MP3)
// ==========================================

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
      url,
      referer: "https://uzhits.net/",
    });
  }
  return results;
}

async function searchUzhits(query, useHomepage = false) {
  try {
    const url = useHomepage
      ? "https://uzhits.net/"
      : `https://uzhits.net/index.php?do=search&subaction=search&story=${encodeURIComponent(query)}`;
    const res = await axios.get(url, {
      headers: { "User-Agent": UA_BROWSER },
      timeout: 7000,
    });
    return parseUzhitsHtml(String(res.data)).slice(0, 10);
  } catch (e) {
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

    const artist = decodeHtmlEntities((artistMatch?.[1] || "Artist").replace(/<[^>]+>/g, ""));
    const title = decodeHtmlEntities((songMatch?.[1] || "Musiqa").replace(/<[^>]+>/g, ""));
    const duration = durMatch ? durMatch[1] : "";

    results.push({
      source: "mp3",
      id: `mz_${Buffer.from(url).toString("base64url").slice(-16)}`,
      title,
      artist,
      duration,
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
      timeout: 7000,
    });
    return parseMuzonovHtml(String(res.data)).slice(0, 10);
  } catch (e) {
    return [];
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
        Referer: track.referer || "https://uzhits.net/",
      },
      timeout: 25000,
      maxContentLength: 45 * 1024 * 1024,
    });
    const buf = Buffer.from(res.data);
    // Haqiqiy audio fayl ekanini tekshirish (HTML yoki xato sahifa emas!)
    const headStr = buf.slice(0, 64).toString("utf8").toLowerCase();
    if (buf.length < 80000 || headStr.includes("<html") || headStr.includes("<!doctype")) {
      return null;
    }
    fs.writeFileSync(outPath, buf);
    return {
      path: outPath,
      title: track.title,
      author: track.artist,
      duration: track.duration || "",
    };
  } catch (e) {
    console.error("Direct MP3 yuklash xatosi:", e.message);
    safeUnlink(outPath);
    return null;
  }
}

// ==========================================
// 3. YOUTUBE ZAXIRA ENGINE (yt-dlp + @distube/ytdl-core)
// ==========================================

let poTokenProvider = null;
let ytdlClient = null;

async function getYtdl() {
  if (!ytdlClient) {
    try {
      poTokenProvider = await createPoTokenProvider({ timeoutMs: 12000 });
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

async function downloadTrackFromYt(url, outBase, meta = {}) {
  // A) yt-dlp (android_vr / tv / mweb)
  const cmd = `"${YTDLP_BIN}" --no-warnings --no-playlist --extractor-args "youtube:player_client=android_vr,tv,mweb" -f "ba[ext=m4a]/ba/b" -x --audio-format m4a -o "${outBase}.%(ext)s" "${url}"`;
  await runExec(cmd, 35000);
  for (const ext of [".m4a", ".mp3", ".opus", ".webm"]) {
    const f = `${outBase}${ext}`;
    if (fs.existsSync(f) && fs.statSync(f).size > 80000) {
      return {
        path: f,
        title: meta.title || "Musiqa",
        author: meta.artist || "Artist",
        duration: meta.duration || "",
      };
    }
  }

  // B) @distube/ytdl-core (Node 24 PO-token)
  try {
    const client = await getYtdl();
    const info = await client.getInfo(url);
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
      if (isM4a) {
        const stream = client.download(info, { format });
        const writer = fs.createWriteStream(outPath);
        await new Promise((resolve, reject) => {
          stream.pipe(writer);
          writer.on("finish", resolve);
          stream.on("error", reject);
          writer.on("error", reject);
        });
      } else {
        const ff = spawn(FFMPEG_BIN, ["-i", "pipe:0", "-vn", "-c:a", "libmp3lame", "-b:a", "192k", outPath, "-y"]);
        const stream = client.download(info, { format });
        stream.pipe(ff.stdin);
        await new Promise((resolve, reject) => {
          ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`))));
          ff.on("error", reject);
          stream.on("error", reject);
        });
      }
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 80000) {
        return {
          path: outPath,
          title: info.videoDetails.title || meta.title || "Musiqa",
          author: info.videoDetails.author?.name || meta.artist || "Artist",
          duration: formatDuration(info.videoDetails.lengthSeconds) || meta.duration || "",
        };
      }
    }
  } catch (e) {
    console.error("ytdl-core zaxira xatosi:", e.message);
    await resetYtdl();
  }

  return null;
}

// ==========================================
// 4. AQLLI KO'P-MANBALI MUSIQA QIDIRUVI VA YUKLASH
// ==========================================

function detectCategoryQuery(rawText) {
  const norm = rawText
    .toLowerCase()
    .replace(/[ʻʼ'’`"]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Til / janr bo'yicha umumiy so'rovlar
  const stripFiller = norm
    .replace(/\b(qoshiq|qoshiqlar|qoshiqlari|qoshiqni|musiqa|musiqalar|muzika|muzikalar|trek|treklar|xit|xitlar|yangi|eng|zor|top|song|songs|music|pesni|pesnya|mp3)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (
    !stripFiller ||
    /^(uzbek|uzbekcha|ozbek|ozbekcha|uzb|uz)$/.test(stripFiller)
  ) {
    return { type: "uzbek" };
  }
  if (/^(rus|ruscha|russkiy|russkie|russian|rossiya)$/.test(stripFiller)) {
    return { type: "russian" };
  }
  if (/^(ingliz|inglizcha|english|eng|amerikancha|xorij|xorijiy|chet el)$/.test(stripFiller)) {
    return { type: "english" };
  }
  if (/^(turk|turkcha|turkish|turkiya)$/.test(stripFiller)) {
    return { type: "turkish" };
  }
  if (/^(arab|arabcha|arabic)$/.test(stripFiller)) {
    return { type: "arabic" };
  }
  if (/^(tojik|tojikcha|tajik)$/.test(stripFiller)) {
    return { type: "tajik" };
  }
  if (/^(qozoq|qozoqcha|kazakh|qazaq)$/.test(stripFiller)) {
    return { type: "kazakh" };
  }
  if (/^(hind|hindcha|indian|bollywood)$/.test(stripFiller)) {
    return { type: "indian" };
  }
  return null;
}

function scoreTrackRelevance(track, query) {
  const words = query
    .toLowerCase()
    .replace(/[ʻʼ'’`"]/g, "")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const hay = `${track.artist} ${track.title}`.toLowerCase().replace(/[ʻʼ'’`"]/g, "");
  let score = 0;
  for (const w of words) {
    if (hay.includes(w)) score += 10;
  }
  if (hay.includes(query.toLowerCase().replace(/[ʻʼ'’`"]/g, ""))) score += 15;
  // Direct 320kbps MP3 va SoundCloud afzalligi
  if (track.source === "mp3") score += 2;
  if (track.source === "sc") score += 2;
  return score;
}

function dedupeTracks(tracks, maxCount = 5) {
  const out = [];
  const seen = new Set();
  for (const t of tracks) {
    const key = `${t.artist} ${t.title}`
      .toLowerCase()
      .replace(/[^a-zа-яё0-9]/gi, "")
      .slice(0, 35);
    if (!key || seen.has(key)) continue;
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
      const [uzHome, scUz] = await Promise.allSettled([
        searchUzhits("", true),
        searchSoundCloud("uzbek music", 6),
      ]);
      const uzList = uzHome.status === "fulfilled" ? uzHome.value : [];
      const scList = scUz.status === "fulfilled" ? scUz.value : [];
      // Har safar yangi o'zbekcha xitlar chiqishi uchun uzhits + sc aralashtiramiz
      pool = [...uzList.slice(0, 4), ...scList.slice(0, 3), ...uzList.slice(4, 8)];
    } else if (category.type === "russian") {
      const [mz, sc] = await Promise.allSettled([
        searchMuzonov("хиты 2026"),
        searchSoundCloud("russian hits", 6),
      ]);
      pool = [
        ...(mz.status === "fulfilled" ? mz.value.slice(0, 3) : []),
        ...(sc.status === "fulfilled" ? sc.value.slice(0, 4) : []),
      ];
    } else if (category.type === "english") {
      const [sc, mz] = await Promise.allSettled([
        searchSoundCloud("english pop song", 8),
        searchMuzonov("english"),
      ]);
      pool = [
        ...(sc.status === "fulfilled" ? sc.value : []),
        ...(mz.status === "fulfilled" ? mz.value : []),
      ];
    } else if (category.type === "turkish") {
      const [sc, uz] = await Promise.allSettled([
        searchSoundCloud("turkish pop music", 6),
        searchUzhits("turk"),
      ]);
      pool = [
        ...(sc.status === "fulfilled" ? sc.value : []),
        ...(uz.status === "fulfilled" ? uz.value : []),
      ];
    } else {
      const mapQuery = {
        arabic: "arabic music song",
        tajik: "tajik music",
        kazakh: "kazakh music",
        indian: "bollywood hit song",
      };
      pool = await searchSoundCloud(mapQuery[category.type] || rawQuery, 8);
    }
    return dedupeTracks(pool, 5);
  }

  // Aniq qo'shiq yoki ijrochi qidiruvi: 3 ta ishonchli manba parallel ishlaydi!
  const [scRes, uzRes, mzRes] = await Promise.allSettled([
    searchSoundCloud(rawQuery, 8),
    searchUzhits(rawQuery, false),
    searchMuzonov(rawQuery),
  ]);

  const combined = [
    ...(uzRes.status === "fulfilled" ? uzRes.value : []),
    ...(mzRes.status === "fulfilled" ? mzRes.value : []),
    ...(scRes.status === "fulfilled" ? scRes.value : []),
  ];

  // Eng mos natijalarni yuqoriga saralash
  combined.sort((a, b) => scoreTrackRelevance(b, rawQuery) - scoreTrackRelevance(a, rawQuery));
  let top = dedupeTracks(combined, 5);

  // Agar 3 manbadan ham topilmasa — YouTube qidiruvi zaxirasi
  if (top.length === 0) {
    try {
      const ytRes = await yts(rawQuery);
      const vids = (ytRes.videos || [])
        .filter((v) => !v.live && (v.seconds === 0 || (v.seconds >= 30 && v.seconds <= 660)))
        .slice(0, 5);
      top = vids.map((v) => ({
        source: "yt",
        id: `yt_${v.videoId}`,
        videoId: v.videoId,
        url: v.url,
        title: v.title,
        artist: v.author?.name || "Music",
        duration: v.timestamp || "",
      }));
    } catch (e) {
      console.error("YouTube qidiruv zaxira xatosi:", e.message);
    }
  }

  return top;
}

async function downloadSelectedTrack(track, outBase) {
  // 1. Direct MP3 (uzhits / muzonov)
  if (track.source === "mp3" && track.url) {
    const res = await downloadDirectMp3(track, outBase);
    if (res) return res;
    // Agar to'g'ridan-to'g'ri MP3 ishlamasa -> SoundCloud orqali topib yuklash!
    const scFallback = await searchSoundCloud(`${track.artist} ${track.title}`, 2);
    if (scFallback[0]) {
      const scRes = await downloadSoundCloudTrack(scFallback[0], outBase);
      if (scRes) return scRes;
    }
  }

  // 2. SoundCloud
  if (track.source === "sc") {
    const res = await downloadSoundCloudTrack(track, outBase);
    if (res) return res;
  }

  // 3. YouTube (avval yt-dlp/ytdl-core, bloklansa SoundCloud/muzonov/uzhits zaxirasi!)
  if (track.source === "yt") {
    const ytUrl = track.url || `https://www.youtube.com/watch?v=${track.videoId}`;
    const ytRes = await downloadTrackFromYt(ytUrl, outBase, track);
    if (ytRes) return ytRes;

    // YouTube bulutli serverda bloklasa — aynan shu qo'shiqni SoundCloud/uzhits/muzonov'dan yuklash!
    const cleanQ = `${track.title}`
      .replace(/\(.*?\)|\[.*?\]|official|video|audio|lyrics|hd|4k|clip|klip/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const altTracks = await searchMusic(cleanQ || track.title);
    const playableAlt = altTracks.find((t) => t.source !== "yt");
    if (playableAlt) {
      return await downloadSelectedTrack(playableAlt, outBase);
    }
  }

  return null;
}

async function fetchFullSongByName(title, artist, outBase) {
  const query = `${artist} ${title}`.trim();
  // 1. Ko'p manbali tezkor qidiruv (SoundCloud + uzhits + muzonov)
  const [scRes, mzRes, uzRes] = await Promise.allSettled([
    searchSoundCloud(query, 5),
    searchMuzonov(query),
    searchUzhits(query, false),
  ]);
  const pool = [
    ...(scRes.status === "fulfilled" ? scRes.value : []),
    ...(mzRes.status === "fulfilled" ? mzRes.value : []),
    ...(uzRes.status === "fulfilled" ? uzRes.value : []),
  ];
  pool.sort((a, b) => scoreTrackRelevance(b, query) - scoreTrackRelevance(a, query));

  for (const candidate of pool.slice(0, 3)) {
    const dl = await downloadSelectedTrack(candidate, outBase);
    if (dl) return dl;
  }

  // 2. Zaxira: YouTube
  try {
    const r = await yts(query);
    const top = r.videos?.find((v) => v.seconds >= 45 && v.seconds <= 600) || r.videos?.[0];
    if (top) {
      return await downloadTrackFromYt(top.url, outBase, {
        title,
        artist,
        duration: top.timestamp,
      });
    }
  } catch (_) {}

  return null;
}

// ==========================================
// 5. INSTAGRAM YUKLOVCHI (5 BOSQICHLI — BEPUL VA CHEKSIZ!)
// ==========================================

function extractInstagramInfo(text) {
  // /share/reel/... yoki /share/p/... yoki /share/...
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
  } catch (e) {
    console.error("Instagram share redirect xatosi:", e.message);
  }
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

  // HTML meta teglardan og:video yoki og:image olish
  const html = buf.toString("utf8");
  const vidMatch =
    html.match(/property=["']og:video(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:video(?::secure_url)?["']/i);
  if (vidMatch && vidMatch[1]) {
    const rawHref = decodeHtmlEntities(vidMatch[1]);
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
    const rawHref = decodeHtmlEntities(imgMatch[1]);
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

  // 1-USUL: kkinstagram.com (BEPUL, CHEKSIZ, TEZKOR)
  if (shortcode) {
    try {
      const items = await fetchViaProxyHost("kkinstagram.com", kind, shortcode);
      if (items?.length) return { info, items };
    } catch (e) {
      console.error("kkinstagram xatosi:", e.message);
    }

    // 2-USUL: eeinstagram.com (BEPUL, CHEKSIZ)
    try {
      const items = await fetchViaProxyHost("eeinstagram.com", kind, shortcode);
      if (items?.length) return { info, items };
    } catch (e) {
      console.error("eeinstagram xatosi:", e.message);
    }
  }

  // 3-USUL: instagram-url-direct (Instagram GraphQL — karusel/rasm/video!)
  try {
    const igData = await instagramGetUrl(url, { retries: 1, delay: 800 });
    const details = igData?.media_details || [];
    if (details.length > 0) {
      const items = [];
      for (const d of details.slice(0, 5)) {
        const isVid = d.type === "video";
        const filePath = uniqueTmp(isVid ? "ig_vid" : "ig_img", isVid ? ".mp4" : ".jpg");
        const dl = await downloadUrlToFile(d.url, filePath, {}, 25000).catch(() => null);
        if (dl) {
          items.push({ type: isVid ? "video" : "image", localFile: dl.path, url: d.url });
        }
      }
      if (items.length > 0) return { info, items };
    }
  } catch (e) {
    console.error("instagram-url-direct xatosi:", e.message);
  }

  // 4-USUL: yt-dlp (Instagram uchun zaxira)
  try {
    const outBase = uniqueTmp("ig_ytdlp");
    await runExec(`"${YTDLP_BIN}" --no-warnings -f "mp4/b" -o "${outBase}.%(ext)s" "${url}"`, 30000);
    for (const ext of [".mp4", ".mkv", ".webm"]) {
      const f = `${outBase}${ext}`;
      if (fs.existsSync(f) && fs.statSync(f).size > 50000) {
        return { info, items: [{ type: "video", localFile: f }] };
      }
    }
  } catch (_) {}

  // 5-USUL: RapidAPI (oxirgi favqulodda zaxira)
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
        if (dl) {
          items.push({ type: isVid ? "video" : "image", localFile: dl.path, url: m.url });
        }
      }
      if (items.length > 0) return { info, items };
    }
  } catch (e) {
    console.error("RapidAPI zaxira xatosi:", e.message);
  }

  return { info, items: [] };
}

async function extractAudioFromVideo(videoPath, audioOutPath) {
  // Avval copy (0.1s), o'xshamasa aac/mp3
  let r = await runExec(
    `"${FFMPEG_BIN}" -i "${videoPath}" -vn -c:a copy -movflags +faststart "${audioOutPath}" -y`,
    25000
  );
  if (r.ok && fs.existsSync(audioOutPath) && fs.statSync(audioOutPath).size > 5000) {
    return audioOutPath;
  }
  const mp3Out = audioOutPath.replace(/\.[^.]+$/, ".mp3");
  r = await runExec(
    `"${FFMPEG_BIN}" -i "${videoPath}" -vn -c:a libmp3lame -b:a 128k "${mp3Out}" -y`,
    30000
  );
  if (r.ok && fs.existsSync(mp3Out) && fs.statSync(mp3Out).size > 5000) {
    return mp3Out;
  }
  return null;
}

// ==========================================
// 6. MUSIQA ANIQLASH (AudD + Shazam) & LYRICS (LRCLIB) & WHISPER AI
// ==========================================

async function recognizeSong(audioPath) {
  const snippetPath = uniqueTmp("snip", ".mp3");
  try {
    // 12 soniyalik toza parcha (2-soniyadan boshlab yoki boshidan)
    await runExec(
      `"${FFMPEG_BIN}" -ss 2 -t 12 -i "${audioPath}" -vn -c:a libmp3lame -b:a 128k "${snippetPath}" -y`,
      15000
    );
    if (!fs.existsSync(snippetPath) || fs.statSync(snippetPath).size < 10000) {
      await runExec(
        `"${FFMPEG_BIN}" -t 12 -i "${audioPath}" -vn -c:a libmp3lame -b:a 128k "${snippetPath}" -y`,
        15000
      );
    }
    if (!fs.existsSync(snippetPath) || fs.statSync(snippetPath).size < 5000) return null;

    // A) AudD orqali aniqlash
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
          title: auddRes.data.result.title,
          artist: auddRes.data.result.artist || "Artist",
        };
      }
    } catch (e) {
      console.error("AudD xatosi:", e.message);
    }

    // B) Shazam (bepul, cheksiz zaxira)
    try {
      const { Shazam } = require("node-shazam");
      const shazam = new Shazam();
      const rec = await shazam.recognise(snippetPath, "en-US");
      if (rec?.track?.title) {
        return {
          title: rec.track.title,
          artist: rec.track.subtitle || "Artist",
        };
      }
    } catch (e) {
      console.error("Shazam xatosi:", e.message);
    }
  } finally {
    safeUnlink(snippetPath);
  }
  return null;
}

async function fetchLyrics(artist, title) {
  // 1) LRCLIB — 100% bepul, cheksiz, tezkor
  try {
    const r = await axios.get(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${artist} ${title}`)}`,
      { headers: { "User-Agent": "InstaMediaProBot/2.0" }, timeout: 6000 }
    );
    if (Array.isArray(r.data)) {
      const withLyrics = r.data.find((x) => x.plainLyrics && x.plainLyrics.trim().length > 20);
      if (withLyrics) return withLyrics.plainLyrics.trim();
    }
  } catch (_) {}

  // 2) AudD Lyrics zaxirasi
  try {
    const lRes = await axios.get(
      `https://api.audd.io/findLyrics/?api_token=${AUDD_TOKEN}&q=${encodeURIComponent(`${artist} ${title}`)}`,
      { timeout: 6000 }
    );
    if (lRes.data?.result?.[0]?.lyrics) {
      return String(lRes.data.result[0].lyrics).trim();
    }
  } catch (_) {}

  return null;
}

async function transcribeSpeech(audioPath) {
  const wavPath = uniqueTmp("whisper", ".wav");
  try {
    if (!fs.existsSync(WHISPER_MODEL)) {
      console.error("Whisper model topilmadi:", WHISPER_MODEL);
      return null;
    }

    await runExec(
      `"${FFMPEG_BIN}" -i "${audioPath}" -ar 16000 -ac 1 -c:a pcm_s16le "${wavPath}" -y`,
      25000
    );
    if (!fs.existsSync(wavPath)) return null;

    const r = await runExec(
      `"${WHISPER_BIN}" -m "${WHISPER_MODEL}" -f "${wavPath}" -l auto -t 2 -nt`,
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
  } catch (e) {
    console.error("Whisper transkripsiya xatosi:", e.message);
    return null;
  } finally {
    safeUnlink(wavPath);
  }
}

// ==========================================
// TELEGRAM BUYRUQLAR VA HANDLERLAR
// ==========================================

bot.command("start", async (ctx) => {
  console.log(`👋 /start [${ctx.from?.id} - ${ctx.from?.first_name}]`);
  await ctx.reply(
    `👋 <b>Assalomu alaykum, ${escapeHtml(ctx.from?.first_name || "do‘stim")}!</b>\n\n` +
      `⚡ <b>InstaMediaPro Bot</b> sizning xizmatingizda:\n\n` +
      `1️⃣ <b>Instagram havolasi yuborsangiz:</b>\n` +
      `   • 🎬 <b>Video / Rasm</b> — bir zumda yuboriladi\n` +
      `   • 🎙 <b>Videodagi musiqa (ovoz)</b> — avtomatik ajratib tashlanadi\n` +
      `   • 📝 <b>Video matni (AI)</b> va 🎵 <b>Asl toʻliq musiqa</b> — tugmalar orqali olasiz!\n\n` +
      `2️⃣ <b>Musiqa qidirish:</b>\n` +
      `   • Qoʻshiq, ijrochi yoki til nomini yozing (masalan: <code>Miyagi</code>, <code>Jaloliddin</code>, <code>uzbekcha</code>, <code>inglizcha</code>)\n` +
      `   • Bot 1–5 gacha raqamli roʻyxat chiqaradi — kerakli raqamni bosing va musiqa tezkor yuklanadi! 🎵\n\n` +
      `<i>Hoziroq sinab koʻring!</i>`,
    { parse_mode: "HTML" }
  );
});

async function handleCallbackQuery(ctx) {
  const data = ctx.callbackQuery.data;
  console.log(`🔘 Tugma bosildi [${ctx.from?.id} - ${ctx.from?.first_name}]: "${data}"`);

  // ==========================================
  // A) MUSIQA TANLASH TUGMALARI (ms:searchId:idx | sc:id | dl:ytId)
  // ==========================================
  if (data.startsWith("ms:") || data.startsWith("sc:") || data.startsWith("dl:") || data.startsWith("dltrack:")) {
    let track = null;

    if (data.startsWith("ms:")) {
      const [, searchId, idxStr] = data.split(":");
      const idx = parseInt(idxStr, 10);
      const saved = mediaStore.get(searchId);
      if (saved?.tracks?.[idx]) {
        track = saved.tracks[idx];
      }
    } else if (data.startsWith("sc:")) {
      const scId = data.slice(3);
      track = scTrackCache.get(scId) || {
        source: "sc",
        id: `sc_${scId}`,
        scId,
        title: "Musiqa",
        artist: "Artist",
        duration: "",
      };
    } else if (data.startsWith("dl:")) {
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
          track.title = vInfo.title;
          track.artist = vInfo.author?.name || "Artist";
          track.duration = vInfo.duration?.timestamp || "";
        }
      } catch (_) {}
    } else if (data.startsWith("dltrack:")) {
      const [, searchId, idxStr] = data.split(":");
      const idx = parseInt(idxStr, 10);
      const saved = mediaStore.get(searchId);
      if (saved?.tracks?.[idx]) {
        track = saved.tracks[idx];
      }
    }

    if (!track) {
      return ctx.answerCallbackQuery({
        text: "⚠️ Qidiruv natijasi eskirgan. Qo‘shiq nomini qaytadan yozing.",
        show_alert: true,
      });
    }

    await ctx.answerCallbackQuery({ text: "⏳ Musiqa yuklanmoqda..." }).catch(() => {});

    // Telegram file_id keshini tekshirish (0.1 soniyada yuborish!)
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
          rememberFileId(cacheKey, sent.audio.file_id);
        }
        await ctx.api.deleteMessage(ctx.chat.id, statusMsg.message_id).catch(() => {});
      } else {
        await ctx.api
          .editMessageText(
            ctx.chat.id,
            statusMsg.message_id,
            "❌ Kechirasiz, ushbu musiqani yuklab bo‘lmadi. Boshqa raqamni tanlab ko‘ring."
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
  // B) INSTAGRAM QO'SHIMCHA TUGMALARI (text / music)
  // Formatlar: "text:ig:SHORTCODE", "music:ig:SHORTCODE" yoki eski "text:id"
  // ==========================================
  const parts = data.split(":");
  const action = parts[0];
  if (action !== "text" && action !== "music") return;

  let igInfo = null;
  let storedUrl = null;
  if (parts[1] === "ig" && parts[2]) {
    const shortcode = parts[2];
    const kind = parts[3] || "reel";
    igInfo = { isShare: false, kind, shortcode, url: `https://www.instagram.com/${kind}/${shortcode}/` };
  } else {
    const media = mediaStore.get(parts[1]);
    if (media?.info) igInfo = media.info;
    else if (media?.url) storedUrl = media.url;
  }

  if (!igInfo && !storedUrl) {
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
    action === "text" ? "⏳ Video matni tayyorlanmoqda (AI)..." : "🔍 Videodagi asl toʻliq musiqa qidirilmoqda..."
  );

  let videoFile = null;
  let audioFile = null;
  const fullTrackBase = uniqueTmp("fullsong");

  try {
    // Videoni olish
    if (igInfo) {
      const fetched = await fetchInstagramMedia(igInfo);
      const vidItem = fetched.items.find((x) => x.type === "video");
      if (vidItem?.localFile) videoFile = vidItem.localFile;
      // Ortiqcha fayllarni tozalash
      for (const it of fetched.items) {
        if (it.localFile && it.localFile !== videoFile) safeUnlink(it.localFile);
      }
    } else if (storedUrl) {
      const tmpVid = uniqueTmp("btn_vid", ".mp4");
      const dl = await downloadUrlToFile(storedUrl, tmpVid, {}, 25000);
      if (dl) videoFile = dl.path;
    }

    if (!videoFile || !fs.existsSync(videoFile)) {
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      return ctx.reply("❌ Videoni qayta yuklab bo‘lmadi. Havolani qaytadan yuboring.");
    }

    audioFile = await extractAudioFromVideo(videoFile, uniqueTmp("btn_aud", ".m4a"));
    if (!audioFile) {
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
      return ctx.reply("❌ Ushbu videoda ovoz yo‘q ekan.");
    }

    // 1. VIDEO MATNI (Lyrics + Whisper AI Speech-to-Text)
    if (action === "text") {
      // Avval nutqni Whisper AI bilan transkripsiya qilish, parallel ravishda qo'shiq matnini tekshirish
      const [speechRes, songRes] = await Promise.allSettled([
        transcribeSpeech(audioFile),
        recognizeSong(audioFile),
      ]);

      const recognized = songRes.status === "fulfilled" ? songRes.value : null;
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

    // 2. ASL TO'LIQ MUSIQA
    if (action === "music") {
      const recognized = await recognizeSong(audioFile);
      if (!recognized) {
        await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
        return await ctx.reply("❌ Ushbu videodagi musiqa nomi aniqlanmadi.");
      }

      await ctx.api
        .editMessageText(
          ctx.chat.id,
          waitMsg.message_id,
          `🎵 Topildi: <b>${escapeHtml(recognized.artist)} — ${escapeHtml(recognized.title)}</b>\n📥 Toʻliq versiyasi yuklanmoqda...`,
          { parse_mode: "HTML" }
        )
        .catch(() => {});

      const songFile = await fetchFullSongByName(recognized.title, recognized.artist, fullTrackBase);
      await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});

      if (songFile && fs.existsSync(songFile.path)) {
        const ext = path.extname(songFile.path) || ".mp3";
        const fileName = `${sanitizeFilename(`${recognized.artist} - ${recognized.title}`)}${ext}`;
        await ctx.replyWithAudio(new InputFile(songFile.path, fileName), {
          caption:
            `🎵 <b>Toʻliq Asl Musiqa</b>\n\n` +
            `👤 <b>Artist:</b> ${escapeHtml(recognized.artist)}\n` +
            `🎼 <b>Nomi:</b> ${escapeHtml(recognized.title)}\n\n` +
            `🤖 @InstaMediaPro_bot`,
          title: recognized.title,
          performer: recognized.artist,
          parse_mode: "HTML",
        });
        safeUnlink(songFile.path);
      } else {
        await ctx.reply(
          `🎵 Musiqa aniqlandi: <b>${escapeHtml(recognized.artist)} — ${escapeHtml(recognized.title)}</b>\n❌ Afsus, toʻliq faylini yuklab bo‘lmadi.`,
          { parse_mode: "HTML" }
        );
      }
    }
  } catch (e) {
    console.error(`Instagram [${action}] tugma xatosi:`, e.message);
    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    await ctx.reply("❌ So‘rovni bajarishda xatolik yuz berdi. Qayta urinib ko‘ring.");
  } finally {
    safeUnlink(videoFile);
    safeUnlink(audioFile);
  }
}

async function handleTextMessage(ctx) {
  const text = ctx.message.text.trim();
  if (!text || text.startsWith("/")) return;

  console.log(`📩 Yangi xabar [${ctx.from?.id} - ${ctx.from?.first_name}]: "${text}"`);

  const igInfo = extractInstagramInfo(text);

  // ==========================================
  // REJIM 1: MUSIQA QIDIRUVI (Raqamli ro'yxat + Tugmalar)
  // ==========================================
  if (!igInfo) {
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
            `❌ Kechirasiz, <b>"${escapeHtml(text)}"</b> bo‘yicha musiqa topilmadi. Boshqacha nom yozib ko‘ring.`,
            { parse_mode: "HTML" }
          )
          .catch(() => {});
      }

      const searchId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      mediaStore.set(searchId, { tracks, createdAt: Date.now() });

      let msgText = `🔍 <b>"${escapeHtml(text)}" bo‘yicha topilgan musiqalar:</b>\n\n`;
      const keyboard = new InlineKeyboard();
      const numEmojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"];

      tracks.forEach((track, idx) => {
        const durPart = track.duration ? ` (${track.duration})` : "";
        const label =
          track.artist && !track.title.toLowerCase().includes(track.artist.toLowerCase())
            ? `${track.artist} — ${track.title}`
            : track.title;
        msgText += `${numEmojis[idx]} <b>${escapeHtml(label)}</b>${durPart}\n`;
        // SoundCloud tugmalari muddatsiz (server qayta yonsa ham ishlaydi!)
        const cbData = track.source === "sc" && track.scId ? `sc:${track.scId}` : `ms:${searchId}:${idx}`;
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
    return;
  }

  // ==========================================
  // REJIM 2: INSTAGRAM VIDEO / REELS / RASM YUKLASH
  // ==========================================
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
        let textCb;
        let musicCb;
        if (info.shortcode) {
          textCb = `text:ig:${info.shortcode}:${info.kind || "reel"}`;
          musicCb = `music:ig:${info.shortcode}:${info.kind || "reel"}`;
        } else {
          const mediaId = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          mediaStore.set(mediaId, { info, url: item.url, createdAt: Date.now() });
          textCb = `text:${mediaId}`;
          musicCb = `music:${mediaId}`;
        }

        const keyboard = new InlineKeyboard()
          .text("📝 Video matni (AI)", textCb)
          .text("🎵 Asl toʻliq musiqa", musicCb);

        // 1) Videoni zudlik bilan yuborish
        await ctx.replyWithVideo(new InputFile(item.localFile, "Instagram_Video.mp4"), {
          caption: `🎬 <b>Instagram Video</b>\n\n🤖 @InstaMediaPro_bot`,
          reply_markup: keyboard,
          supports_streaming: true,
          parse_mode: "HTML",
        });

        // 2) Videodagi ovoz (musiqa)ni zudlik bilan alohida yuborish
        try {
          const audioPath = await extractAudioFromVideo(item.localFile, uniqueTmp("ig_aud", ".m4a"));
          if (audioPath) {
            cleanupFiles.push(audioPath);
            const ext = path.extname(audioPath) || ".m4a";
            await ctx.replyWithAudio(new InputFile(audioPath, `Video_Musiqasi${ext}`), {
              caption: `🎙 <b>Videodagi musiqa (Audio)</b>\n\n🤖 @InstaMediaPro_bot`,
              title: "Videodagi Musiqa",
              performer: "Instagram Audio",
              parse_mode: "HTML",
            });
          }
        } catch (audErr) {
          console.error("Audio ajratish/yuborish xatosi:", audErr.message);
        }
      } else if (item.type === "image" && item.localFile && fs.existsSync(item.localFile)) {
        await ctx.replyWithPhoto(new InputFile(item.localFile, "Instagram_Rasm.jpg"), {
          caption: `📸 <b>Instagram Rasm</b>\n\n🤖 @InstaMediaPro_bot`,
          parse_mode: "HTML",
        });
      }
    }

    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
  } catch (err) {
    console.error("Instagram yuklash umumiy xatosi:", err.message);
    await ctx.api.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => {});
    await ctx.reply("❌ Media faylni yuklashda xatolik yuz berdi.");
  } finally {
    for (const f of cleanupFiles) safeUnlink(f);
  }
}

// Parallel (non-blocking) ishlov berish — bir foydalanuvchi kutayotganda bot boshqalar uchun qotib qolmaydi!
bot.on("message:text", (ctx) => {
  handleTextMessage(ctx).catch((err) => console.error("handleTextMessage xatosi:", err.message));
});

bot.on("callback_query:data", (ctx) => {
  handleCallbackQuery(ctx).catch((err) => console.error("handleCallbackQuery xatosi:", err.message));
});

bot.catch((err) => {
  console.error("Bot middleware xatosi:", err.message);
});

// ==========================================
// SERVER ISHGA TUSHISHI BILAN AVTO-DIAGNOSTIKA
// ==========================================

async function runSelfDiagnostics() {
  console.log("🩺 Server avto-diagnostikasi boshlandi...");
  try {
    const ffCheck = await runExec(`"${FFMPEG_BIN}" -version`, 5000);
    const whCheck = await runExec(`"${WHISPER_BIN}" --help`, 5000);
    console.log(
      `🩺 Tizim: ffmpeg=${ffCheck.ok ? "OK" : "MISSING"}, whisper-cli=${whCheck.ok ? "OK" : "MISSING"}, model=${fs.existsSync(WHISPER_MODEL) ? "OK" : "MISSING"}`
    );

    // 1. Musiqa qidiruv + yuklash testi
    const scCid = await getSoundCloudClientId();
    const tracks = await searchMusic("Miyagi");
    console.log(`🩺 Musiqa qidiruv ("Miyagi"): SC_CID=${scCid ? "OK" : "FAIL"}, topildi=${tracks.length} (${tracks[0]?.source}:${tracks[0]?.title})`);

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

    // 2. O'zbekcha qidiruv testi
    const uzTracks = await searchMusic("uzbekcha qoshiqlar");
    console.log(`🩺 O'zbekcha qidiruv TEST: topildi=${uzTracks.length} (${uzTracks[0]?.artist} - ${uzTracks[0]?.title})`);

    // 3. Instagram yuklash testi
    const igTest = await fetchInstagramMedia(extractInstagramInfo("https://www.instagram.com/reel/DgYstPQCsoV/"));
    if (igTest.items?.[0]?.localFile && fs.existsSync(igTest.items[0].localFile)) {
      const sizeKb = Math.round(fs.statSync(igTest.items[0].localFile).size / 1024);
      console.log(`🩺 Instagram yuklash TEST OK: ${igTest.items[0].type} (${sizeKb} KB)`);
      for (const it of igTest.items) safeUnlink(it.localFile);
    } else {
      console.error("🩺 Instagram yuklash TEST FAIL!");
    }

    console.log("🩺 Avto-diagnostika yakunlandi!");
  } catch (e) {
    console.error("🩺 Diagnostika xatosi:", e.message);
  }
}

// ==========================================
// BOTNI BARQAROR ISHGA TUSHIRISH VA TO'XTATISH
// ==========================================

let isShuttingDown = false;

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`🛑 ${signal} signali qabul qilindi, bot to'xtatilmoqda...`);
  try {
    await bot.stop();
  } catch (_) {}
  await resetYtdl();
  process.exit(0);
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

async function runBot() {
  console.log("🚀 InstaMediaPro Bot ishga tushirilmoqda...");
  setTimeout(() => runSelfDiagnostics(), 2000);

  while (!isShuttingDown) {
    try {
      await bot.start({
        drop_pending_updates: true,
        onStart: (botInfo) => {
          console.log(`✅ @${botInfo.username} muvaffaqiyatli ulandi va barcha xabarlarni kutmoqda!`);
        },
      });
    } catch (err) {
      if (isShuttingDown) break;
      console.error("⚠️ bot.start xatosi:", err.message);
      console.log("⏳ 3 soniyadan so'ng qayta ulanadi...");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

runBot();
