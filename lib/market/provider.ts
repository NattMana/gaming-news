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

export interface MarketProvider {
  list(f: MarketFilters): Promise<MarketPageResult>;
  stats(): Promise<MarketStats>;
}

const MARKET_ARTICLE_SQL = [
  'id',
  'url_hash',
  'canonical_url',
  'raw_url',
  'title',
  'content',
  'creator',
  'pub_date',
  'source',
  'category',
  'region',
  'language',
  'fetched_at',
  'created_at',
  'ai_title',
  'ai_short_summary_2_sentences',
  'ai_full_summary',
  'affected_tickers',
  'market_impact',
  'ai_impact_reason',
  'status',
  'retry_count',
  'last_error',
].join(',');

function matchesMock(a: MarketArticle, f: MarketFilters): boolean {
  if (f.status && f.status !== 'all' && (a.status || '') !== f.status) return false;
  if (f.impact && (a.market_impact || '').trim().toLowerCase() !== f.impact.toLowerCase()) {
    return false;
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

    for (const a of mockMarketArticles) {
      const st = (a.status || '').trim().toLowerCase();
      if (st in statusCounts) {
        statusCounts[st as keyof typeof statusCounts] += 1;
      }
      if (st === 'sent') {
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
      categories: [...categoriesSet].sort(),
      sources: [...sourcesSet].sort(),
    };
  }
}

/**
 * Read-Only PostgreSQL provider for `market_news_articles`.
 * Strictly executes SELECT statements only.
 */
class PostgresMarketProvider implements MarketProvider {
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
    const rowsRes = await pool.query(
      `SELECT ${MARKET_ARTICLE_SQL}
       FROM market_news_articles
       ${whereSql}
       ORDER BY pub_date DESC NULLS LAST, created_at DESC NULLS LAST, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, f.pageSize, offset],
    );

    return {
      items: rowsRes.rows as MarketArticle[],
      page: f.page,
      pageSize: f.pageSize,
      total,
      totalPages: Math.ceil(total / f.pageSize),
    };
  }

  async stats(): Promise<MarketStats> {
    const pool = getPool();

    const [summaryRes, tickersRes, categoriesRes, sourcesRes] = await Promise.all([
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

    return {
      totalSent: Number(row.total_sent || 0),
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
      categories: categoriesRes.rows.map((r) => String(r.v)),
      sources: sourcesRes.rows.map((r) => String(r.v)),
    };
  }
}

let provider: MarketProvider | undefined;
export function marketProvider(): MarketProvider {
  if (!provider) {
    provider = dataSource() === 'mock' ? new MockMarketProvider() : new PostgresMarketProvider();
  }
  return provider;
}

