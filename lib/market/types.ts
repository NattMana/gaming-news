export type MarketImpact = 'high' | 'medium' | 'low';
export type MarketPipelineStatus = 'ready' | 'processing' | 'sent' | 'retry' | 'failed';
export type MarketFacebookStatus = 'publishing' | 'posted' | 'failed';

export const AUTOPOST_INTERVAL_OPTIONS = [15, 20, 30, 45, 60, 120] as const;
export type AutoPostIntervalMinutes = (typeof AUTOPOST_INTERVAL_OPTIONS)[number];
export const DEFAULT_AUTOPOST_INTERVAL_MINUTES: AutoPostIntervalMinutes = 60;

export function isValidAutoPostInterval(value: unknown): value is AutoPostIntervalMinutes {
  return (
    typeof value === 'number' &&
    (AUTOPOST_INTERVAL_OPTIONS as readonly number[]).includes(value)
  );
}

export function formatAutoPostIntervalThai(
  minutes: AutoPostIntervalMinutes,
  compact = false,
): string {
  if (minutes === 60) return compact ? '1 ชม.' : '1 ชั่วโมง';
  if (minutes === 120) return compact ? '2 ชม.' : '2 ชั่วโมง';
  return `${minutes} นาที`;
}

export type MarketArticle = {
  id: string | number;
  url_hash: string | null;
  canonical_url: string | null;
  raw_url: string | null;
  title: string | null;
  content: string | null;
  creator: string | null;
  pub_date: string | null;
  source: string | null;
  category: string | null;
  region: string | null;
  language: string | null;
  fetched_at: string | null;
  created_at: string | null;
  ai_title: string | null;
  ai_short_summary_2_sentences: string | null;
  ai_full_summary: string | null;
  affected_tickers: string | null;
  market_impact: string | null;
  ai_impact_reason: string | null;
  status: string | null;
  retry_count: number | null;
  last_error: string | null;
  fb_status?: string | null;
  fb_post_id?: string | null;
  fb_posted_at?: string | null;
  fb_error?: string | null;
};

export type MarketFilters = {
  page: number;
  pageSize: number;
  status: string;
  impact: string;
  fbPosted: string;
  category: string;
  source: string;
  ticker: string;
  q: string;
};

export type MarketPageResult = {
  items: MarketArticle[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type TrendingTicker = {
  ticker: string;
  count: number;
};

export type MarketStatusCounts = {
  ready: number;
  processing: number;
  sent: number;
  retry: number;
  failed: number;
};

export type MarketStats = {
  totalSent: number;
  totalAll: number;
  highImpact24h: number;
  trendingTickers: TrendingTicker[];
  statusCounts: MarketStatusCounts;
  fbCounts?: {
    posted: number;
    unposted: number;
  };
  categories: string[];
  sources: string[];
  fbPageName?: string;
};

const IGNORED_TICKER_VALUES = new Set([
  '',
  'ไม่มีข้อมูล',
  'none',
  'n/a',
  'na',
  'null',
  '-',
  'unknown',
]);

export function parseAffectedTickers(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const cleaned = part.trim().replace(/^\$+/, '').trim();
    if (!cleaned || IGNORED_TICKER_VALUES.has(cleaned.toLowerCase())) continue;
    const upper = cleaned.toUpperCase();
    if (!seen.has(upper)) {
      seen.add(upper);
      result.push(upper);
    }
  }
  return result;
}

export function buildFacebookPostUrl(postId: string | null | undefined): string | null {
  if (!postId) return null;
  const trimmed = postId.trim();
  if (!/^[\w:-]{3,200}$/.test(trimmed)) return null;
  return `https://www.facebook.com/${encodeURIComponent(trimmed)}`;
}
