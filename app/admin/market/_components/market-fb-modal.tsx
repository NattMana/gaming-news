'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  fetchArticleOgImage,
  generateStockCardImage,
  resolveAutoMarketImage,
} from '@/lib/market/auto-graphic';
import { formatMarketFacebookMessage } from '@/lib/market/facebook-template';
import { buildFacebookPostUrl, type MarketArticle } from '@/lib/market/types';

const API_BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

type PublishState = 'idle' | 'publishing' | 'success' | 'error';
type ImageOriginTag = 'none' | 'og' | 'stock-card' | 'manual';

export type PublishedPayload = {
  postId: string;
  postedAt: string;
};

export function MarketFacebookModal({
  article,
  pageName,
  graphicHref,
  onClose,
  onPublished,
}: {
  article: MarketArticle;
  pageName: string;
  graphicHref: string;
  onClose: () => void;
  onPublished: (articleId: string | number, payload: PublishedPayload) => void;
}) {
  const defaultCaption = useMemo(() => formatMarketFacebookMessage(article), [article]);
  const storageKey = `market-fb-publish-v2:${String(article.id)}:caption`;
  const publishingRef = useRef(false);
  const userModifiedImageRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [caption, setCaption] = useState(defaultCaption);
  const [restored, setRestored] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState('');
  const [imageOrigin, setImageOrigin] = useState<ImageOriginTag>('none');
  const [autoLoading, setAutoLoading] = useState(true);
  const [autoNotice, setAutoNotice] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState<PublishState>('idle');
  const [error, setError] = useState('');
  const [postId, setPostId] = useState(article.fb_post_id || '');

  const busy = status === 'publishing';
  const headline = (article.ai_title || article.title || '').trim() || 'ข่าวตลาดหุ้นสหรัฐฯ';
  const postUrl = buildFacebookPostUrl(postId);
  const isRepost = Boolean(article.fb_post_id?.trim() || article.fb_status === 'posted' || postId);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved !== null && saved.trim()) {
        setCaption(saved);
      } else {
        setCaption(defaultCaption);
      }
    } catch {
      setCaption(defaultCaption);
    }
    setRestored(true);
  }, [defaultCaption, storageKey]);

  useEffect(() => {
    if (!restored || status === 'success') return;
    try {
      sessionStorage.setItem(storageKey, caption);
    } catch {}
  }, [caption, restored, status, storageKey]);

  useEffect(() => {
    if (!imageFile) {
      setImageUrl('');
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  // Automatically attach relevant image (og:image -> fallback to Stock Logo Card) when modal opens
  useEffect(() => {
    let cancelled = false;
    userModifiedImageRef.current = false;
    setAutoLoading(true);
    setAutoNotice('');

    resolveAutoMarketImage(article, API_BASE, { includeHeadlinePanel: true })
      .then((res) => {
        if (cancelled || userModifiedImageRef.current) return;
        setImageFile(res.file);
        setImageOrigin(res.source);
        setAutoNotice(
          res.source === 'og'
            ? 'ดึงภาพปกจากเว็บข่าวต้นฉบับอัตโนมัติแล้ว'
            : 'สร้างภาพกราฟิกโลโก้หุ้นอัตโนมัติแล้ว (เว็บต้นทางไม่เปิดให้ดึงรูปปก)',
        );
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAutoLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [article]);

  const loadSpecificAutoImage = useCallback(
    async (target: 'og' | 'stock-card') => {
      if (busy || status === 'success') return;
      userModifiedImageRef.current = true;
      setAutoLoading(true);
      setAutoNotice('');
      setError('');
      try {
        if (target === 'og') {
          const og = await fetchArticleOgImage(article, API_BASE);
          if (og) {
            setImageFile(og.file);
            setImageOrigin('og');
            setAutoNotice('ดึงภาพปกจากเว็บข่าวต้นฉบับสำเร็จ');
          } else {
            const fallback = await generateStockCardImage(article, API_BASE, {
              includeHeadlinePanel: true,
            });
            setImageFile(fallback.file);
            setImageOrigin('stock-card');
            setAutoNotice('เว็บข่าวต้นทางบล็อก/ไม่มีรูปปก จึงสร้างกราฟิกโลโก้หุ้นให้แทน');
          }
        } else {
          const card = await generateStockCardImage(article, API_BASE, {
            includeHeadlinePanel: true,
          });
          setImageFile(card.file);
          setImageOrigin('stock-card');
          setAutoNotice('สร้างภาพกราฟิกโลโก้หุ้นและพาดหัวข่าวเรียบร้อย');
        }
      } catch {
        setError('ไม่สามารถสร้างรูปภาพอัตโนมัติได้ กรุณาลองเลือกไฟล์ภาพเอง');
      } finally {
        setAutoLoading(false);
      }
    },
    [article, busy, status],
  );

  const applySelectedImage = useCallback((file: File | null | undefined) => {
    if (!file) return;
    if (!ALLOWED_MIME.includes(file.type)) {
      setError('รองรับเฉพาะไฟล์ภาพ PNG, JPG, WEBP หรือ GIF เท่านั้น');
      setStatus('error');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError('ขนาดไฟล์รูปภาพต้องไม่เกิน 10 MB');
      setStatus('error');
      return;
    }
    userModifiedImageRef.current = true;
    setError('');
    setAutoNotice('');
    setStatus((prev) => (prev === 'error' ? 'idle' : prev));
    setImageFile(file);
    setImageOrigin('manual');
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !publishingRef.current) {
        onClose();
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (publishingRef.current) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const pasted = item.getAsFile();
          if (pasted) {
            applySelectedImage(pasted);
            break;
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [applySelectedImage, onClose]);

  async function confirmPublish() {
    if (busy || publishingRef.current) return;
    if (!caption.trim()) {
      setError('กรุณาใส่ข้อความก่อนยืนยันโพสต์ลง Facebook');
      setStatus('error');
      return;
    }

    setStatus('publishing');
    publishingRef.current = true;
    setError('');

    try {
      const endpoint = `${API_BASE}/api/market/news/${encodeURIComponent(String(article.id))}/facebook`;
      let response: Response;

      if (imageFile) {
        const form = new FormData();
        form.set('caption', caption);
        form.set('image', imageFile, imageFile.name || 'market-news.png');
        if (isRepost) form.set('repost', 'true');
        response = await fetch(endpoint, {
          method: 'POST',
          body: form,
          cache: 'no-store',
        });
      } else {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: caption, ...(isRepost ? { repost: true } : {}) }),
          cache: 'no-store',
        });
      }

      const result = await response.json().catch(() => null);

      if (response.status === 409 && result?.code === 'ALREADY_POSTED' && result?.postId) {
        const existingPostId = String(result.postId);
        const existingPostedAt =
          typeof result.postedAt === 'string' ? result.postedAt : new Date().toISOString();
        setPostId(existingPostId);
        setStatus('success');
        onPublished(article.id, { postId: existingPostId, postedAt: existingPostedAt });
        try {
          sessionStorage.removeItem(storageKey);
        } catch {}
        return;
      }

      if (!response.ok || !result?.success || typeof result.postId !== 'string') {
        const diagnostics = [
          result?.stage ? `ขั้นตอน: ${result.stage}` : '',
          result?.photoId ? `Photo ID: ${result.photoId}` : '',
          result?.facebookError?.code != null ? `Facebook code: ${result.facebookError.code}` : '',
          result?.facebookError?.error_subcode != null
            ? `subcode: ${result.facebookError.error_subcode}`
            : '',
        ].filter(Boolean);
        const msg = result?.error || `เผยแพร่ไม่สำเร็จ (HTTP ${response.status})`;
        throw new Error(`${msg}${diagnostics.length ? ` · ${diagnostics.join(' · ')}` : ''}`);
      }

      const newPostId = result.postId;
      const newPostedAt =
        typeof result.postedAt === 'string' ? result.postedAt : new Date().toISOString();
      setStatus('success');
      setPostId(newPostId);
      try {
        sessionStorage.removeItem(storageKey);
      } catch {}
      onPublished(article.id, { postId: newPostId, postedAt: newPostedAt });
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : 'เกิดข้อผิดพลาดขณะเผยแพร่ไปยัง Facebook');
    } finally {
      publishingRef.current = false;
    }
  }

  return (
    <div
      className="market-fb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="market-fb-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="market-fb-dialog">
        <header className="market-fb-dialog-header">
          <div>
            <div className="fb-preview-eyebrow">FACEBOOK · PREVIEW &amp; EDIT (US MARKET)</div>
            <h2 id="market-fb-modal-title">{headline}</h2>
            <p>
              ระบบใส่รูปข่าวให้อัตโนมัติแล้ว — สลับระหว่างรูปต้นฉบับข่าว / กราฟิกโลโก้หุ้น หรือวางรูปเอง (Ctrl+V) ได้ตามต้องการ
            </p>
          </div>
          <button
            type="button"
            className="market-fb-close-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="ปิดหน้าต่าง"
          >
            ✕ ปิด
          </button>
        </header>

        <div className="market-fb-dialog-grid">
          {/* Left: Auto Image Switcher + Live Facebook Post Preview */}
          <section className="fb-preview-card">
            <div className="fb-card-heading">
              <h2>รูปภาพ &amp; ตัวอย่างโพสต์</h2>
              <span>
                {autoLoading
                  ? '✨ กำลังโหลดรูปอัตโนมัติ…'
                  : imageFile
                    ? 'Photo Post (รูป + ข้อความ)'
                    : 'Feed Post (ข้อความล้วน)'}
              </span>
            </div>

            <div
              className={`market-fb-dropzone ${dragOver ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy && status !== 'success') setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (busy || status === 'success') return;
                applySelectedImage(e.dataTransfer.files?.[0]);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                style={{ display: 'none' }}
                disabled={busy || status === 'success'}
                onChange={(e) => {
                  applySelectedImage(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <div className="market-fb-dropzone-actions">
                <button
                  type="button"
                  className={`market-fb-upload-btn ${imageOrigin === 'og' ? 'active' : ''}`}
                  disabled={busy || autoLoading || status === 'success'}
                  onClick={() => loadSpecificAutoImage('og')}
                >
                  📰 รูปต้นฉบับข่าว
                </button>
                <button
                  type="button"
                  className={`market-fb-upload-btn ${imageOrigin === 'stock-card' ? 'active' : ''}`}
                  disabled={busy || autoLoading || status === 'success'}
                  onClick={() => loadSpecificAutoImage('stock-card')}
                >
                  📊 กราฟิกโลโก้หุ้น
                </button>
                <button
                  type="button"
                  className={`market-fb-upload-btn ${imageOrigin === 'manual' ? 'active' : ''}`}
                  disabled={busy || status === 'success'}
                  onClick={() => fileInputRef.current?.click()}
                >
                  ＋ เลือกรูปเอง
                </button>
                <Link href={graphicHref} className="market-fb-studio-link">
                  🎨 แต่งใน Studio ↗
                </Link>
                {imageFile && (
                  <button
                    type="button"
                    className="market-fb-remove-img"
                    disabled={busy || status === 'success'}
                    onClick={() => {
                      userModifiedImageRef.current = true;
                      setImageFile(null);
                      setImageOrigin('none');
                      setAutoNotice('นำรูปออกแล้ว (จะโพสต์เฉพาะข้อความ)');
                    }}
                  >
                    ✕ นำรูปออก
                  </button>
                )}
              </div>
              <small className="market-fb-drop-hint">
                {autoLoading
                  ? 'กำลังดึงรูปปกข่าว / สร้างภาพกราฟิกหุ้นอัตโนมัติ…'
                  : autoNotice
                    ? `${autoNotice} · ลากรูปใหม่มาวางหรือกด Ctrl+V เพื่อเปลี่ยนได้`
                    : imageFile
                      ? `ไฟล์ที่แนบ: ${imageFile.name} (${(imageFile.size / 1024).toFixed(0)} KB)`
                      : 'ลากไฟล์ภาพมาวาง หรือกด Ctrl+V เพื่อวางรูปจากคลิปบอร์ด'}
              </small>
            </div>

            <div className="fb-post-preview market-fb-live-preview">
              <div className="fb-post-author">
                <span>{pageName}</span>
                <small>Facebook Page · เมื่อสักครู่ · 🌐</small>
              </div>
              <p className="market-fb-preview-text">
                {caption || 'พิมพ์ข้อความที่ต้องการเผยแพร่...'}
              </p>
              {imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={imageUrl} alt="ตัวอย่างรูปภาพในโพสต์ Facebook" />
              )}
            </div>

            <button
              type="button"
              className="fb-secondary-button"
              disabled={busy || status === 'success'}
              onClick={() => setCaption(defaultCaption)}
            >
              ↺ รีเซ็ตกลับเป็นข้อความอัตโนมัติ
            </button>
          </section>

          {/* Right: Editable Caption & Publish Trigger */}
          <section className="fb-preview-card fb-caption-card">
            <div className="fb-card-heading">
              <h2>ข้อความโพสต์ (Caption)</h2>
              <span>{caption.length.toLocaleString()} characters</span>
            </div>
            <label className="fb-caption-label" htmlFor="market-fb-caption">
              แก้ไขข้อความก่อนโพสต์
            </label>
            <textarea
              id="market-fb-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={15}
              placeholder="ใส่ข้อความข่าวหุ้นที่ต้องการเผยแพร่"
              disabled={busy || status === 'success'}
            />

            {isRepost && status !== 'success' && (
              <div className="market-fb-repost-warn" role="note">
                ⚠️ ข่าวนี้เคยโพสต์ลงเพจไปแล้ว
                {postUrl && (
                  <>
                    {' '}
                    (
                    <a
                      href={postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: 'underline', fontWeight: 700 }}
                    >
                      ดูโพสต์ล่าสุด ↗
                    </a>
                    )
                  </>
                )}{' '}
                — หากกดยืนยันด้านล่าง ระบบจะสร้างโพสต์ใหม่บนเพจอีกครั้ง
              </div>
            )}

            {error && (
              <div className="fb-publish-error" role="alert">
                {error}
              </div>
            )}

            {status === 'success' && (
              <div className="fb-publish-success" role="status">
                เผยแพร่โพสต์ไปยัง Facebook Page สำเร็จ
                {postId ? ` · Post ID: ${postId}` : ''}
                {postUrl && (
                  <>
                    {' '}
                    ·{' '}
                    <a
                      href={postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ textDecoration: 'underline', fontWeight: 700 }}
                    >
                      เปิดดูโพสต์บน Facebook ↗
                    </a>
                  </>
                )}
              </div>
            )}

            <button
              type="button"
              className="fb-confirm-button"
              onClick={confirmPublish}
              disabled={busy || autoLoading || status === 'success' || !caption.trim()}
            >
              {status === 'publishing'
                ? 'กำลังโพสต์ลง Facebook…'
                : autoLoading
                  ? 'กำลังเตรียมรูปอัตโนมัติ…'
                  : status === 'success'
                    ? '✓ โพสต์แล้ว (Published)'
                    : isRepost
                      ? imageFile
                        ? 'Confirm & Repost (ยืนยันโพสต์รูป + ข้อความซ้ำ)'
                        : 'Confirm & Repost (ยืนยันโพสต์ข้อความซ้ำ)'
                      : imageFile
                        ? 'Confirm & Publish (โพสต์รูปภาพ + ข้อความ)'
                        : 'Confirm & Publish (โพสต์ข้อความ)'}
            </button>

            {status === 'success' && (
              <button
                type="button"
                className="fb-secondary-button"
                style={{ width: '100%', marginTop: 8 }}
                onClick={() => setStatus('idle')}
              >
                ↻ แก้ไขเพื่อโพสต์ซ้ำอีกรอบ
              </button>
            )}

            <small className="fb-caption-note">
              ข้อความและรูปที่เลือกใช้สำหรับโพสต์ลง Facebook เท่านั้น ไม่แก้ข้อมูลต้นฉบับในฐานข้อมูล
            </small>
          </section>
        </div>
      </div>
    </div>
  );
}
