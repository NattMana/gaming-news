import type { Article } from '@/lib/types';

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

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export async function fetchGamingArticleOgDataUrl(
  article: Article,
  apiBase: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `${apiBase}/api/articles/${encodeURIComponent(String(article.id))}/auto-image`,
      { cache: 'no-store' },
    );
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;

    const blob = await res.blob();
    if (blob.size < 3000) return null;

    const img = await loadImageFromBlob(blob);
    if (img.naturalWidth < 200 || img.naturalHeight < 140) return null;

    const scale = Math.min(1, 1280 / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export function generateGamingFallbackHeroDataUrl(article: Article): string {
  const width = 940;
  const height = 520;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const seed = hashSeed(`${String(article.id)}-${article.ai_title || article.title || ''}`);
  const palettes = [
    { bg0: '#0d0b1e', bg1: '#1d1642', bg2: '#3b1c5a', accent: '#a855f7', accent2: '#38bdf8' },
    { bg0: '#091324', bg1: '#142448', bg2: '#1e3a6e', accent: '#38bdf8', accent2: '#818cf8' },
    { bg0: '#140c1c', bg1: '#2d1436', bg2: '#4c1842', accent: '#f472b6', accent2: '#c084fc' },
  ];
  const p = palettes[seed % palettes.length];

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, p.bg0);
  grad.addColorStop(0.55, p.bg1);
  grad.addColorStop(1, p.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Dual neon spotlight glows
  const g1 = ctx.createRadialGradient(width * 0.75, height * 0.35, 15, width * 0.75, height * 0.35, 340);
  g1.addColorStop(0, 'rgba(168, 85, 247, 0.32)');
  g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, width, height);

  const g2 = ctx.createRadialGradient(width * 0.22, height * 0.72, 10, width * 0.22, height * 0.72, 280);
  g2.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
  g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, width, height);

  // Perspective cyber grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 50; x < width; x += 75) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 55; y < height; y += 65) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Diagonal glowing accent streaks
  ctx.save();
  ctx.strokeStyle = p.accent;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(width * 0.58, -20);
  ctx.lineTo(width + 40, height * 0.78);
  ctx.stroke();

  ctx.strokeStyle = p.accent2;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(width * 0.66, -20);
  ctx.lineTo(width + 40, height * 0.62);
  ctx.stroke();
  ctx.restore();

  // Source / Region top pill
  const tagText = [
    article.creator ? article.creator.trim().toUpperCase() : 'GAMING DESK',
    article.region ? article.region.trim().toUpperCase() : '',
  ]
    .filter(Boolean)
    .join(' · ');

  ctx.font = '700 15px Arial, sans-serif';
  const pillW = Math.min(width - 140, ctx.measureText(tagText).width + 36);
  roundRectPath(ctx, 58, 48, pillW, 36, 18);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#f1f5f9';
  ctx.fillText(tagText, 76, 71);

  // Center Gaming News Emblem
  ctx.fillStyle = 'rgba(226, 232, 240, 0.75)';
  ctx.font = '700 18px Arial, sans-serif';
  ctx.fillText('BREAKING GAMING UPDATE', 58, 210);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 66px Arial, sans-serif';
  ctx.fillText('GAMING NEWS', 58, 282);

  ctx.fillStyle = p.accent2;
  ctx.font = '700 21px Arial, sans-serif';
  ctx.fillText('PC  ·  CONSOLE  ·  ESPORTS', 58, 324);

  return canvas.toDataURL('image/png');
}

export async function resolveAutoGamingHero(
  article: Article,
  apiBase: string,
): Promise<{ dataUrl: string; source: 'og' | 'gaming-card' }> {
  const og = await fetchGamingArticleOgDataUrl(article, apiBase);
  if (og) return { dataUrl: og, source: 'og' };
  return { dataUrl: generateGamingFallbackHeroDataUrl(article), source: 'gaming-card' };
}
