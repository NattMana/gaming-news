import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getMarketAutoPostSnapshot,
  runMarketAutoPostCycle,
  setMarketAutoPostEnabled,
  setMarketAutoPostInterval,
} from '@/lib/market/auto-poster';

export const runtime = 'nodejs';

const intervalSchema = z.union([
  z.literal(15),
  z.literal(20),
  z.literal(30),
  z.literal(45),
  z.literal(60),
  z.literal(120),
]);

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('toggle'),
    enabled: z.boolean(),
    intervalMinutes: intervalSchema.optional(),
  }),
  z.object({
    action: z.literal('set_interval'),
    intervalMinutes: intervalSchema,
  }),
  z.object({
    action: z.literal('run_now'),
  }),
]);

function normalizedOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function requestOrigin(req: NextRequest): string | null {
  const configured = normalizedOrigin(process.env.APP_ORIGIN);
  if (configured) return configured;

  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0].trim();
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const host = forwardedHost || req.headers.get('host');
  const protocol = forwardedProto || req.nextUrl.protocol.replace(':', '');
  return normalizedOrigin(host ? `${protocol}://${host}` : req.nextUrl.origin);
}

export async function GET() {
  try {
    const snapshot = await getMarketAutoPostSnapshot();
    return NextResponse.json(snapshot, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    console.error('auto-post status failed', e instanceof Error ? e.message : 'unknown error');
    return NextResponse.json(
      { error: 'ไม่สามารถอ่านสถานะระบบโพสต์อัตโนมัติได้' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (origin && normalizedOrigin(origin) !== requestOrigin(req)) {
    return NextResponse.json({ error: 'Origin check failed.' }, { status: 403 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: 'คำสั่งไม่ถูกต้อง' }, { status: 400 });
  }

  try {
    if (parsed.data.action === 'toggle') {
      const snapshot = await setMarketAutoPostEnabled(
        parsed.data.enabled,
        parsed.data.intervalMinutes,
      );
      return NextResponse.json(
        { ok: true, snapshot },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if (parsed.data.action === 'set_interval') {
      const snapshot = await setMarketAutoPostInterval(parsed.data.intervalMinutes);
      return NextResponse.json(
        { ok: true, snapshot },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const result = await runMarketAutoPostCycle({ manualTrigger: true });
    const snapshot = await getMarketAutoPostSnapshot();
    return NextResponse.json(
      { ok: result.ok, message: result.message, snapshot },
      {
        status: result.ok ? 200 : 422,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  } catch (e) {
    console.error('auto-post control failed', e instanceof Error ? e.message : 'unknown error');
    return NextResponse.json(
      { error: 'ไม่สามารถสั่งงานระบบโพสต์อัตโนมัติได้' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
