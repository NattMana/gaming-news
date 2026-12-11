import { NextRequest, NextResponse } from 'next/server';
import { articleProvider } from '@/lib/data/provider';
import { fetchArticleOgImageBuffer } from '@/lib/market/og-fetcher';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^[\w.-]{1,200}$/.test(id)) {
    return NextResponse.json({ found: false, error: 'Invalid article ID' }, { status: 400 });
  }

  let article;
  try {
    article = await articleProvider().get(id);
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
