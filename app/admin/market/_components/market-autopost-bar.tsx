'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutoPostStatusSnapshot } from '@/lib/market/auto-poster';
import {
  AUTOPOST_INTERVAL_OPTIONS,
  DEFAULT_AUTOPOST_INTERVAL_MINUTES,
  formatAutoPostIntervalThai,
  isValidAutoPostInterval,
  type AutoPostIntervalMinutes,
} from '@/lib/market/types';

const API_BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
const BANGKOK_TZ = 'Asia/Bangkok';

function formatThaiTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return (
    new Intl.DateTimeFormat('th-TH', {
      timeZone: BANGKOK_TZ,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d) + ' น.'
  );
}

export function MarketAutoPostBar({ onAutoPosted }: { onAutoPosted: () => void }) {
  const [snap, setSnap] = useState<AutoPostStatusSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const prevPostIdRef = useRef<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const r = await fetch(`${API_BASE}/api/market/auto-post`, { cache: 'no-store' });
      if (!r.ok) return;
      const data: AutoPostStatusSnapshot = await r.json();
      setSnap(data);
      if (
        prevPostIdRef.current !== null &&
        data.lastPostId &&
        data.lastPostId !== prevPostIdRef.current
      ) {
        onAutoPosted();
      }
      prevPostIdRef.current = data.lastPostId || '';
    } catch {}
  }, [onAutoPosted]);

  useEffect(() => {
    loadSnapshot();
    const timer = window.setInterval(loadSnapshot, 30_000);
    return () => window.clearInterval(timer);
  }, [loadSnapshot]);

  async function toggleEnabled() {
    if (!snap || busy) return;
    setBusy(true);
    setActionMsg('');
    try {
      const r = await fetch(`${API_BASE}/api/market/auto-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle', enabled: !snap.enabled }),
        cache: 'no-store',
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j?.snapshot) {
        setSnap(j.snapshot);
      } else {
        setActionMsg(j?.error || 'เปลี่ยนสถานะไม่สำเร็จ');
      }
    } catch {
      setActionMsg('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      setBusy(false);
    }
  }

  async function changeInterval(nextMinutes: AutoPostIntervalMinutes) {
    if (!snap || busy) return;
    setBusy(true);
    setActionMsg('');
    try {
      const r = await fetch(`${API_BASE}/api/market/auto-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_interval', intervalMinutes: nextMinutes }),
        cache: 'no-store',
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j?.snapshot) {
        setSnap(j.snapshot);
        setActionMsg(`ปรับเวลาโพสต์อัตโนมัติเป็นทุก ${formatAutoPostIntervalThai(nextMinutes)} แล้ว`);
      } else {
        setActionMsg(j?.error || 'เปลี่ยนความถี่ไม่สำเร็จ');
      }
    } catch {
      setActionMsg('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      setBusy(false);
    }
  }

  async function runOneNow() {
    if (busy) return;
    const confirmed = window.confirm(
      'ยืนยันให้ระบบเลือกข่าว High/Medium อันดับถัดไป 1 ข่าว แล้วโพสต์รูปภาพ + ข้อความลงเพจ Facebook ทันทีเลยหรือไม่?',
    );
    if (!confirmed) return;

    setBusy(true);
    setActionMsg('กำลังเลือกข่าว ดึงรูปภาพ และส่งโพสต์ลงเพจ…');
    try {
      const r = await fetch(`${API_BASE}/api/market/auto-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_now' }),
        cache: 'no-store',
      });
      const j = await r.json().catch(() => null);
      if (j?.snapshot) setSnap(j.snapshot);
      if (r.ok && j?.ok) {
        setActionMsg(j.message || 'โพสต์ข่าวอัตโนมัติ 1 รายการสำเร็จ');
        onAutoPosted();
      } else {
        setActionMsg(j?.message || j?.error || 'ไม่สามารถโพสต์อัตโนมัติได้');
      }
    } catch {
      setActionMsg('เกิดข้อผิดพลาดในการเชื่อมต่อ');
    } finally {
      setBusy(false);
    }
  }

  const enabled = Boolean(snap?.enabled);
  const running = Boolean(snap?.running) || busy;
  const currentInterval: AutoPostIntervalMinutes =
    snap && isValidAutoPostInterval(snap.intervalMinutes)
      ? snap.intervalMinutes
      : DEFAULT_AUTOPOST_INTERVAL_MINUTES;
  const compactIntervalLabel = formatAutoPostIntervalThai(currentInterval, true);

  return (
    <section className={`market-autopost-bar ${enabled ? 'is-on' : ''}`} aria-label="ระบบโพสต์อัตโนมัติ">
      <div className="market-autopost-main">
        <div className="market-autopost-title-wrap">
          <span className={`market-autopost-dot ${enabled ? 'on' : 'off'}`} />
          <div>
            <div className="market-autopost-heading">
              ระบบโพสต์ Facebook อัตโนมัติ (โพสต์ทุก {compactIntervalLabel} · รูปข่าวเพียว + ข้อความ)
              <span className={`market-autopost-badge ${enabled ? 'on' : 'off'}`}>
                {enabled ? 'เปิดทำงาน (ON)' : 'ปิดอยู่ (OFF)'}
              </span>
            </div>
            <div className="market-autopost-meta">
              <span>
                คิวรอโพสต์ (High/Medium 24 ชม.):{' '}
                <b>{snap ? `${snap.eligibleCount} ข่าว` : '…'}</b>
              </span>
              {enabled && snap?.nextRunAt && (
                <>
                  <span className="market-dot">·</span>
                  <span>
                    รอบถัดไป: <b>{formatThaiTime(snap.nextRunAt)}</b>
                  </span>
                </>
              )}
              {snap?.lastAutoPostedAt && (
                <>
                  <span className="market-dot">·</span>
                  <span>
                    โพสต์อัตโนมัติล่าสุด: <b>{formatThaiTime(snap.lastAutoPostedAt)}</b>
                    {snap.lastImageSource && (
                      <> ({snap.lastImageSource === 'og' ? 'รูปเว็บข่าวจริง' : 'รูปกราฟหุ้นสำรอง'})</>
                    )}
                    {snap.lastPostUrl && (
                      <>
                        {' '}
                        <a
                          href={snap.lastPostUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="market-fb-post-link"
                        >
                          ดูโพสต์ ↗
                        </a>
                      </>
                    )}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="market-autopost-controls">
          <label className="market-autopost-interval">
            <span className="market-autopost-interval-label">ความถี่:</span>
            <select
              className="market-autopost-interval-select"
              aria-label="เลือกความถี่การโพสต์อัตโนมัติ"
              value={currentInterval}
              disabled={running || !snap}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (isValidAutoPostInterval(val)) {
                  changeInterval(val);
                }
              }}
            >
              {AUTOPOST_INTERVAL_OPTIONS.map((mins) => (
                <option key={mins} value={mins}>
                  ทุก {formatAutoPostIntervalThai(mins)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="market-autopost-run-btn"
            disabled={running || !snap}
            onClick={runOneNow}
            title="สั่งคัดเลือกและโพสต์ข่าวถัดไป 1 ข่าวทันที (แบบรูปเพียว + ข้อความ)"
          >
            {running ? 'กำลังทำงาน…' : '▶ โพสต์ทันที 1 ข่าว'}
          </button>
          <button
            type="button"
            className={`market-autopost-toggle ${enabled ? 'on' : 'off'}`}
            disabled={running || !snap}
            onClick={toggleEnabled}
          >
            {enabled ? '⏸ ปิด Auto-Post' : `⚡ เปิด Auto-Post (ทุก ${compactIntervalLabel})`}
          </button>
        </div>
      </div>

      {(actionMsg || snap?.lastError) && (
        <div className={`market-autopost-note ${snap?.lastError ? 'is-error' : ''}`}>
          {snap?.lastError || actionMsg}
        </div>
      )}
    </section>
  );
}
