import { detectMarketSentiment } from '@/lib/market/sentiment';
import { type MarketArticle, parseAffectedTickers } from '@/lib/market/types';

export type AutoImageResult = {
  file: File;
  dataUrl: string;
  source: 'og' | 'stock-card';
};

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function nextRand(state: { s: number }): number {
  let x = state.s || 123456789;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.s = x >>> 0;
  return (state.s % 10000) / 10000;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToPngResult(
  canvas: HTMLCanvasElement,
  filename: string,
  source: 'og' | 'stock-card',
): Promise<AutoImageResult> {
  const dataUrl = canvas.toDataURL('image/png');
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('ไม่สามารถแปลงภาพเป็น PNG ได้'));
        return;
      }
      const file = new File([blob], filename, { type: 'image/png' });
      resolve({ file, dataUrl, source });
    }, 'image/png');
  });
}

function wrapThaiText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const Seg = (
    Intl as unknown as {
      Segmenter?: new (
        locale: string,
        opts: { granularity: string },
      ) => { segment(s: string): Iterable<{ segment: string }> };
    }
  ).Segmenter;
  const parts = Seg
    ? Array.from(new Seg('th', { granularity: 'word' }).segment(clean), (p) => p.segment)
    : clean.split(/(\s+)/).filter(Boolean);

  const lines: string[] = [];
  let line = '';
  for (const part of parts) {
    if (!line && /^\s+$/.test(part)) continue;
    const candidate = line + part;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line.trimEnd());
      line = part.trimStart();
      if (lines.length >= maxLines) break;
    } else {
      line = candidate;
    }
  }
  if (lines.length < maxLines && line.trim()) {
    lines.push(line.trim());
  } else if (lines.length === maxLines && line.trim()) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\.*$/, '') + '…';
  }
  return lines;
}

export async function fetchArticleOgImage(
  article: MarketArticle,
  apiBase: string,
): Promise<AutoImageResult | null> {
  try {
    const res = await fetch(
      `${apiBase}/api/market/news/${encodeURIComponent(String(article.id))}/auto-image?mode=og`,
      { cache: 'no-store' },
    );
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;

    const blob = await res.blob();
    if (blob.size < 3000) return null;

    const img = await loadImageFromBlob(blob);
    if (img.naturalWidth < 200 || img.naturalHeight < 140) return null;

    // Normalize to clean PNG (max 1280px wide) so both Graphic Studio & FB upload work seamlessly
    const scale = Math.min(1, 1280 / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return await canvasToPngResult(canvas, `market-og-${String(article.id)}.png`, 'og');
  } catch {
    return null;
  }
}

async function fetchTickerLogoImage(
  articleId: string | number,
  ticker: string,
  apiBase: string,
): Promise<HTMLImageElement | null> {
  try {
    const res = await fetch(
      `${apiBase}/api/market/news/${encodeURIComponent(String(articleId))}/auto-image?mode=logo&ticker=${encodeURIComponent(ticker)}`,
    );
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    const blob = await res.blob();
    return await loadImageFromBlob(blob);
  } catch {
    return null;
  }
}

export async function generateStockCardImage(
  article: MarketArticle,
  apiBase: string,
  options?: { includeHeadlinePanel?: boolean },
): Promise<AutoImageResult> {
  const includeHeadline = Boolean(options?.includeHeadlinePanel);
  const width = 940;
  const heroHeight = 520;
  const height = includeHeadline ? 788 : heroHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const impact = (article.market_impact || '').trim().toLowerCase();
  const sentiment = detectMarketSentiment(article);

  const impactPill =
    impact === 'high'
      ? {
          pillBg: 'rgba(225, 29, 72, 0.28)',
          pillBorder: 'rgba(251, 113, 133, 0.6)',
          pillText: '#fecdd3',
          impactLabel: 'HIGH IMPACT',
        }
      : impact === 'medium'
        ? {
            pillBg: 'rgba(217, 119, 6, 0.28)',
            pillBorder: 'rgba(251, 191, 36, 0.6)',
            pillText: '#fde68a',
            impactLabel: 'MEDIUM IMPACT',
          }
        : {
            pillBg: 'rgba(5, 150, 105, 0.28)',
            pillBorder: 'rgba(52, 211, 153, 0.6)',
            pillText: '#a7f3d0',
            impactLabel: impact === 'low' ? 'LOW IMPACT' : 'US MARKET UPDATE',
          };

  const chartTheme =
    sentiment === 'bullish'
      ? {
          bg0: '#071521',
          bg1: '#0b2628',
          bg2: '#0f3d33',
          accent: '#34d399',
          accentGlow: 'rgba(52, 211, 153, 0.27)',
          upward: true,
        }
      : sentiment === 'bearish'
        ? {
            bg0: '#0b1120',
            bg1: '#211226',
            bg2: '#481224',
            accent: '#fb7185',
            accentGlow: 'rgba(251, 113, 133, 0.27)',
            upward: false,
          }
        : {
            bg0: '#091426',
            bg1: '#10213a',
            bg2: '#173154',
            accent: '#38bdf8',
            accentGlow: 'rgba(56, 189, 248, 0.24)',
            upward: null as boolean | null,
          };

  const palette = { ...chartTheme, ...impactPill };

  // 1. Deep financial backdrop gradient
  const grad = ctx.createLinearGradient(0, 0, width, heroHeight);
  grad.addColorStop(0, palette.bg0);
  grad.addColorStop(0.55, palette.bg1);
  grad.addColorStop(1, palette.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, heroHeight);

  // Radial spotlight glow
  const radial = ctx.createRadialGradient(width * 0.72, heroHeight * 0.42, 20, width * 0.72, heroHeight * 0.42, 360);
  radial.addColorStop(0, palette.accentGlow);
  radial.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, width, heroHeight);

  // 2. Subtle market terminal grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
  ctx.lineWidth = 1;
  for (let x = 60; x < width; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, heroHeight);
    ctx.stroke();
  }
  for (let y = 60; y < heroHeight; y += 70) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // 3. Procedural financial chart curve + candlesticks seeded by article ID
  const rng = { s: hashSeed(`${String(article.id)}-${article.ai_title || article.title || ''}`) };
  const pts: { x: number; y: number }[] = [];
  const steps = 22;
  let curY =
    palette.upward === true
      ? heroHeight * 0.76
      : palette.upward === false
        ? heroHeight * 0.3
        : heroHeight * 0.52;
  const drift = palette.upward === true ? -8.2 : palette.upward === false ? 7.8 : 0.2;
  for (let i = 0; i <= steps; i++) {
    const x = (width / steps) * i;
    curY = Math.max(95, Math.min(heroHeight - 55, curY + drift + (nextRand(rng) - 0.48) * 44));
    pts.push({ x, y: curY });
  }

  // Area fill under chart
  const areaGrad = ctx.createLinearGradient(0, 90, 0, heroHeight);
  areaGrad.addColorStop(0, palette.accentGlow);
  areaGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.beginPath();
  ctx.moveTo(pts[0].x, heroHeight);
  for (const p of pts) ctx.lineTo(p.x, p.y);
  ctx.lineTo(pts[pts.length - 1].x, heroHeight);
  ctx.closePath();
  ctx.fillStyle = areaGrad;
  ctx.fill();

  // Glowing trend line
  ctx.save();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 3.5;
  ctx.shadowColor = palette.accent;
  ctx.shadowBlur = 16;
  ctx.beginPath();
  pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
  ctx.restore();

  // Subtle candlesticks along the right half
  for (let i = 9; i < pts.length - 1; i++) {
    const p = pts[i];
    const open = p.y + (nextRand(rng) - 0.5) * 24;
    const close = pts[i + 1].y;
    const high = Math.min(open, close) - nextRand(rng) * 18;
    const low = Math.max(open, close) + nextRand(rng) * 18;
    const bullish = close <= open;
    ctx.strokeStyle = bullish ? 'rgba(52, 211, 153, 0.32)' : 'rgba(251, 113, 133, 0.32)';
    ctx.fillStyle = bullish ? 'rgba(52, 211, 153, 0.26)' : 'rgba(251, 113, 133, 0.26)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(p.x, high);
    ctx.lineTo(p.x, low);
    ctx.stroke();
    const top = Math.min(open, close);
    const bodyH = Math.max(4, Math.abs(close - open));
    ctx.fillRect(p.x - 6, top, 12, bodyH);
  }

  // 4. Top status pills (Category + Impact)
  const categoryLabel = (article.category || article.source || 'WALL STREET').trim().toUpperCase();
  ctx.font = '700 15px Arial, sans-serif';
  const impactW = ctx.measureText(palette.impactLabel).width + 34;
  roundRectPath(ctx, 56, 46, impactW, 36, 18);
  ctx.fillStyle = palette.pillBg;
  ctx.fill();
  ctx.strokeStyle = palette.pillBorder;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = palette.pillText;
  ctx.fillText(palette.impactLabel, 73, 69);

  const catW = ctx.measureText(categoryLabel).width + 32;
  roundRectPath(ctx, 56 + impactW + 12, 46, catW, 36, 18);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.stroke();
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(categoryLabel, 56 + impactW + 28, 69);

  // 5. Center Ticker Showcase + Company Logo
  const tickers = parseAffectedTickers(article.affected_tickers);
  const primaryTicker = tickers[0] || '';
  const logoImg = primaryTicker
    ? await fetchTickerLogoImage(article.id, primaryTicker, apiBase)
    : null;

  if (primaryTicker) {
    // White rounded logo card
    const cardX = 56;
    const cardY = 145;
    const cardSize = 156;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    roundRectPath(ctx, cardX, cardY, cardSize, cardSize, 32);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    if (logoImg) {
      const pad = 24;
      const maxBox = cardSize - pad * 2;
      const ratio = Math.min(maxBox / logoImg.naturalWidth, maxBox / logoImg.naturalHeight);
      const dw = logoImg.naturalWidth * ratio;
      const dh = logoImg.naturalHeight * ratio;
      ctx.drawImage(
        logoImg,
        cardX + (cardSize - dw) / 2,
        cardY + (cardSize - dh) / 2,
        dw,
        dh,
      );
    } else {
      // Fallback monogram inside white card
      ctx.fillStyle = '#1e293b';
      ctx.font = '800 46px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`$${primaryTicker.slice(0, 4)}`, cardX + cardSize / 2, cardY + cardSize / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }

    // Large primary ticker text beside logo card
    const textX = cardX + cardSize + 32;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
    ctx.font = '600 17px Arial, sans-serif';
    ctx.fillText(
      article.source ? `US EQUITIES · ${article.source.toUpperCase()}` : 'US EQUITIES · NYSE / NASDAQ',
      textX,
      cardY + 38,
    );

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 72px Arial, sans-serif';
    ctx.fillText(`$${primaryTicker}`, textX, cardY + 112);

    // Secondary ticker chips
    if (tickers.length > 1) {
      let chipX = textX;
      const chipY = cardY + 132;
      ctx.font = '700 16px Arial, sans-serif';
      for (const sec of tickers.slice(1, 5)) {
        const label = `$${sec}`;
        const w = ctx.measureText(label).width + 26;
        roundRectPath(ctx, chipX, chipY, w, 34, 10);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(label, chipX + 13, chipY + 23);
        chipX += w + 10;
      }
    }
  } else {
    // Macro / General Wall Street showcase when no specific ticker is present
    ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
    ctx.font = '700 18px Arial, sans-serif';
    ctx.fillText(
      article.source ? `WALL STREET BRIEF · ${article.source.toUpperCase()}` : 'WALL STREET BRIEF',
      56,
      195,
    );
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 62px Arial, sans-serif';
    ctx.fillText('US MARKET', 56, 266);
    ctx.fillStyle = palette.accent;
    ctx.font = '700 22px Arial, sans-serif';
    ctx.fillText('S&P 500  ·  NASDAQ  ·  DOW JONES', 56, 308);
  }

  // 6. Optional bottom headline panel (used when posting directly from Quick Publish Modal)
  if (includeHeadline) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, heroHeight, width, height - heroHeight);

    // Accent bar at very bottom
    ctx.fillStyle = palette.accent;
    ctx.fillRect(0, height - 10, width, 10);

    const headline = (article.ai_title || article.title || 'สรุปข่าวตลาดหุ้นสหรัฐฯ').trim();
    ctx.fillStyle = '#182033';
    ctx.font = '700 34px "Kanit", "Prompt", "IBM Plex Sans Thai", Tahoma, sans-serif';
    const lines = wrapThaiText(ctx, headline, width - 110, 3);
    const lineHeight = 46;
    const blockH = lines.length * lineHeight;
    let startY = heroHeight + (height - heroHeight - blockH) / 2 + 24;
    ctx.textAlign = 'center';
    for (const ln of lines) {
      ctx.fillText(ln, width / 2, startY);
      startY += lineHeight;
    }

    // Watermark bottom right
    ctx.textAlign = 'right';
    ctx.fillStyle = '#8b93a7';
    ctx.font = '600 15px "Prompt", Tahoma, sans-serif';
    ctx.fillText('หมาใหญ่ หมีข่าว · US Market', width - 28, height - 24);
    ctx.textAlign = 'left';
  }

  return await canvasToPngResult(
    canvas,
    `market-stock-${String(article.id)}.png`,
    'stock-card',
  );
}

export async function resolveAutoMarketImage(
  article: MarketArticle,
  apiBase: string,
  options?: { includeHeadlinePanel?: boolean; preferStockCard?: boolean },
): Promise<AutoImageResult> {
  if (!options?.preferStockCard) {
    const og = await fetchArticleOgImage(article, apiBase);
    if (og) return og;
  }
  return await generateStockCardImage(article, apiBase, {
    includeHeadlinePanel: options?.includeHeadlinePanel,
  });
}
