'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { WorkspaceTabs } from '@/app/admin/_components/workspace-tabs';
import { MarketAutoPostBar } from '@/app/admin/market/_components/market-autopost-bar';
import {
  MarketFacebookModal,
  type PublishedPayload,
} from '@/app/admin/market/_components/market-fb-modal';
import {
  buildFacebookPostUrl,
  type MarketArticle,
  type MarketPageResult,
  type MarketStats,
  parseAffectedTickers,
} from '@/lib/market/types';

type UIFilters = {
  page: number;
  pageSize: number;
  impact: '' | 'high' | 'medium' | 'low';
  fbPosted: '' | 'posted' | 'unposted';
  category: string;
  source: string;
  ticker: string;
  q: string;
};

const initialFilters: UIFilters = {
  page: 1,
  pageSize: 20,
  impact: '',
  fbPosted: '',
  category: '',
  source: '',
  ticker: '',
  q: '',
};

const API_BASE = process.env.NEXT_PUBLIC_BASE_PATH || '';
const BANGKOK_TZ = 'Asia/Bangkok';

function buildQuery(f: UIFilters): string {
  const p = new URLSearchParams();
  if (f.page > 1) p.set('page', String(f.page));
  if (f.pageSize !== 20) p.set('pageSize', String(f.pageSize));
  if (f.impact) p.set('impact', f.impact);
  if (f.fbPosted) p.set('fbPosted', f.fbPosted);
  if (f.category) p.set('category', f.category);
  if (f.source) p.set('source', f.source);
  if (f.ticker) p.set('ticker', f.ticker);
  if (f.q.trim()) p.set('q', f.q.trim());
  return p.toString();
}

function formatThaiDateTime(value: string | null | undefined): string {
  if (!value) return 'ไม่ระบุเวลา';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return 'ไม่ระบุเวลา';
  return (
    new Intl.DateTimeFormat('th-TH', {
      timeZone: BANGKOK_TZ,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d) + ' น.'
  );
}

function formatRelativeTime(value: string | null, now: number): string {
  if (!value || !now) return '';
  const ts = new Date(value).getTime();
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, now - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'เมื่อสักครู่';
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ชม. ที่แล้ว`;
  const days = Math.floor(hrs / 24);
  return `${days} วันที่แล้ว`;
}

function safeExternalUrl(rawUrl: string | null, canonicalUrl: string | null): string | null {
  for (const candidate of [rawUrl, canonicalUrl]) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {}
  }
  return null;
}

function ImpactBadge({ impact }: { impact: string | null }) {
  const norm = (impact || '').trim().toLowerCase();
  if (norm === 'high') {
    return <span className="market-impact market-impact-high">🔴 ผลกระทบสูง (HIGH)</span>;
  }
  if (norm === 'medium') {
    return <span className="market-impact market-impact-medium">🟠 ผลกระทบกลาง (MEDIUM)</span>;
  }
  if (norm === 'low') {
    return <span className="market-impact market-impact-low">🟢 ผลกระทบต่ำ (LOW)</span>;
  }
  return <span className="market-impact market-impact-neutral">⚪ ไม่ระบุระดับ</span>;
}

function MarketCard({
  article,
  activeTicker,
  now,
  graphicHref,
  onSelectTicker,
  onOpenPublishModal,
}: {
  article: MarketArticle;
  activeTicker: string;
  now: number;
  graphicHref: string;
  onSelectTicker: (ticker: string) => void;
  onOpenPublishModal: (article: MarketArticle) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const tickers = parseAffectedTickers(article.affected_tickers);
  const headline = (article.ai_title || article.title || '').trim() || 'ไม่มีหัวข้อข่าว';
  const shortSummary = (article.ai_short_summary_2_sentences || '').trim();
  const fullSummary = (article.ai_full_summary || '').trim();
  const reason = (article.ai_impact_reason || '').trim();
  const extUrl = safeExternalUrl(article.raw_url, article.canonical_url);
  const rel = formatRelativeTime(article.pub_date, now);

  const isPosted = Boolean(article.fb_post_id?.trim() || article.fb_status === 'posted');
  const isPublishing = !isPosted && article.fb_status === 'publishing';
  const isFailed = !isPosted && article.fb_status === 'failed';
  const fbPostUrl = buildFacebookPostUrl(article.fb_post_id);

  return (
    <article className="market-card">
      <div className="market-card-top">
        <div className="market-card-badges">
          <ImpactBadge impact={article.market_impact} />
          {article.category?.trim() && (
            <span className="badge market-cat-badge">{article.category.trim()}</span>
          )}
          {isPosted && (
            <span className="market-fb-posted-badge" title="เผยแพร่ลงเพจ Facebook แล้ว">
              ✓ โพสต์แล้ว
              {article.fb_posted_at ? ` · ${formatThaiDateTime(article.fb_posted_at)}` : ''}
            </span>
          )}
        </div>
        <div className="market-card-meta">
          <span className="market-source">
            {article.source?.trim() || article.creator || 'ไม่ระบุแหล่งข่าว'}
          </span>
          <span className="market-dot">·</span>
          <time dateTime={article.pub_date || undefined} title="เวลาประเทศไทย (Asia/Bangkok)">
            {formatThaiDateTime(article.pub_date)}
          </time>
          {rel && (
            <>
              <span className="market-dot">·</span>
              <span className="market-rel">{rel}</span>
            </>
          )}
        </div>
      </div>

      <h2 className="market-card-title">
        <Link href={graphicHref} className="market-card-title-link" title="เปิด Graphic Studio เพื่อแต่งภาพข่าวนี้">
          {headline}
        </Link>
      </h2>

      {reason && (
        <div className="market-reason">
          <span className="market-reason-label">เหตุผลผลกระทบ:</span> {reason}
        </div>
      )}

      <div className="market-tickers-row">
        {tickers.length > 0 ? (
          tickers.map((t) => {
            const isSelected = activeTicker.toUpperCase() === t;
            return (
              <button
                key={t}
                type="button"
                className={`market-ticker-chip ${isSelected ? 'active' : ''}`}
                onClick={() => onSelectTicker(isSelected ? '' : t)}
                title={isSelected ? `ยกเลิกกรอง ${t}` : `กรองข่าวเฉพาะหุ้น ${t}`}
              >
                ${t}
              </button>
            );
          })
        ) : (
          <span className="market-no-ticker">หุ้นที่เกี่ยวข้อง: ไม่มีข้อมูลเฉพาะเจาะจง</span>
        )}
      </div>

      {shortSummary && <p className="market-short-summary">{shortSummary}</p>}

      {expanded && fullSummary && (
        <div className="market-full-summary">
          <div className="market-full-label">สรุปฉบับเต็ม (AI Full Summary)</div>
          <div className="market-full-body">{fullSummary}</div>
        </div>
      )}

      {isFailed && article.fb_error && (
        <div className="market-fb-failed-note" role="alert">
          โพสต์ลง Facebook ล่าสุดไม่สำเร็จ: {article.fb_error}
        </div>
      )}

      <div className="market-card-actions">
        <div className="market-card-actions-left">
          {fullSummary && (
            <button
              type="button"
              className="market-expand-btn"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
            >
              {expanded ? 'ซ่อนสรุปฉบับเต็ม ▲' : 'อ่านสรุปฉบับเต็ม ▼'}
            </button>
          )}
          {extUrl ? (
            <a
              href={extUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="market-source-link"
            >
              อ่านต้นฉบับ ↗
            </a>
          ) : (
            <span className="market-no-ticker">ไม่มีลิงก์ต้นฉบับ</span>
          )}
        </div>

        <div className="market-card-actions-right">
          {isPosted && fbPostUrl && (
            <a
              href={fbPostUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="market-fb-post-link"
            >
              ดูโพสต์บน Facebook ↗
            </a>
          )}
          <Link href={graphicHref} className="market-graphic-btn">
            🎨 แต่งภาพกราฟิก
          </Link>
          <button
            type="button"
            className={`fb-publish-trigger market-fb-btn ${isPosted ? 'market-fb-btn-repost' : ''}`}
            disabled={isPublishing}
            onClick={() => onOpenPublishModal(article)}
          >
            {isPublishing
              ? 'กำลังโพสต์…'
              : isPosted
                ? '↻ โพสต์อีกครั้ง'
                : isFailed
                  ? 'ลองโพสต์ Facebook อีกครั้ง'
                  : 'โพสต์ลง Facebook'}
          </button>
        </div>
      </div>
    </article>
  );
}

export default function USMarketPage() {
  const [filters, setFilters] = useState<UIFilters>(initialFilters);
  const [data, setData] = useState<MarketPageResult | null>(null);
  const [stats, setStats] = useState<MarketStats | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(0);
  const [modalArticle, setModalArticle] = useState<MarketArticle | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const rawImpact = (p.get('impact') || '').toLowerCase();
    const validImpact: UIFilters['impact'] =
      rawImpact === 'high' || rawImpact === 'medium' || rawImpact === 'low' ? rawImpact : '';
    const rawFbPosted = (p.get('fbPosted') || '').toLowerCase();
    const validFbPosted: UIFilters['fbPosted'] =
      rawFbPosted === 'posted' || rawFbPosted === 'unposted' ? rawFbPosted : '';
    const rawSize = Number(p.get('pageSize'));
    setFilters({
      page: Math.max(1, Number(p.get('page')) || 1),
      pageSize: [10, 20, 25, 50].includes(rawSize) ? rawSize : 20,
      impact: validImpact,
      fbPosted: validFbPosted,
      category: p.get('category') || '',
      source: p.get('source') || '',
      ticker: (p.get('ticker') || '').toUpperCase(),
      q: p.get('q') || '',
    });
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const r = await fetch(`${API_BASE}/api/market/stats`, { cache: 'no-store' });
      if (!r.ok) return;
      setStats(await r.json());
    } catch {}
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const loadNews = useCallback(async (f: UIFilters) => {
    try {
      setLoading(true);
      setError('');
      const query = buildQuery(f);
      const r = await fetch(`${API_BASE}/api/market/news${query ? `?${query}` : ''}`, {
        cache: 'no-store',
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'ไม่สามารถโหลดข่าวหุ้นสหรัฐฯ ได้');
      setData(j);
      const u = new URL(location.href);
      u.search = query ? `?${query}` : '';
      history.replaceState(null, '', u.toString());
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : 'ไม่สามารถโหลดข่าวหุ้นสหรัฐฯ ได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => loadNews(filters), 220);
    return () => window.clearTimeout(t);
  }, [filters, loadNews]);

  const patch = <K extends keyof UIFilters>(key: K, value: UIFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value, page: 1 }));
  };

  const handlePublished = useCallback(
    (articleId: string | number, payload: PublishedPayload) => {
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((item) =>
            String(item.id) === String(articleId)
              ? {
                  ...item,
                  fb_status: 'posted',
                  fb_post_id: payload.postId,
                  fb_posted_at: payload.postedAt,
                  fb_error: null,
                }
              : item,
          ),
        };
      });
      setToast('เผยแพร่ข่าวลง Facebook Page สำเร็จ');
      window.setTimeout(() => setToast(''), 3500);
      loadStats();
    },
    [loadStats],
  );

  const hasActiveFilters = Boolean(
    filters.impact ||
      filters.fbPosted ||
      filters.category ||
      filters.source ||
      filters.ticker ||
      filters.q.trim(),
  );

  const currentBackHref = (() => {
    const q = buildQuery(filters);
    return `/admin/market${q ? `?${q}` : ''}`;
  })();

  const makeGraphicHref = (a: MarketArticle) =>
    `/admin/market/${encodeURIComponent(String(a.id))}/graphic?back=${encodeURIComponent(currentBackHref)}`;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">N</span>
          <span className="brand-name">Newsroom</span>
        </div>
        <div className="nav-label">WORKSPACE</div>
        <Link className="nav-item" href="/admin/articles">
          <span className="nav-icon">🎮</span>
          <span className="nav-text">Gaming</span>
        </Link>
        <Link className="nav-item active" href="/admin/market">
          <span className="nav-icon">📈</span>
          <span className="nav-text">US Market</span>
        </Link>
        <div className="sidebar-foot">
          US MARKET
          <br />
          INTELLIGENCE DESK
        </div>
      </aside>

      <main className="main">
        <div className="topline">
          <div className="topline-left">
            <div className="crumb">Workspace&nbsp; / &nbsp;US Market</div>
            <WorkspaceTabs active="market" />
          </div>
          <div className="user-chip">
            <span className="avatar">N</span> News editor
          </div>
        </div>

        <div className="heading-row">
          <div>
            <div className="eyebrow">US EQUITIES &amp; MACRO FEED</div>
            <h1 className="heading">US Market (ข่าวหุ้นสหรัฐฯ)</h1>
            <p className="subheading">
              สรุปข่าวตลาดหุ้นสหรัฐฯ วิเคราะห์ผลกระทบและหุ้นที่เกี่ยวข้องด้วย AI พร้อมโพสต์ลงเพจ Facebook (เวลาไทย Asia/Bangkok)
            </p>
          </div>
          <div className="live-tag">
            <i className="live-dot" />
            Live database (sent)
          </div>
        </div>

        {/* Auto-Post Control Bar (1 news/hour · plain photo + caption) */}
        <MarketAutoPostBar
          onAutoPosted={() => {
            loadNews(filters);
            loadStats();
          }}
        />

        {/* KPI & Pipeline Bar */}
        <section className="market-kpi-grid" aria-label="สรุปภาพรวมข่าวหุ้นสหรัฐฯ">
          <div className="market-kpi-card">
            <div className="market-kpi-label">ข่าวที่ส่งแล้ว (SENT)</div>
            <div className="market-kpi-value">
              {stats ? stats.totalSent.toLocaleString() : '—'}
            </div>
            <div className="market-kpi-sub">
              จากทั้งหมด {stats ? stats.totalAll.toLocaleString() : '—'} รายการในระบบ
            </div>
          </div>

          <div className="market-kpi-card market-kpi-high">
            <div className="market-kpi-label">🔴 HIGH IMPACT (24 ชม.)</div>
            <div className="market-kpi-value">
              {stats ? stats.highImpact24h.toLocaleString() : '—'}
            </div>
            <div className="market-kpi-sub">ข่าวผลกระทบสูงในรอบ 24 ชั่วโมง</div>
          </div>

          <div className="market-kpi-card market-kpi-wide">
            <div className="market-kpi-label">🔥 TRENDING TICKERS (คลิกเพื่อกรอง)</div>
            <div className="market-trending-list">
              {!stats ? (
                <span className="market-no-ticker">กำลังโหลด...</span>
              ) : stats.trendingTickers.length === 0 ? (
                <span className="market-no-ticker">ยังไม่มีข้อมูลหุ้นเด่น</span>
              ) : (
                stats.trendingTickers.map(({ ticker, count }) => {
                  const active = filters.ticker.toUpperCase() === ticker;
                  return (
                    <button
                      key={ticker}
                      type="button"
                      className={`market-ticker-chip ${active ? 'active' : ''}`}
                      onClick={() => patch('ticker', active ? '' : ticker)}
                    >
                      ${ticker} <span className="market-ticker-count">{count}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="market-kpi-card market-kpi-pipeline">
            <div className="market-kpi-label">สถานะ PIPELINE</div>
            <div className="market-pipeline-pills">
              <span className="market-pipe-pill pipe-sent">
                sent: <b>{stats?.statusCounts.sent ?? '—'}</b>
              </span>
              <span className="market-pipe-pill pipe-ready">
                ready: <b>{stats?.statusCounts.ready ?? '—'}</b>
              </span>
              <span className="market-pipe-pill pipe-processing">
                processing: <b>{stats?.statusCounts.processing ?? '—'}</b>
              </span>
              <span className="market-pipe-pill pipe-retry">
                retry: <b>{stats?.statusCounts.retry ?? '—'}</b>
              </span>
              <span className="market-pipe-pill pipe-failed">
                failed: <b>{stats?.statusCounts.failed ?? '—'}</b>
              </span>
            </div>
          </div>
        </section>

        {/* Filter Toolbar */}
        <section className="toolbar">
          <div className="toolbar-top">
            <div className="market-impact-filter" role="group" aria-label="กรองระดับผลกระทบ">
              {(
                [
                  ['', 'ทั้งหมด'],
                  ['high', '🔴 สูง'],
                  ['medium', '🟠 กลาง'],
                  ['low', '🟢 ต่ำ'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val || 'all'}
                  type="button"
                  className={`market-impact-btn ${filters.impact === val ? 'active' : ''}`}
                  onClick={() => patch('impact', val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="market-impact-filter" role="group" aria-label="กรองสถานะการโพสต์ Facebook">
              {(
                [
                  ['', 'FB: ทั้งหมด'],
                  [
                    'unposted',
                    `⏳ ยังไม่โพสต์${stats?.fbCounts ? ` (${stats.fbCounts.unposted})` : ''}`,
                  ],
                  [
                    'posted',
                    `✓ โพสต์แล้ว${stats?.fbCounts ? ` (${stats.fbCounts.posted})` : ''}`,
                  ],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val || 'fb-all'}
                  type="button"
                  className={`market-impact-btn ${filters.fbPosted === val ? 'active' : ''}`}
                  onClick={() => patch('fbPosted', val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              className="select"
              aria-label="กรองตามหมวดหมู่"
              value={filters.category}
              onChange={(e) => patch('category', e.target.value)}
            >
              <option value="">หมวดหมู่: ทั้งหมด</option>
              {stats?.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              className="select"
              aria-label="กรองตามแหล่งข่าว"
              value={filters.source}
              onChange={(e) => patch('source', e.target.value)}
            >
              <option value="">แหล่งข่าว: ทั้งหมด</option>
              {stats?.sources.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>

            <div className="search-wrap">
              <span className="search-symbol">⌕</span>
              <input
                className="search"
                placeholder="ค้นหาหัวข้อข่าว, สรุป AI, เหตุผล หรือชื่อหุ้น..."
                value={filters.q}
                onChange={(e) => patch('q', e.target.value)}
              />
            </div>
          </div>

          <div className="toolbar-bottom">
            <div className="market-active-filters">
              <span>แสดงเฉพาะข่าวสถานะ sent เรียงตามเวลาเผยแพร่ล่าสุด</span>
              {filters.ticker && (
                <button
                  type="button"
                  className="market-active-ticker-pill"
                  onClick={() => patch('ticker', '')}
                >
                  หุ้น: ${filters.ticker} &nbsp;✕
                </button>
              )}
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                className="clear-btn"
                onClick={() => setFilters(initialFilters)}
              >
                ล้างตัวกรองทั้งหมด
              </button>
            )}
          </div>
        </section>

        {/* News Feed Cards */}
        <section className="market-feed-section">
          {error ? (
            <div className="panel error">{error}</div>
          ) : loading && !data ? (
            <div className="panel empty">
              <span className="spinner" /> &nbsp;กำลังโหลดข่าวหุ้นสหรัฐฯ…
            </div>
          ) : !data || data.items.length === 0 ? (
            <div className="panel empty">ไม่พบข่าวหุ้นสหรัฐฯ ที่ตรงกับตัวกรองที่เลือก</div>
          ) : (
            <>
              <div className="market-cards-list">
                {data.items.map((article) => (
                  <MarketCard
                    key={String(article.id)}
                    article={article}
                    activeTicker={filters.ticker}
                    now={now}
                    graphicHref={makeGraphicHref(article)}
                    onSelectTicker={(t) => patch('ticker', t)}
                    onOpenPublishModal={(a) => setModalArticle(a)}
                  />
                ))}
              </div>

              <div className="panel market-pagination-panel">
                <div className="pagination" style={{ borderTop: 0 }}>
                  <span>
                    พบ {data.total.toLocaleString()} ข่าว&nbsp; · &nbsp;หน้า {data.page} จาก{' '}
                    {Math.max(1, data.totalPages)}
                  </span>
                  <div className="page-actions">
                    <select
                      className="select"
                      aria-label="จำนวนข่าวต่อหน้า"
                      value={filters.pageSize}
                      onChange={(e) => patch('pageSize', Number(e.target.value))}
                    >
                      {[10, 20, 25, 50].map((n) => (
                        <option key={n} value={n}>
                          {n} / หน้า
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="page-btn"
                      disabled={filters.page <= 1}
                      onClick={() => setFilters((prev) => ({ ...prev, page: prev.page - 1 }))}
                    >
                      ← ก่อนหน้า
                    </button>
                    <button
                      type="button"
                      className="page-btn"
                      disabled={filters.page >= data.totalPages}
                      onClick={() => setFilters((prev) => ({ ...prev, page: prev.page + 1 }))}
                    >
                      ถัดไป →
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </main>

      {modalArticle && (
        <MarketFacebookModal
          article={modalArticle}
          pageName="หมาใหญ่ หมีข่าว"
          graphicHref={makeGraphicHref(modalArticle)}
          onClose={() => setModalArticle(null)}
          onPublished={handlePublished}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
