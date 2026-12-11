import type { MarketArticle } from '@/lib/market/types';

const MAX_HTML_BYTES = 300 * 1024;
const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMG_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type FetchedImageBuffer = {
  buffer: ArrayBuffer;
  contentType: string;
};

export function isSafePublicUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      !host.includes('.') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '[::1]' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host.startsWith('0.')
    ) {
      return null;
    }
    const m172 = /^172\.(\d+)\./.exec(host);
    if (m172) {
      const second = Number(m172[1]);
      if (second >= 16 && second <= 31) return null;
    }
    return u;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&#38;/g, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
}

function extractMetaImageUrl(html: string, baseUrl: URL): URL | null {
  const headMatch = /<head[\s\S]*?<\/head>/i.exec(html);
  const head = headMatch ? headMatch[0] : html.slice(0, 120_000);

  const metaTags = head.match(/<meta\s+[^>]*>/gi) || [];
  const candidates: { priority: number; url: string }[] = [];

  const targetKeys: Record<string, number> = {
    'og:image:secure_url': 1,
    'og:image:url': 2,
    'og:image': 3,
    'twitter:image:src': 4,
    'twitter:image': 5,
  };

  for (const tag of metaTags) {
    const propMatch = /\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i.exec(tag);
    const contentMatch = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!propMatch || !contentMatch) continue;

    const key = propMatch[1].trim().toLowerCase();
    const priority = targetKeys[key];
    if (!priority) continue;

    const rawContent = decodeHtmlEntities(contentMatch[1].trim());
    if (!rawContent || rawContent.startsWith('data:')) continue;
    candidates.push({ priority, url: rawContent });
  }

  candidates.sort((a, b) => a.priority - b.priority);

  // Also check <link rel="image_src" href="..."> and JSON-LD image/thumbnailUrl in <head>
  const linkImgMatch =
    /<link\s+[^>]*rel\s*=\s*["']image_src["'][^>]*href\s*=\s*["']([^"']+)["']/i.exec(head) ||
    /<link\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*rel\s*=\s*["']image_src["']/i.exec(head);
  if (linkImgMatch?.[1]) {
    candidates.push({ priority: 6, url: decodeHtmlEntities(linkImgMatch[1].trim()) });
  }

  const jsonLdImg =
    /"(?:image|thumbnailUrl)"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/i.exec(head) ||
    /"(?:image|thumbnailUrl)"\s*:\s*\{\s*"[^"]*"\s*:\s*"[^"]*"\s*,\s*"url"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/i.exec(
      head,
    );
  if (jsonLdImg?.[1]) {
    candidates.push({
      priority: 7,
      url: decodeHtmlEntities(jsonLdImg[1].replace(/\\\//g, '/').trim()),
    });
  }

  for (const c of candidates) {
    try {
      const resolved = new URL(c.url, baseUrl).toString();
      const safe = isSafePublicUrl(resolved);
      if (!safe) continue;
      const lowerPath = safe.pathname.toLowerCase();
      if (lowerPath.endsWith('.svg') || lowerPath.endsWith('.ico')) continue;
      return safe;
    } catch {}
  }

  return null;
}

export async function fetchSafeImageBytes(
  imgUrl: URL,
  minBytes = 3500,
  timeoutMs = 6000,
): Promise<FetchedImageBuffer | null> {
  const res = await fetch(imgUrl.toString(), {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'image/avif,image/webp,image/apng,image/png,image/jpeg,image/*,*/*;q=0.8',
    },
    redirect: 'follow',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) return null;
  if (res.url && !isSafePublicUrl(res.url)) return null;

  const rawCt = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const matchedMime = ALLOWED_IMG_MIMES.find((m) => rawCt === m);
  if (!matchedMime) return null;

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_REMOTE_IMAGE_BYTES) return null;

  const buf = await res.arrayBuffer();
  if (buf.byteLength < minBytes || buf.byteLength > MAX_REMOTE_IMAGE_BYTES) return null;

  return { buffer: buf, contentType: matchedMime };
}

export async function fetchTickerLogoBuffer(
  tickerParam: string | null | undefined,
): Promise<FetchedImageBuffer | null> {
  const clean = (tickerParam || '').trim().replace(/^\$+/, '').toUpperCase();
  if (!/^[A-Z0-9.-]{1,10}$/.test(clean)) return null;

  const cdnUrls = [
    `https://financialmodelingprep.com/image-stock/${encodeURIComponent(clean)}.png`,
    `https://assets.parqet.com/logos/symbol/${encodeURIComponent(clean)}?format=png`,
  ];

  for (const raw of cdnUrls) {
    const safe = isSafePublicUrl(raw);
    if (!safe) continue;
    try {
      const img = await fetchSafeImageBytes(safe, 300, 4000);
      if (img) return img;
    } catch {}
  }
  return null;
}

export type OgSourceLike = {
  raw_url?: string | null;
  canonical_url?: string | null;
  content?: string | null;
};

function extractContentImageUrls(content: string | null | undefined): URL[] {
  if (!content) return [];
  const results: URL[] = [];
  const imgRegex = /<img\s+[^>]*src\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = imgRegex.exec(content)) !== null) {
    const raw = decodeHtmlEntities(match[1].trim());
    const safe = isSafePublicUrl(raw);
    if (!safe) continue;
    const lower = safe.pathname.toLowerCase();
    if (lower.endsWith('.svg') || lower.endsWith('.ico')) continue;
    results.push(safe);
    if (results.length >= 4) break;
  }
  return results;
}

export async function fetchArticleOgImageBuffer(
  article: OgSourceLike,
): Promise<FetchedImageBuffer | null> {
  const urlsToTry = [article.raw_url, article.canonical_url].filter(
    (u): u is string => Boolean(u && u.trim()),
  );

  for (const rawPageUrl of urlsToTry) {
    const safePageUrl = isSafePublicUrl(rawPageUrl);
    if (!safePageUrl) continue;

    try {
      const pageRes = await fetch(safePageUrl.toString(), {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
        cache: 'no-store',
        signal: AbortSignal.timeout(6500),
      });

      if (!pageRes.ok) continue;
      if (pageRes.url && !isSafePublicUrl(pageRes.url)) continue;

      const reader = pageRes.body?.getReader();
      if (!reader) continue;

      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < MAX_HTML_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        total += value.byteLength;
        const previewStr = new TextDecoder().decode(value);
        if (/<\/head>/i.test(previewStr)) break;
      }
      await reader.cancel().catch(() => {});

      const merged = new Uint8Array(total);
      let offset = 0;
      for (const ch of chunks) {
        merged.set(ch, offset);
        offset += ch.byteLength;
      }
      const html = new TextDecoder('utf-8', { fatal: false }).decode(merged);
      const finalBase = pageRes.url ? isSafePublicUrl(pageRes.url) || safePageUrl : safePageUrl;
      const metaImgUrl = extractMetaImageUrl(html, finalBase);
      if (!metaImgUrl) continue;

      const img = await fetchSafeImageBytes(metaImgUrl, 4500, 6000);
      if (img) return img;
    } catch {}
  }

  // Fallback: check embedded <img src="..."> inside RSS/scraped content if present
  for (const contentImgUrl of extractContentImageUrls(article.content)) {
    try {
      const img = await fetchSafeImageBytes(contentImgUrl, 4500, 5500);
      if (img) return img;
    } catch {}
  }

  return null;
}
