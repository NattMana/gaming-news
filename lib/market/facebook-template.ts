import { type MarketArticle, parseAffectedTickers } from '@/lib/market/types';

function formatImpactLine(impact: string | null): string {
  const norm = (impact || '').trim().toLowerCase();
  if (norm === 'high') return '🔴 ระดับผลกระทบ: สูง (HIGH)';
  if (norm === 'medium') return '🟠 ระดับผลกระทบ: กลาง (MEDIUM)';
  if (norm === 'low') return '🟢 ระดับผลกระทบ: ต่ำ (LOW)';
  return '';
}

function safeSourceUrl(rawUrl: string | null, canonicalUrl: string | null): string | null {
  for (const candidate of [rawUrl, canonicalUrl]) {
    if (!candidate) continue;
    try {
      const u = new URL(candidate);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
    } catch {}
  }
  return null;
}

function tickerToHashtag(ticker: string): string | null {
  const cleaned = ticker.replace(/[^A-Za-z0-9_]/g, '').toUpperCase();
  return cleaned ? `#${cleaned}` : null;
}

export function formatMarketFacebookMessage(article: MarketArticle): string {
  const headline = (article.ai_title || article.title || '').trim() || 'สรุปข่าวตลาดหุ้นสหรัฐฯ';
  const impactLine = formatImpactLine(article.market_impact);
  const reason = (article.ai_impact_reason || '').trim();
  const tickers = parseAffectedTickers(article.affected_tickers);
  const summary = (
    article.ai_full_summary ||
    article.ai_short_summary_2_sentences ||
    ''
  ).trim();
  const source = (article.source || article.creator || '').trim();
  const url = safeSourceUrl(article.raw_url, article.canonical_url);

  const lines: string[] = [`📈 ${headline}`];

  const metaBlock: string[] = [];
  if (impactLine) metaBlock.push(impactLine);
  if (reason) metaBlock.push(`💡 เหตุผล: ${reason}`);
  if (tickers.length > 0) metaBlock.push(`🎯 หุ้นที่เกี่ยวข้อง: ${tickers.join(', ')}`);
  if (metaBlock.length > 0) {
    lines.push('', ...metaBlock);
  }

  if (summary) {
    lines.push('', summary);
  }

  const footerBlock: string[] = [];
  if (source) footerBlock.push(`📰 แหล่งข่าว: ${source}`);
  if (url) footerBlock.push(`🔗 อ่านต้นฉบับ: ${url}`);
  if (footerBlock.length > 0) {
    lines.push('', ...footerBlock);
  }

  const tickerTags = tickers
    .map(tickerToHashtag)
    .filter((tag): tag is string => Boolean(tag));
  const defaultTags = ['#หุ้นอเมริกา', '#ข่าวหุ้นสหรัฐ', '#USMarket'];
  const allTags = [...new Set([...tickerTags, ...defaultTags])];
  lines.push('', allTags.join(' '));

  return lines.join('\n');
}
