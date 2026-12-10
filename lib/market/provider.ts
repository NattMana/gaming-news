import { dataSource } from '@/lib/config';
import { getPool } from '@/lib/db';
import { mockMarketArticles } from '@/lib/market/mock-market-articles';
import {
  type MarketArticle,
  type MarketFilters,
  type MarketPageResult,
  type MarketStats,
  parseAffectedTickers,
} from '@/lib/market/types';

export type ClaimPublishResult =
  | { status: 'not_found' }
  | { status: 'already_posted'; article: MarketArticle }
  | { status: 'in_progress'; article: MarketArticle }
  | { status: 'schema_missing'; error: string }
  | { status: 'claimed'; article: MarketArticle };

export interface MarketProvider {
  list(f: MarketFilters): Promise<MarketPageResult>;
  stats(): Promise<MarketStats>;
  get(id: string): Promise<MarketArticle | null>;
  listAutoPostCandidates(limit?: number): Promise<MarketArticle[]>;
  getLatestFacebookPostedAt(): Promise<string | null>;
  claimFacebookPublish(id: string, allowRepost?: boolean): Promise<ClaimPublishResult>;
  markFacebookPublished(id: string, postId: string): Promise<MarketArticle | null>;
  markFacebookFailed(id: string, errorMessage: string): Promise<MarketArticle | null>;
}

function normalizeMarketRow(raw: Record<string, unknown>): MarketArticle {
  return {
    id: (raw.id as string | number) ?? '',
    url_hash: (raw.url_hash as string | null) ?? null,
    canonical_url: (raw.canonical_url as string | null) ?? null,
    raw_url: (raw.raw_url as string | null) ?? null,
    title: (raw.title as string | null) ?? null,
    content: (raw.content as string | null) ?? null,
    creator: (raw.creator as string | null) ?? null,
    pub_date:
      raw.pub_date instanceof Date
        ? raw.pub_date.toISOString()
        : ((raw.pub_date as string | null) ?? null),
    source: (raw.source as string | null) ?? null,
    category: (raw.category as string | null) ?? null,
    region: (raw.region as string | null) ?? null,
    language: (raw.language as string | null) ?? null,
    fetched_at:
      raw.fetched_at instanceof Date
        ? raw.fetched_at.toISOString()
        : ((raw.fetched_at as string | null) ?? null),
    created_at:
      raw.created_at instanceof Date
        ? raw.created_at.toISOString()
        : ((raw.created_at as string | null) ?? null),
    ai_title: (raw.ai_title as string | null) ?? null,
    ai_short_summary_2_sentences: (raw.ai_short_summary_2_sentences as string | null) ?? null,
    ai_full_summary: (raw.ai_full_summary as string | null) ?? null,
    affected_tickers: (raw.affected_tickers as string | null) ?? null,
    market_impact: (raw.market_impact as string | null) ?? null,
    ai_impact_reason: (raw.ai_impact_reason as string | null) ?? null,
    status: (raw.status as string | null) ?? null,
    retry_count: typeof raw.retry_count === 'number' ? raw.retry_count : Number(raw.retry_count ?? 0),
    last_error: (raw.last_error as string | null) ?? null,
    fb_status: (raw.fb_status as string | null) ?? null,
    fb_post_id: (raw.fb_post_id as string | null) ?? null,
    fb_posted_at:
      raw.fb_posted_at instanceof Date
        ? raw.fb_posted_at.toISOString()
        : ((raw.fb_posted_at as string | null) ?? null),
    fb_error: (raw.fb_error as string | null) ?? null,
  };
}

function matchesMock(a: MarketArticle, f: MarketFilters): boolean {
  if (f.status && f.status !== 'all' && (a.status || '') !== f.status) return false;
  if (f.impact && (a.market_impact || '').trim().toLowerCase() !== f.impact.toLowerCase()) {
    return false;
  }
  if (f.fbPosted) {
    const isPosted = Boolean(a.fb_post_id?.trim() || a.fb_status === 'posted');
    if (f.fbPosted === 'posted' && !isPosted) return false;
    if (f.fbPosted === 'unposted' && isPosted) return false;
  }
  if (f.category && (a.category || '').trim() !== f.category) return false;
  if (f.source && (a.source || '').trim() !== f.source) return false;
  if (f.ticker) {
    const target = f.ticker.trim().replace(/^\$+/, '').toUpperCase();
    const tickers = parseAffectedTickers(a.affected_tickers);
    if (!tickers.includes(target)) return false;
  }
  const q = f.q.trim().toLowerCase();
  if (q) {
    const haystacks = [
      a.ai_title,
      a.title,
      a.ai_short_summary_2_sentences,
      a.ai_full_summary,
      a.ai_impact_reason,
      a.affected_tickers,
      a.source,
      a.category,
    ];
    if (!haystacks.some((h) => h?.toLowerCase().includes(q))) return false;
  }
  return true;
}

class MockMarketProvider implements MarketProvider {
  async list(f: MarketFilters): Promise<MarketPageResult> {
    const found = mockMarketArticles
      .filter((a) => matchesMock(a, f))
      .sort((a, b) => {
        const ta = a.pub_date ? new Date(a.pub_date).getTime() : 0;
        const tb = b.pub_date ? new Date(b.pub_date).getTime() : 0;
        if (tb !== ta) return tb - ta;
        return String(b.id).localeCompare(String(a.id), undefined, { numeric: true });
      });
    const total = found.length;
    const start = (f.page - 1) * f.pageSize;
    return {
      items: found.slice(start, start + f.pageSize),
      page: f.page,
      pageSize: f.pageSize,
      total,
      totalPages: Math.ceil(total / f.pageSize),
    };
  }

  async stats(): Promise<MarketStats> {
    const cutoff = Date.now() - 24 * 3_600_000;
    const statusCounts = { ready: 0, processing: 0, sent: 0, retry: 0, failed: 0 };
    const tickerFreq = new Map<string, number>();
    const categoriesSet = new Set<string>();
    const sourcesSet = new Set<string>();
    let highImpact24h = 0;
    let fbPosted = 0;
    let fbUnposted = 0;

    for (const a of mockMarketArticles) {
      const st = (a.status || '').trim().toLowerCase();
      if (st in statusCounts) {
        statusCounts[st as keyof typeof statusCounts] += 1;
      }
      if (st === 'sent') {
        const isPosted = Boolean(a.fb_post_id?.trim() || a.fb_status === 'posted');
        if (isPosted) fbPosted += 1;
        else fbUnposted += 1;
        const ts = a.pub_date ? new Date(a.pub_date).getTime() : 0;
        if ((a.market_impact || '').trim().toLowerCase() === 'high' && ts >= cutoff) {
          highImpact24h += 1;
        }
        for (const t of parseAffectedTickers(a.affected_tickers)) {
          tickerFreq.set(t, (tickerFreq.get(t) || 0) + 1);
        }
        if (a.category?.trim()) categoriesSet.add(a.category.trim());
        if (a.source?.trim()) sourcesSet.add(a.source.trim());
      }
    }

    const trendingTickers = [...tickerFreq.entries()]
      .map(([ticker, count]) => ({ ticker, count }))
      .sort((a, b) => b.count - a.count || a.ticker.localeCompare(b.ticker))
      .slice(0, 12);

    return {
      totalSent: statusCounts.sent,
      totalAll: mockMarketArticles.length,
      highImpact24h,
      trendingTickers,
      statusCounts,
      fbCounts: { posted: fbPosted, unposted: fbUnposted },
      categories: [...categoriesSet].sort(),
      sources: [...sourcesSet].sort(),
    };
  }

  async get(id: string): Promise<MarketArticle | null> {
    return mockMarketArticles.find((a) => String(a.id) === id) ?? null;
  }

  async listAutoPostCandidates(limit = 25): Promise<MarketArticle[]> {
    const cutoff = Date.now() - 24 * 3_600_000;
    return mockMarketArticles
      .filter((a) => {
        if ((a.status || '').trim() !== 'sent') return false;
        const imp = (a.market_impact || '').trim().toLowerCase();
        if (imp !== 'high' && imp !== 'medium') return false;
        const isPosted = Boolean(a.fb_post_id?.trim() || a.fb_status === 'posted');
        if (isPosted || a.fb_status === 'publishing') return false;
        const ts = a.pub_date ? new Date(a.pub_date).getTime() : 0;
        return ts >= cutoff;
      })
      .sort((a, b) => {
        const ia = (a.market_impact || '').trim().toLowerCase() === 'high' ? 1 : 2;
        const ib = (b.market_impact || '').trim().toLowerCase() === 'high' ? 1 : 2;
        if (ia !== ib) return ia - ib;
        const ta = a.pub_date ? new Date(a.pub_date).getTime() : 0;
        const tb = b.pub_date ? new Date(b.pub_date).getTime() : 0;
        return tb - ta;
      })
      .slice(0, limit);
  }

  async getLatestFacebookPostedAt(): Promise<string | null> {
    let latest = 0;
    for (const a of mockMarketArticles) {
      if (a.fb_posted_at) {
        const t = new Date(a.fb_posted_at).getTime();
        if (Number.isFinite(t) && t > latest) latest = t;
      }
    }
    return latest > 0 ? new Date(latest).toISOString() : null;
  }

  async claimFacebookPublish(id: string, allowRepost = false): Promise<ClaimPublishResult> {
    const article = mockMarketArticles.find((a) => String(a.id) === id);
    if (!article) return { status: 'not_found' };
    if (article.fb_status === 'publishing') {
      return { status: 'in_progress', article };
    }
    if (!allowRepost && (article.fb_post_id?.trim() || article.fb_status === 'posted')) {
      return { status: 'already_posted', article };
    }
    article.fb_status = 'publishing';
    article.fb_error = null;
    return { status: 'claimed', article };
  }

  async markFacebookPublished(id: string, postId: string): Promise<MarketArticle | null> {
    const article = mockMarketArticles.find((a) => String(a.id) === id);
    if (!article) return null;
    article.fb_status = 'posted';
    article.fb_post_id = postId;
    article.fb_posted_at = new Date().toISOString();
    article.fb_error = null;
    return article;
  }

  async markFacebookFailed(id: string, errorMessage: string): Promise<MarketArticle | null> {
    const article = mockMarketArticles.find((a) => String(a.id) === id);
    if (!article) return null;
    article.fb_status = article.fb_post_id?.trim() ? 'posted' : 'failed';
    article.fb_error = errorMessage.slice(0, 500);
    return article;
  }
}

class PostgresMarketProvider implements MarketProvider {
  private fbColsReady = false;

  private async hasFbColumns(): Promise<boolean> {
    if (this.fbColsReady) return true;
    const res = await getPool().query(
      `SELECT COUNT(*)::int AS n
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'market_news_articles'
         AND column_name IN ('fb_status', 'fb_post_id')`,
    );
    if (Number(res.rows[0]?.n || 0) >= 2) {
      this.fbColsReady = true;
    }
    return this.fbColsReady;
  }

  async list(f: MarketFilters): Promise<MarketPageResult> {
    const params: unknown[] = [];
    const whereParts: string[] = [];

    if (f.status && f.status !== 'all') {
      params.push(f.status);
      whereParts.push(`status = $${params.length}`);
    }

    if (f.impact) {
      params.push(f.impact.toLowerCase());
      whereParts.push(`LOWER(BTRIM(market_impact)) = $${params.length}`);
    }

    if (f.fbPosted === 'posted' || f.fbPosted === 'unposted') {
      const hasCols = await this.hasFbColumns();
      if (hasCols) {
        if (f.fbPosted === 'posted') {
          whereParts.push(
            `((fb_post_id IS NOT NULL AND BTRIM(fb_post_id) <> '') OR fb_status = 'posted')`,
          );
        } else {
          whereParts.push(
            `((fb_post_id IS NULL OR BTRIM(fb_post_id) = '') AND COALESCE(fb_status, '') <> 'posted')`,
          );
        }
      } else if (f.fbPosted === 'posted') {
        whereParts.push('FALSE');
      }
    }

    if (f.category) {
      params.push(f.category);
      whereParts.push(`BTRIM(category) = $${params.length}`);
    }

    if (f.source) {
      params.push(f.source);
      whereParts.push(`BTRIM(source) = $${params.length}`);
    }

    if (f.ticker) {
      const cleanTicker = f.ticker.trim().replace(/^\$+/, '').toUpperCase();
      params.push(cleanTicker);
      whereParts.push(
        `EXISTS (
          SELECT 1
          FROM unnest(string_to_array(COALESCE(affected_tickers, ''), ',')) AS tok
          WHERE UPPER(LTRIM(BTRIM(tok), '$')) = $${params.length}
        )`,
      );
    }

    if (f.q.trim()) {
      params.push(`%${f.q.trim()}%`);
      const idx = params.length;
      whereParts.push(
        `(
          ai_title ILIKE $${idx}
          OR title ILIKE $${idx}
          OR ai_short_summary_2_sentences ILIKE $${idx}
          OR ai_full_summary ILIKE $${idx}
          OR ai_impact_reason ILIKE $${idx}
          OR affected_tickers ILIKE $${idx}
          OR source ILIKE $${idx}
          OR category ILIKE $${idx}
        )`,
      );
    }

    const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
    const pool = getPool();

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS n FROM market_news_articles ${whereSql}`,
      params,
    );
    const total = Number(countRes.rows[0]?.n || 0);

    const offset = (f.page - 1) * f.pageSize;
    // Using SELECT * ensures backward compatibility even before optional fb_* columns are added.
    const rowsRes = await pool.query(
      `SELECT *
       FROM market_news_articles
       ${whereSql}
       ORDER BY pub_date DESC NULLS LAST, created_at DESC NULLS LAST, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, f.pageSize, offset],
    );

    return {
      items: rowsRes.rows.map((r) => normalizeMarketRow(r as Record<string, unknown>)),
      page: f.page,
      pageSize: f.pageSize,
      total,
      totalPages: Math.ceil(total / f.pageSize),
    };
  }

  async stats(): Promise<MarketStats> {
    const pool = getPool();
    const hasCols = await this.hasFbColumns();

    const [summaryRes, fbCountRes, tickersRes, categoriesRes, sourcesRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'sent')::int AS total_sent,
          COUNT(*)::int AS total_all,
          COUNT(*) FILTER (
            WHERE status = 'sent'
              AND LOWER(BTRIM(market_impact)) = 'high'
              AND COALESCE(pub_date, created_at, fetched_at) >= NOW() - INTERVAL '24 hours'
          )::int AS high_impact_24h,
          COUNT(*) FILTER (WHERE status = 'ready')::int AS status_ready,
          COUNT(*) FILTER (WHERE status = 'processing')::int AS status_processing,
          COUNT(*) FILTER (WHERE status = 'sent')::int AS status_sent,
          COUNT(*) FILTER (WHERE status = 'retry')::int AS status_retry,
          COUNT(*) FILTER (WHERE status = 'failed')::int AS status_failed
        FROM market_news_articles
      `),
      hasCols
        ? pool.query(`
            SELECT
              COUNT(*) FILTER (
                WHERE status = 'sent'
                  AND ((fb_post_id IS NOT NULL AND BTRIM(fb_post_id) <> '') OR fb_status = 'posted')
              )::int AS fb_posted,
              COUNT(*) FILTER (
                WHERE status = 'sent'
                  AND (fb_post_id IS NULL OR BTRIM(fb_post_id) = '')
                  AND COALESCE(fb_status, '') <> 'posted'
              )::int AS fb_unposted
            FROM market_news_articles
          `)
        : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
      pool.query(`
        SELECT
          UPPER(LTRIM(BTRIM(tok), '$')) AS ticker,
          COUNT(*)::int AS count
        FROM market_news_articles,
          LATERAL unnest(string_to_array(COALESCE(affected_tickers, ''), ',')) AS tok
        WHERE status = 'sent'
          AND BTRIM(tok) <> ''
          AND BTRIM(tok) <> 'ไม่มีข้อมูล'
          AND LOWER(BTRIM(tok)) NOT IN ('none', 'n/a', 'na', 'null', '-', 'unknown')
        GROUP BY UPPER(LTRIM(BTRIM(tok), '$'))
        ORDER BY count DESC, ticker ASC
        LIMIT 12
      `),
      pool.query(`
        SELECT DISTINCT BTRIM(category) AS v
        FROM market_news_articles
        WHERE status = 'sent' AND category IS NOT NULL AND BTRIM(category) <> ''
        ORDER BY v ASC
      `),
      pool.query(`
        SELECT DISTINCT BTRIM(source) AS v
        FROM market_news_articles
        WHERE status = 'sent' AND source IS NOT NULL AND BTRIM(source) <> ''
        ORDER BY v ASC
      `),
    ]);

    const row = summaryRes.rows[0] || {};
    const totalSent = Number(row.total_sent || 0);
    const fbRow = fbCountRes.rows[0];
    const fbCounts = fbRow
      ? {
          posted: Number(fbRow.fb_posted || 0),
          unposted: Number(fbRow.fb_unposted || 0),
        }
      : {
          posted: 0,
          unposted: totalSent,
        };

    return {
      totalSent,
      totalAll: Number(row.total_all || 0),
      highImpact24h: Number(row.high_impact_24h || 0),
      trendingTickers: tickersRes.rows.map((r) => ({
        ticker: String(r.ticker),
        count: Number(r.count || 0),
      })),
      statusCounts: {
        ready: Number(row.status_ready || 0),
        processing: Number(row.status_processing || 0),
        sent: Number(row.status_sent || 0),
        retry: Number(row.status_retry || 0),
        failed: Number(row.status_failed || 0),
      },
      fbCounts,
      categories: categoriesRes.rows.map((r) => String(r.v)),
      sources: sourcesRes.rows.map((r) => String(r.v)),
    };
  }

  async get(id: string): Promise<MarketArticle | null> {
    const res = await getPool().query(
      `SELECT * FROM market_news_articles WHERE id::text = $1 LIMIT 1`,
      [id],
    );
    return res.rows[0] ? normalizeMarketRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async listAutoPostCandidates(limit = 25): Promise<MarketArticle[]> {
    const hasCols = await this.hasFbColumns();
    if (!hasCols) return [];
    const res = await getPool().query(
      `SELECT *
       FROM market_news_articles
       WHERE status = 'sent'
         AND LOWER(BTRIM(market_impact)) IN ('high', 'medium')
         AND COALESCE(pub_date, created_at, fetched_at) >= NOW() - INTERVAL '24 hours'
         AND (fb_post_id IS NULL OR BTRIM(fb_post_id) = '')
         AND COALESCE(fb_status, '') NOT IN ('posted', 'publishing')
       ORDER BY
         CASE WHEN LOWER(BTRIM(market_impact)) = 'high' THEN 1 ELSE 2 END ASC,
         pub_date DESC NULLS LAST,
         created_at DESC NULLS LAST,
         id DESC
       LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => normalizeMarketRow(r as Record<string, unknown>));
  }

  async getLatestFacebookPostedAt(): Promise<string | null> {
    const hasCols = await this.hasFbColumns();
    if (!hasCols) return null;
    const res = await getPool().query(
      `SELECT MAX(fb_posted_at) AS latest
       FROM market_news_articles
       WHERE fb_posted_at IS NOT NULL`,
    );
    const val = res.rows[0]?.latest;
    if (!val) return null;
    return val instanceof Date ? val.toISOString() : String(val);
  }

  async claimFacebookPublish(id: string, allowRepost = false): Promise<ClaimPublishResult> {
    const pool = getPool();
    try {
      const claimSql = allowRepost
        ? `UPDATE market_news_articles
           SET fb_status = 'publishing', fb_error = NULL
           WHERE id::text = $1
             AND COALESCE(fb_status, '') <> 'publishing'
           RETURNING *`
        : `UPDATE market_news_articles
           SET fb_status = 'publishing', fb_error = NULL
           WHERE id::text = $1
             AND (fb_post_id IS NULL OR BTRIM(fb_post_id) = '')
             AND COALESCE(fb_status, '') <> 'publishing'
           RETURNING *`;

      const claimRes = await pool.query(claimSql, [id]);

      if (claimRes.rows[0]) {
        return {
          status: 'claimed',
          article: normalizeMarketRow(claimRes.rows[0] as Record<string, unknown>),
        };
      }

      const existing = await this.get(id);
      if (!existing) return { status: 'not_found' };
      if (!allowRepost && (existing.fb_post_id?.trim() || existing.fb_status === 'posted')) {
        return { status: 'already_posted', article: existing };
      }
      return { status: 'in_progress', article: existing };
    } catch (err) {
      const pgCode =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (pgCode === '42703') {
        return {
          status: 'schema_missing',
          error:
            'ตาราง market_news_articles ยังไม่มีคอลัมน์ fb_status / fb_post_id / fb_posted_at / fb_error กรุณารันคำสั่ง ALTER TABLE ก่อนโพสต์',
        };
      }
      throw err;
    }
  }

  async markFacebookPublished(id: string, postId: string): Promise<MarketArticle | null> {
    const res = await getPool().query(
      `UPDATE market_news_articles
       SET fb_status = 'posted',
           fb_post_id = $2,
           fb_posted_at = NOW(),
           fb_error = NULL
       WHERE id::text = $1
       RETURNING *`,
      [id, postId],
    );
    return res.rows[0] ? normalizeMarketRow(res.rows[0] as Record<string, unknown>) : null;
  }

  async markFacebookFailed(id: string, errorMessage: string): Promise<MarketArticle | null> {
    const res = await getPool().query(
      `UPDATE market_news_articles
       SET fb_status = CASE
             WHEN fb_post_id IS NOT NULL AND BTRIM(fb_post_id) <> '' THEN 'posted'
             ELSE 'failed'
           END,
           fb_error = $2
       WHERE id::text = $1
       RETURNING *`,
      [id, errorMessage.slice(0, 500)],
    );
    return res.rows[0] ? normalizeMarketRow(res.rows[0] as Record<string, unknown>) : null;
  }
}

let provider: MarketProvider | undefined;
export function marketProvider(): MarketProvider {
  if (!provider) {
    provider = dataSource() === 'mock' ? new MockMarketProvider() : new PostgresMarketProvider();
  }
  return provider;
}
