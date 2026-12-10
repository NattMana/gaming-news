import { NextRequest, NextResponse } from 'next/server';
import { marketProvider } from '@/lib/market/provider';

export const runtime = 'nodejs';

const MAX_HTML_BYTES = 300 * 1024;
const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMG_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isSafePublicUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    // Block localhost, internal Docker service names (no dot), IPv6 loopback, and private IPv4 ranges.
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

async function fetchSafeImageBytes(
  imgUrl: URL,
  minBytes = 3500,
  timeoutMs = 6000,
): Promise<{ buffer: ArrayBuffer; contentType: string } | null> {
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

  // Verify final redirected URL is also safe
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

async function handleTickerLogo(tickerParam: string | null) {
  const clean = (tickerParam || '').trim().replace(/^\$+/, '').toUpperCase();
  if (!/^[A-Z0-9.-]{1,10}$/.test(clean)) {
    return NextResponse.json({ found: false, error: 'Invalid ticker' }, { status: 400 });
  }

  const cdnUrls = [
    `https://financialmodelingprep.com/image-stock/${encodeURIComponent(clean)}.png`,
    `https://assets.parqet.com/logos/symbol/${encodeURIComponent(clean)}?format=png`,
  ];

  for (const raw of cdnUrls) {
    const safe = isSafePublicUrl(raw);
    if (!safe) continue;
    try {
      const img = await fetchSafeImageBytes(safe, 300, 4000);
      if (img) {
        return new NextResponse(img.buffer, {
          status: 200,
          headers: {
            'Content-Type': img.contentType,
            'Cache-Control': 'private, max-age=3600',
            'X-Auto-Image-Source': 'ticker-logo',
          },
        });
      }
    } catch {}
  }

  return NextResponse.json({ found: false }, { status: 404 });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const mode = (req.nextUrl.searchParams.get('mode') || 'og').toLowerCase();

  if (mode === 'logo') {
    return handleTickerLogo(req.nextUrl.searchParams.get('ticker'));
  }

  const { id } = await params;
  if (!/^[\w.-]{1,200}$/.test(id)) {
    return NextResponse.json({ found: false, error: 'Invalid article ID' }, { status: 400 });
  }

  let article;
  try {
    article = await marketProvider().get(id);
  } catch {
    return NextResponse.json({ found: false, error: 'Database lookup failed' }, { status: 503 });
  }

  if (!article) {
    return NextResponse.json({ found: false, error: 'Article not found' }, { status: 404 });
  }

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
        // Stop reading once </head> is reached to save bandwidth & latency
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
      if (img) {
        return new NextResponse(img.buffer, {
          status: 200,
          headers: {
            'Content-Type': img.contentType,
            'Cache-Control': 'private, max-age=900',
            'X-Auto-Image-Source': 'og',
          },
        });
      }
    } catch {}
  }

  return NextResponse.json(
    { found: false, reason: 'No accessible og:image on source article' },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );
}
