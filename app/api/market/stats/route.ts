import { NextResponse } from 'next/server';
import { marketProvider } from '@/lib/market/provider';

export async function GET() {
  try {
    const stats = await marketProvider().stats();
    return NextResponse.json(stats, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    console.error('market stats failed', e instanceof Error ? e.message : 'unknown error');
    return NextResponse.json(
      { error: 'Unable to load US Market statistics.' },
      { status: 503 },
    );
  }
}

