import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { marketProvider } from '@/lib/market/provider';
import type { MarketFilters } from '@/lib/market/types';

const schema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((n) => [10, 20, 25, 50, 100].includes(n))
    .default(20),
  status: z
    .enum(['', 'sent', 'ready', 'processing', 'retry', 'failed', 'all'])
    .default('sent')
    .transform((v) => v || 'sent'),
  impact: z
    .string()
    .max(20)
    .default('')
    .transform((v) => v.trim().toLowerCase())
    .refine((v) => ['', 'high', 'medium', 'low'].includes(v)),
  fbPosted: z
    .string()
    .max(20)
    .default('')
    .transform((v) => v.trim().toLowerCase())
    .refine((v) => ['', 'posted', 'unposted'].includes(v)),
  category: z.string().max(120).default(''),
  source: z.string().max(120).default(''),
  ticker: z.string().max(40).default(''),
  q: z.string().max(200).default(''),
});

export async function GET(req: NextRequest) {
  try {
    const parsed = schema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid query parameters.' }, { status: 400 });
    }
    const filters: MarketFilters = parsed.data;
    const result = await marketProvider().list(filters);
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    console.error('market news list failed', e instanceof Error ? e.message : 'unknown error');
    return NextResponse.json(
      { error: 'Unable to load US Market news. Check database connection and table permissions.' },
      { status: 503 },
    );
  }
}

