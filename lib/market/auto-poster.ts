import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatMarketFacebookMessage } from '@/lib/market/facebook-template';
import { fetchArticleOgImageBuffer } from '@/lib/market/og-fetcher';
import { marketProvider } from '@/lib/market/provider';
import { generateServerStockHeroPng } from '@/lib/market/server-stock-png';
import {
  buildFacebookPostUrl,
  DEFAULT_AUTOPOST_INTERVAL_MINUTES,
  formatAutoPostIntervalThai,
  isValidAutoPostInterval,
  type AutoPostIntervalMinutes,
  type MarketArticle,
} from '@/lib/market/types';

export const HOURLY_INTERVAL_MS = 60 * 60 * 1000; // 1 hour (default fallback)
const RECHECK_WHEN_EMPTY_MS = 10 * 60 * 1000; // 10 minutes when queue is empty
const RETRY_ON_ERROR_MS = 15 * 60 * 1000; // 15 minutes backoff on error
const TOGGLE_ON_GRACE_MS = 60 * 1000; // 60s countdown when turned ON
const TICK_INTERVAL_MS = 15 * 1000; // background check every 15s

const STATE_FILE = path.join(os.tmpdir(), 'gaming-dashboard-market-autopost.json');

export type AutoPostImageSource = 'og' | 'stock-chart' | null;

export type AutoPostState = {
  enabled: boolean;
  intervalMinutes: AutoPostIntervalMinutes;
  running: boolean;
  lastAutoPostedAt: string | null;
  nextRunAt: string | null;
  lastArticleId: string | null;
  lastArticleTitle: string | null;
  lastPostId: string | null;
  lastPostUrl: string | null;
  lastImageSource: AutoPostImageSource;
  lastNote: string | null;
  lastError: string | null;
};

export type AutoPostStatusSnapshot = AutoPostState & {
  eligibleCount: number;
};

type GlobalStore = {
  state: AutoPostState;
  initialized: boolean;
  timer: ReturnType<typeof setInterval> | null;
  inFlight: boolean;
};

const g = globalThis as unknown as { __marketAutoPoster?: GlobalStore };

function loadPersistedState(): Partial<AutoPostState> {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePersistedState(state: AutoPostState) {
  try {
    const toSave: Partial<AutoPostState> = {
      enabled: state.enabled,
      intervalMinutes: state.intervalMinutes,
      lastAutoPostedAt: state.lastAutoPostedAt,
      nextRunAt: state.nextRunAt,
      lastArticleId: state.lastArticleId,
      lastArticleTitle: state.lastArticleTitle,
      lastPostId: state.lastPostId,
      lastPostUrl: state.lastPostUrl,
      lastImageSource: state.lastImageSource,
      lastNote: state.lastNote,
      lastError: state.lastError,
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(toSave, null, 2), 'utf8');
  } catch {}
}

function resolveDefaultInterval(savedInterval: unknown): AutoPostIntervalMinutes {
  if (isValidAutoPostInterval(savedInterval)) return savedInterval;
  const envVal = Number(process.env.MARKET_AUTOPOST_INTERVAL_MINUTES);
  if (isValidAutoPostInterval(envVal)) return envVal;
  return DEFAULT_AUTOPOST_INTERVAL_MINUTES;
}

function getStore(): GlobalStore {
  if (!g.__marketAutoPoster) {
    const saved = loadPersistedState();
    const defaultEnabled =
      typeof saved.enabled === 'boolean'
        ? saved.enabled
        : process.env.MARKET_AUTOPOST_ENABLED === 'true';

    g.__marketAutoPoster = {
      state: {
        enabled: defaultEnabled,
        intervalMinutes: resolveDefaultInterval(saved.intervalMinutes),
        running: false,
        lastAutoPostedAt: typeof saved.lastAutoPostedAt === 'string' ? saved.lastAutoPostedAt : null,
        nextRunAt: typeof saved.nextRunAt === 'string' ? saved.nextRunAt : null,
        lastArticleId: typeof saved.lastArticleId === 'string' ? saved.lastArticleId : null,
        lastArticleTitle:
          typeof saved.lastArticleTitle === 'string' ? saved.lastArticleTitle : null,
        lastPostId: typeof saved.lastPostId === 'string' ? saved.lastPostId : null,
        lastPostUrl: typeof saved.lastPostUrl === 'string' ? saved.lastPostUrl : null,
        lastImageSource:
          saved.lastImageSource === 'og' || saved.lastImageSource === 'stock-chart'
            ? saved.lastImageSource
            : null,
        lastNote: typeof saved.lastNote === 'string' ? saved.lastNote : null,
        lastError: typeof saved.lastError === 'string' ? saved.lastError : null,
      },
      initialized: false,
      timer: null,
      inFlight: false,
    };
  } else if (!isValidAutoPostInterval(g.__marketAutoPoster.state.intervalMinutes)) {
    g.__marketAutoPoster.state.intervalMinutes = DEFAULT_AUTOPOST_INTERVAL_MINUTES;
  }
  return g.__marketAutoPoster;
}

function getIntervalMs(store: GlobalStore): number {
  const mins = isValidAutoPostInterval(store.state.intervalMinutes)
    ? store.state.intervalMinutes
    : DEFAULT_AUTOPOST_INTERVAL_MINUTES;
  return mins * 60 * 1000;
}

function redactToken(msg: string, token: string): string {
  return token ? msg.replaceAll(token, '[redacted]').slice(0, 500) : msg.slice(0, 500);
}

function extFromMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'png';
}

async function computeSafeNextRunMs(store: GlobalStore, immediateGraceMs: number): Promise<number> {
  const now = Date.now();
  let latestPostMs = store.state.lastAutoPostedAt
    ? new Date(store.state.lastAutoPostedAt).getTime()
    : 0;

  if (!Number.isFinite(latestPostMs)) latestPostMs = 0;

  // On cold boot without local state, inspect DB fb_posted_at so container restarts don't double-post
  if (!latestPostMs) {
    try {
      const dbLatest = await marketProvider().getLatestFacebookPostedAt();
      if (dbLatest) {
        const parsed = new Date(dbLatest).getTime();
        if (Number.isFinite(parsed) && parsed > latestPostMs) {
          latestPostMs = parsed;
        }
      }
    } catch {}
  }

  const intervalMs = getIntervalMs(store);
  if (latestPostMs > 0 && now - latestPostMs < intervalMs) {
    return latestPostMs + intervalMs;
  }
  return now + immediateGraceMs;
}

export async function runMarketAutoPostCycle(options?: {
  manualTrigger?: boolean;
}): Promise<{ ok: boolean; message: string; state: AutoPostState }> {
  const store = getStore();
  if (store.inFlight) {
    return {
      ok: false,
      message: 'ระบบกำลังส่งโพสต์อัตโนมัติอยู่ในขณะนี้ กรุณารอสักครู่',
      state: { ...store.state },
    };
  }

  const pageId = (process.env.FACEBOOK_PAGE_ID || '').trim();
  const accessToken = (process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '').trim();
  const version = (process.env.FACEBOOK_GRAPH_API_VERSION || 'v27.0').trim();

  if (!pageId || !/^\d+$/.test(pageId) || !accessToken || !/^v\d+\.\d+$/.test(version)) {
    const errMsg =
      'ยังไม่ได้ตั้งค่า FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN ใน .env บนเซิร์ฟเวอร์';
    store.state.lastError = errMsg;
    if (store.state.enabled) {
      store.state.nextRunAt = new Date(Date.now() + RETRY_ON_ERROR_MS).toISOString();
    }
    savePersistedState(store.state);
    return { ok: false, message: errMsg, state: { ...store.state } };
  }

  store.inFlight = true;
  store.state.running = true;
  store.state.lastError = null;

  try {
    const provider = marketProvider();
    const candidates = await provider.listAutoPostCandidates(25);

    if (candidates.length === 0) {
      const note = 'ไม่มีข่าว High / Medium ใหม่ในรอบ 24 ชม. ที่ยังไม่ได้โพสต์';
      store.state.lastNote = note;
      if (store.state.enabled) {
        store.state.nextRunAt = new Date(Date.now() + RECHECK_WHEN_EMPTY_MS).toISOString();
      }
      savePersistedState(store.state);
      return { ok: false, message: note, state: { ...store.state } };
    }

    // Rule 1ก: First look for the highest-priority candidate that has a real og:image from the news publisher
    let chosen: MarketArticle | null = null;
    let imageBuffer: ArrayBuffer | null = null;
    let imageMime = 'image/png';
    let imageFilename = 'market-news.png';
    let imageSource: 'og' | 'stock-chart' = 'og';

    for (const candidate of candidates) {
      const og = await fetchArticleOgImageBuffer(candidate);
      if (og) {
        chosen = candidate;
        imageBuffer = og.buffer;
        imageMime = og.contentType;
        imageFilename = `market-news-${String(candidate.id)}.${extFromMime(og.contentType)}`;
        imageSource = 'og';
        break;
      }
    }

    // Rule 1ข: If NO remaining candidate has an accessible og:image, use pure Stock Chart + Logo PNG (no headline overlay, no Studio frame)
    if (!chosen || !imageBuffer) {
      chosen = candidates[0];
      const pngBuf = await generateServerStockHeroPng(chosen);
      const ab = new ArrayBuffer(pngBuf.byteLength);
      new Uint8Array(ab).set(pngBuf);
      imageBuffer = ab;
      imageMime = 'image/png';
      imageFilename = `market-chart-${String(chosen.id)}.png`;
      imageSource = 'stock-chart';
    }

    const articleId = String(chosen.id);
    const claim = await provider.claimFacebookPublish(articleId, false);
    if (claim.status !== 'claimed') {
      const errMsg =
        claim.status === 'schema_missing'
          ? claim.error
          : 'ข่าวที่เลือกถูกโพสต์หรือกำลังโพสต์อยู่ ระบบจะตรวจสอบคิวถัดไปในรอบหน้า';
      store.state.lastError = claim.status === 'schema_missing' ? errMsg : null;
      store.state.lastNote = errMsg;
      if (store.state.enabled) {
        store.state.nextRunAt = new Date(Date.now() + 2 * 60_000).toISOString();
      }
      savePersistedState(store.state);
      return { ok: false, message: errMsg, state: { ...store.state } };
    }

    const caption = formatMarketFacebookMessage(claim.article);
    const upload = new FormData();
    upload.set('source', new Blob([imageBuffer], { type: imageMime }), imageFilename);
    upload.set('caption', caption);
    upload.set('published', 'true');
    upload.set('access_token', accessToken);

    console.log('[Market AutoPost] Publishing scheduled photo post', {
      articleId,
      imageSource,
      intervalMinutes: store.state.intervalMinutes,
      manualTrigger: Boolean(options?.manualTrigger),
    });

    const response = await fetch(`https://graph.facebook.com/${version}/${pageId}/photos`, {
      method: 'POST',
      body: upload,
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    });

    const result = await response.json().catch(() => null);
    if (!response.ok || result?.error || typeof result?.id !== 'string') {
      const rawFbMsg =
        typeof result?.error?.message === 'string'
          ? redactToken(result.error.message, accessToken)
          : `Facebook ปฏิเสธการโพสต์อัตโนมัติ (HTTP ${response.status})`;
      await provider.markFacebookFailed(articleId, rawFbMsg).catch(() => {});
      store.state.lastError = rawFbMsg;
      if (store.state.enabled) {
        store.state.nextRunAt = new Date(Date.now() + RETRY_ON_ERROR_MS).toISOString();
      }
      savePersistedState(store.state);
      return { ok: false, message: rawFbMsg, state: { ...store.state } };
    }

    const resolvedPostId =
      typeof result.post_id === 'string' && result.post_id.trim()
        ? result.post_id.trim()
        : result.id;
    const updated = await provider.markFacebookPublished(articleId, resolvedPostId);
    const postedIso = updated?.fb_posted_at || new Date().toISOString();

    store.state.lastAutoPostedAt = postedIso;
    store.state.lastArticleId = articleId;
    store.state.lastArticleTitle =
      (claim.article.ai_title || claim.article.title || '').trim() || `ข่าว #${articleId}`;
    store.state.lastPostId = resolvedPostId;
    store.state.lastPostUrl = buildFacebookPostUrl(resolvedPostId);
    store.state.lastImageSource = imageSource;
    store.state.lastError = null;
    store.state.lastNote =
      imageSource === 'og'
        ? 'โพสต์อัตโนมัติสำเร็จ (ใช้รูปภาพจริงจากเว็บข่าว)'
        : 'โพสต์อัตโนมัติสำเร็จ (ใช้กราฟหุ้น + โลโก้บริษัท เพราะไม่เหลือข่าวที่ดึงรูปต้นฉบับได้)';

    if (store.state.enabled) {
      store.state.nextRunAt = new Date(Date.now() + getIntervalMs(store)).toISOString();
    } else {
      store.state.nextRunAt = null;
    }
    savePersistedState(store.state);

    return {
      ok: true,
      message: store.state.lastNote,
      state: { ...store.state },
    };
  } catch (e) {
    const errName = e instanceof Error ? e.message : 'UnknownError';
    const safeMsg = redactToken(`เกิดข้อผิดพลาดขณะรันโพสต์อัตโนมัติ (${errName})`, accessToken);
    store.state.lastError = safeMsg;
    if (store.state.enabled) {
      store.state.nextRunAt = new Date(Date.now() + RETRY_ON_ERROR_MS).toISOString();
    }
    savePersistedState(store.state);
    return { ok: false, message: safeMsg, state: { ...store.state } };
  } finally {
    store.inFlight = false;
    store.state.running = false;
  }
}

async function checkTick() {
  const store = getStore();
  if (!store.state.enabled || store.inFlight) return;

  if (!store.state.nextRunAt) {
    const nextMs = await computeSafeNextRunMs(store, TOGGLE_ON_GRACE_MS);
    store.state.nextRunAt = new Date(nextMs).toISOString();
    savePersistedState(store.state);
    return;
  }

  const nextMs = new Date(store.state.nextRunAt).getTime();
  if (Number.isFinite(nextMs) && Date.now() >= nextMs) {
    await runMarketAutoPostCycle({ manualTrigger: false });
  }
}

export function startMarketAutoPosterLoop() {
  const store = getStore();
  if (store.initialized) return;
  store.initialized = true;

  if (store.timer) clearInterval(store.timer);
  store.timer = setInterval(() => {
    checkTick().catch((err) => {
      console.error('[Market AutoPost] Tick error', err instanceof Error ? err.message : 'unknown');
    });
  }, TICK_INTERVAL_MS);

  // Do not prevent process shutdown
  if (typeof store.timer === 'object' && store.timer && 'unref' in store.timer) {
    store.timer.unref();
  }
}

export async function setMarketAutoPostEnabled(
  enabled: boolean,
  intervalMinutes?: AutoPostIntervalMinutes,
): Promise<AutoPostStatusSnapshot> {
  startMarketAutoPosterLoop();
  const store = getStore();
  if (isValidAutoPostInterval(intervalMinutes)) {
    store.state.intervalMinutes = intervalMinutes;
  }
  store.state.enabled = enabled;
  store.state.lastError = null;

  if (enabled) {
    const nextMs = await computeSafeNextRunMs(store, TOGGLE_ON_GRACE_MS);
    store.state.nextRunAt = new Date(nextMs).toISOString();
    store.state.lastNote = `เปิดระบบโพสต์อัตโนมัติแล้ว (โพสต์ทุก ${formatAutoPostIntervalThai(store.state.intervalMinutes)})`;
  } else {
    store.state.nextRunAt = null;
    store.state.lastNote = 'ปิดระบบโพสต์อัตโนมัติชั่วคราว';
  }
  savePersistedState(store.state);
  return await getMarketAutoPostSnapshot();
}

export async function setMarketAutoPostInterval(
  intervalMinutes: AutoPostIntervalMinutes,
): Promise<AutoPostStatusSnapshot> {
  startMarketAutoPosterLoop();
  const store = getStore();
  const safeInterval = isValidAutoPostInterval(intervalMinutes)
    ? intervalMinutes
    : DEFAULT_AUTOPOST_INTERVAL_MINUTES;
  store.state.intervalMinutes = safeInterval;
  const label = formatAutoPostIntervalThai(safeInterval);

  if (store.state.enabled) {
    const nextMs = await computeSafeNextRunMs(store, TOGGLE_ON_GRACE_MS);
    store.state.nextRunAt = new Date(nextMs).toISOString();
    store.state.lastNote = `ปรับความถี่โพสต์อัตโนมัติเป็นทุก ${label}`;
  } else {
    store.state.lastNote = `ตั้งค่าความถี่โพสต์อัตโนมัติเป็นทุก ${label} (ระบบยังปิดอยู่)`;
  }
  savePersistedState(store.state);
  return await getMarketAutoPostSnapshot();
}

export async function getMarketAutoPostSnapshot(): Promise<AutoPostStatusSnapshot> {
  startMarketAutoPosterLoop();
  const store = getStore();
  let eligibleCount = 0;
  try {
    const candidates = await marketProvider().listAutoPostCandidates(50);
    eligibleCount = candidates.length;
  } catch {}
  return {
    ...store.state,
    eligibleCount,
  };
}
