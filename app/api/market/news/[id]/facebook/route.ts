import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { formatMarketFacebookMessage } from '@/lib/market/facebook-template';
import { marketProvider } from '@/lib/market/provider';
import { buildFacebookPostUrl } from '@/lib/market/types';

export const runtime = 'nodejs';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const idSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.-]+$/);

const jsonBodySchema = z
  .object({
    message: z.string().max(63_000).optional(),
    repost: z.boolean().optional(),
  })
  .strict();

function hasValidImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') {
    return (
      bytes.length >= PNG_SIGNATURE.length &&
      PNG_SIGNATURE.every((v, idx) => bytes[idx] === v)
    );
  }
  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/gif') {
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38
    );
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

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

function errorResponse(error: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json(
    {
      success: false,
      error,
      ...extra,
    },
    {
      status,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

function safeFacebookError(error: unknown, accessToken: string) {
  if (!error || typeof error !== 'object') return null;
  const details = error as Record<string, unknown>;
  return {
    message:
      typeof details.message === 'string'
        ? details.message.replaceAll(accessToken, '[redacted]').slice(0, 500)
        : undefined,
    type: typeof details.type === 'string' ? details.type : undefined,
    code:
      typeof details.code === 'number' || typeof details.code === 'string'
        ? details.code
        : undefined,
    error_subcode:
      typeof details.error_subcode === 'number' || typeof details.error_subcode === 'string'
        ? details.error_subcode
        : undefined,
  };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // 1. Validate Origin (CSRF protection matching Gaming publish route)
  const origin = req.headers.get('origin');
  if (origin && normalizedOrigin(origin) !== requestOrigin(req)) {
    return errorResponse('Origin check failed.', 403);
  }

  // 2. Validate article ID
  const { id } = await params;
  if (!idSchema.safeParse(id).success) {
    return errorResponse('รหัสข่าวไม่ถูกต้อง (Invalid article ID).', 400);
  }

  // 3. Parse either multipart/form-data (with optional image file) or JSON body
  const contentType = req.headers.get('content-type') || '';
  let customMessage: string | undefined;
  let allowRepost = false;
  let imageFile: File | null = null;
  let validatedImageBuffer: ArrayBuffer | null = null;

  if (contentType.includes('multipart/form-data')) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return errorResponse('ข้อมูลอัปโหลดแบบ multipart ไม่ถูกต้อง', 400);
    }
    const rawRepost = form.get('repost');
    allowRepost = rawRepost === 'true' || rawRepost === '1';
    const rawMsg = form.get('message') ?? form.get('caption');
    if (rawMsg !== null) {
      if (typeof rawMsg !== 'string') {
        return errorResponse('รูปแบบข้อความโพสต์ไม่ถูกต้อง', 400);
      }
      customMessage = rawMsg;
    }
    const rawImage = form.get('image');
    if (rawImage !== null && rawImage !== '') {
      if (!(rawImage instanceof File)) {
        return errorResponse('ไฟล์รูปภาพที่อัปโหลดไม่ถูกต้อง', 400);
      }
      if (!ALLOWED_IMAGE_TYPES.has(rawImage.type)) {
        return errorResponse('รองรับเฉพาะไฟล์ภาพ PNG, JPG, WEBP หรือ GIF เท่านั้น', 400);
      }
      if (!rawImage.size || rawImage.size > MAX_IMAGE_BYTES) {
        return errorResponse('ขนาดไฟล์ภาพต้องไม่เกิน 10 MB', 413);
      }
      const buf = await rawImage.arrayBuffer();
      if (!hasValidImageSignature(new Uint8Array(buf), rawImage.type)) {
        return errorResponse('เนื้อหาไฟล์ภาพไม่ตรงตามรูปแบบ (Invalid image signature)', 400);
      }
      imageFile = rawImage;
      validatedImageBuffer = buf;
    }
  } else {
    let rawBody: unknown = {};
    try {
      const text = await req.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return errorResponse('รูปแบบข้อมูล JSON ไม่ถูกต้อง', 400);
    }
    const parsedBody = jsonBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return errorResponse('ข้อความโพสต์ไม่ถูกต้อง หรือยาวเกินกำหนด (สูงสุด 63,000 ตัวอักษร)', 400);
    }
    customMessage = parsedBody.data.message;
    allowRepost = Boolean(parsedBody.data.repost);
  }

  if (customMessage !== undefined) {
    if (!customMessage.trim()) {
      return errorResponse('ข้อความที่จะโพสต์ต้องไม่เป็นค่าว่าง', 400);
    }
    if (customMessage.length > 63_000) {
      return errorResponse('ข้อความโพสต์ยาวเกินกำหนด (สูงสุด 63,000 ตัวอักษร)', 400);
    }
  }

  // 4. Pre-check article existence & already-posted status before checking FB env
  const provider = marketProvider();
  let existing;
  try {
    existing = await provider.get(id);
  } catch (e) {
    console.error(
      '[Market Facebook Publish] Lookup failed',
      e instanceof Error ? e.message : 'unknown error',
    );
    return errorResponse('ไม่สามารถเชื่อมต่อฐานข้อมูลเพื่อตรวจสอบข่าวได้', 503);
  }

  if (!existing) {
    return errorResponse('ไม่พบข่าวหุ้นรายการนี้ในฐานข้อมูล', 404);
  }

  if (!allowRepost && (existing.fb_post_id?.trim() || existing.fb_status === 'posted')) {
    return errorResponse('ข่าวนี้ถูกโพสต์ลง Facebook ไปแล้ว', 409, {
      code: 'ALREADY_POSTED',
      postId: existing.fb_post_id || null,
      postedAt: existing.fb_posted_at || null,
      postUrl: buildFacebookPostUrl(existing.fb_post_id),
    });
  }

  // 5. Resolve Facebook Page credentials from existing .env
  const pageId = (process.env.FACEBOOK_PAGE_ID || '').trim();
  const accessToken = (process.env.FACEBOOK_PAGE_ACCESS_TOKEN || '').trim();
  const version = (process.env.FACEBOOK_GRAPH_API_VERSION || 'v27.0').trim();

  if (!pageId || !/^\d+$/.test(pageId) || !accessToken) {
    return errorResponse(
      'ยังไม่ได้ตั้งค่า FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN ใน .env บนเซิร์ฟเวอร์',
      503,
    );
  }

  if (!/^v\d+\.\d+$/.test(version)) {
    return errorResponse('รูปแบบเลขเวอร์ชัน Facebook Graph API ใน .env ไม่ถูกต้อง (เช่น v27.0)', 503);
  }

  // 6. Claim atomic DB lock to prevent duplicate or concurrent posts
  let claim;
  try {
    claim = await provider.claimFacebookPublish(id, allowRepost);
  } catch (e) {
    console.error(
      '[Market Facebook Publish] Claim failed',
      e instanceof Error ? e.message : 'unknown error',
    );
    return errorResponse('ไม่สามารถจองสถานะการโพสต์ในฐานข้อมูลได้', 503);
  }

  if (claim.status === 'not_found') {
    return errorResponse('ไม่พบข่าวหุ้นรายการนี้ในฐานข้อมูล', 404);
  }
  if (claim.status === 'schema_missing') {
    return errorResponse(claim.error, 503, { code: 'SCHEMA_MISSING' });
  }
  if (claim.status === 'already_posted') {
    return errorResponse('ข่าวนี้ถูกโพสต์ลง Facebook ไปแล้ว', 409, {
      code: 'ALREADY_POSTED',
      postId: claim.article.fb_post_id || null,
      postedAt: claim.article.fb_posted_at || null,
      postUrl: buildFacebookPostUrl(claim.article.fb_post_id),
    });
  }
  if (claim.status === 'in_progress') {
    return errorResponse('ข่าวนี้กำลังอยู่ในระหว่างการส่งโพสต์ กรุณารอสักครู่', 409, {
      code: 'PUBLISH_IN_PROGRESS',
    });
  }

  const finalMessage = (customMessage ?? formatMarketFacebookMessage(claim.article)).trim();
  if (!finalMessage) {
    await provider.markFacebookFailed(id, 'ข้อความโพสต์ว่างเปล่า').catch(() => {});
    return errorResponse('ไม่สามารถสร้างข้อความสำหรับโพสต์ได้', 400);
  }

  const isPhotoPost = Boolean(imageFile && validatedImageBuffer);
  const stage = isPhotoPost ? 'photo_publish' : 'feed_publish';

  // 7. Publish photo post (/{pageId}/photos) or text feed post (/{pageId}/feed)
  try {
    let response: Response;
    const startedAt = Date.now();

    if (imageFile && validatedImageBuffer) {
      const upload = new FormData();
      upload.set(
        'source',
        new Blob([validatedImageBuffer], { type: imageFile.type }),
        imageFile.name || 'market-news.png',
      );
      upload.set('caption', finalMessage);
      upload.set('published', 'true');
      upload.set('access_token', accessToken);

      console.log('[Market Facebook Publish] Starting photo post', {
        articleId: id,
        pageId,
        version,
        imageType: imageFile.type,
        imageSize: imageFile.size,
        captionLength: finalMessage.length,
      });

      response = await fetch(`https://graph.facebook.com/${version}/${pageId}/photos`, {
        method: 'POST',
        body: upload,
        cache: 'no-store',
        signal: AbortSignal.timeout(60_000),
      });
    } else {
      const formBody = new URLSearchParams();
      formBody.set('message', finalMessage);
      formBody.set('access_token', accessToken);

      console.log('[Market Facebook Publish] Starting feed post', {
        articleId: id,
        pageId,
        version,
        messageLength: finalMessage.length,
      });

      response = await fetch(`https://graph.facebook.com/${version}/${pageId}/feed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody.toString(),
        cache: 'no-store',
        signal: AbortSignal.timeout(60_000),
      });
    }

    const result = await response.json().catch(() => null);
    const fbError = safeFacebookError(result?.error, accessToken);

    console.log('[Market Facebook Publish] Response received', {
      articleId: id,
      stage,
      status: response.status,
      durationMs: Date.now() - startedAt,
      success: response.ok,
      hasId: typeof result?.id === 'string',
      hasPostId: typeof result?.post_id === 'string',
      error: fbError,
    });

    if (!response.ok || result?.error || typeof result?.id !== 'string') {
      const errMessage =
        fbError?.message ||
        (isPhotoPost ? 'Facebook ปฏิเสธการเผยแพร่รูปภาพและโพสต์' : 'Facebook ปฏิเสธการเผยแพร่โพสต์');
      await provider.markFacebookFailed(id, errMessage).catch(() => {});
      return NextResponse.json(
        {
          success: false,
          stage,
          error: errMessage,
          facebookError: fbError
            ? {
                type: fbError.type,
                code: fbError.code,
                error_subcode: fbError.error_subcode,
              }
            : null,
        },
        {
          status: 502,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }

    const resolvedPostId =
      typeof result.post_id === 'string' && result.post_id.trim()
        ? result.post_id.trim()
        : result.id;
    const updated = await provider.markFacebookPublished(id, resolvedPostId);
    const postedAt = updated?.fb_posted_at || new Date().toISOString();

    return NextResponse.json(
      {
        success: true,
        photoId: isPhotoPost ? result.id : null,
        postId: resolvedPostId,
        postedAt,
        postUrl: buildFacebookPostUrl(resolvedPostId),
        article: updated,
        message: isPhotoPost
          ? 'เผยแพร่รูปภาพและข่าวหุ้นลง Facebook Page สำเร็จ'
          : 'เผยแพร่ข่าวหุ้นลง Facebook Page สำเร็จ',
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    const errName = e instanceof Error ? e.name : 'UnknownError';
    console.error('[Market Facebook Publish] Request failed', {
      articleId: id,
      stage,
      errorName: errName,
    });
    await provider
      .markFacebookFailed(id, `เชื่อมต่อ Facebook Graph API ไม่สำเร็จ (${errName})`)
      .catch(() => {});
    return errorResponse('ไม่สามารถเชื่อมต่อ Facebook Graph API เพื่อส่งโพสต์ได้', 502);
  }
}
