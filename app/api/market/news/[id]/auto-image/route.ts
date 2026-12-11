import { NextRequest, NextResponse } from 'next/server';
import {
  fetchArticleOgImageBuffer,
  fetchTickerLogoBuffer,
} from '@/lib/market/og-fetcher';
import { marketProvider } from '@/lib/market/provider';

export const runtime = 'nodejs';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const mode = (req.nextUrl.searchParams.get('mode') || 'og').toLowerCase();

  if (mode === 'logo') {
    const ticker = req.nextUrl.searchParams.get('ticker');
    const clean = (ticker || '').trim().replace(/^\$+/, '').toUpperCase();
    if (!/^[A-Z0-9.-]{1,10}$/.test(clean)) {
      return NextResponse.json({ found: false, error: 'Invalid ticker' }, { status: 400 });
    }
    const img = await fetchTickerLogoBuffer(clean);
    if (!img) {
      return NextResponse.json({ found: false }, { status: 404 });
    }
    return new NextResponse(img.buffer, {
      status: 200,
      headers: {
        'Content-Type': img.contentType,
        'Cache-Control': 'private, max-age=3600',
        'X-Auto-Image-Source': 'ticker-logo',
      },
    });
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

  const ogImg = await fetchArticleOgImageBuffer(article);
  if (ogImg) {
    return new NextResponse(ogImg.buffer, {
      status: 200,
      headers: {
        'Content-Type': ogImg.contentType,
        'Cache-Control': 'private, max-age=900',
        'X-Auto-Image-Source': 'og',
      },
    });
  }

  return NextResponse.json(
    { found: false, reason: 'No accessible og:image on source article' },
    { status: 404, headers: { 'Cache-Control': 'no-store' } },
  );
}
