import type { MarketArticle } from '@/lib/market/types';

export type MarketSentiment = 'bullish' | 'bearish' | 'neutral';

const BULLISH_TH = [
  'พุ่ง',
  'ทะยาน',
  'ปรับตัวขึ้น',
  'ปรับขึ้น',
  'ปรับตัวสูงขึ้น',
  'ดีดตัว',
  'ฟื้นตัว',
  'ขาขึ้น',
  'นิวไฮ',
  'สูงสุดเป็นประวัติการณ์',
  'เพิ่มคาดการณ์',
  'ปรับเพิ่ม',
  'กำไรพุ่ง',
  'กำไรโต',
  'เติบโตแกร่ง',
  'ดีกว่าคาด',
  'สูงกว่าคาด',
  'ทะลุ',
  'แรงซื้อ',
  'สดใส',
  'หนุนตลาด',
  'หนุนหุ้น',
  'บวกต่อ',
];

const BEARISH_TH = [
  'ร่วง',
  'ดิ่ง',
  'ทรุด',
  'เทขาย',
  'ปรับตัวลง',
  'ปรับลง',
  'ลดลง',
  'ขาลง',
  'ติดลบ',
  'กระแสลบ',
  'ขาดทุน',
  'ลดคาดการณ์',
  'ปรับลด',
  'หั่นคาดการณ์',
  'ต่ำกว่าคาด',
  'แย่กว่าคาด',
  'กดดัน',
  'ฉุด',
  'วิกฤต',
  'ชะลอตัว',
  'ถดถอย',
  'ปลดพนักงาน',
  'เลย์ออฟ',
  'เงินเฟ้อพุ่ง',
];

const BULLISH_EN = [
  /\bsurg(?:e|es|ed|ing)\b/i,
  /\brall(?:y|ies|ied|ying)\b/i,
  /\bjump(?:s|ed|ing)?\b/i,
  /\bsoar(?:s|ed|ing)?\b/i,
  /\bgain(?:s|ed|ing)?\b/i,
  /\bris(?:e|es|ing)\b/i,
  /\brose\b/i,
  /\brais(?:e|es|ed|ing)\b/i,
  /\bbeat(?:s|ing)?\b/i,
  /\bupgrade(?:s|d)?\b/i,
  /\bbullish\b/i,
  /\brecord high\b/i,
  /\boutperform(?:s|ed|ing)?\b/i,
  /\brebound(?:s|ed|ing)?\b/i,
  /\bstronger[- ]than[- ]expected\b/i,
];

const BEARISH_EN = [
  /\bplung(?:e|es|ed|ing)\b/i,
  /\bplummet(?:s|ed|ing)?\b/i,
  /\bdrop(?:s|ped|ping)?\b/i,
  /\bfall(?:s|ing)?\b/i,
  /\bfell\b/i,
  /\bslump(?:s|ed|ing)?\b/i,
  /\btumbl(?:e|es|ed|ing)\b/i,
  /\bsink(?:s|ing)?\b/i,
  /\bsank\b/i,
  /\bsell[- ]?off\b/i,
  /\bcut(?:s|ting)?\b/i,
  /\bmiss(?:es|ed|ing)?\b/i,
  /\bdowngrade(?:s|d)?\b/i,
  /\bbearish\b/i,
  /\blayoff(?:s)?\b/i,
  /\bdecline(?:s|d|ing)?\b/i,
  /\brecession\b/i,
];

function scoreText(text: string): { bull: number; bear: number } {
  let bull = 0;
  let bear = 0;
  for (const kw of BULLISH_TH) {
    if (text.includes(kw)) bull += 1;
  }
  for (const kw of BEARISH_TH) {
    if (text.includes(kw)) bear += 1;
  }
  for (const re of BULLISH_EN) {
    if (re.test(text)) bull += 1;
  }
  for (const re of BEARISH_EN) {
    if (re.test(text)) bear += 1;
  }
  return { bull, bear };
}

export function detectMarketSentiment(article: MarketArticle): MarketSentiment {
  const headlineText = [article.ai_title, article.title].filter(Boolean).join(' ');
  const bodyText = [article.ai_short_summary_2_sentences, article.ai_impact_reason]
    .filter(Boolean)
    .join(' ');

  const headScore = scoreText(headlineText);
  const bodyScore = scoreText(bodyText);

  // Weight headline 2x because headline captures primary price/news direction
  const totalBull = headScore.bull * 2 + bodyScore.bull;
  const totalBear = headScore.bear * 2 + bodyScore.bear;

  if (totalBull > totalBear) return 'bullish';
  if (totalBear > totalBull) return 'bearish';
  return 'neutral';
}
