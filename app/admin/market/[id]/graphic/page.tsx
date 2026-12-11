import { notFound } from 'next/navigation';
import { marketProvider } from '@/lib/market/provider';
import type { MarketArticle } from '@/lib/market/types';
import MarketGraphicEditor from './market-graphic-editor';

export const dynamic = 'force-dynamic';

export default async function MarketGraphicPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string }>;
}) {
  const [{ id }, { back: requestedBack }] = await Promise.all([params, searchParams]);
  let article: MarketArticle | null;
  try {
    article = await marketProvider().get(id);
  } catch (e) {
    console.error(
      'market graphic lookup failed',
      e instanceof Error ? e.message : 'unknown error',
    );
    return (
      <main className="graphic-error">
        ไม่สามารถโหลดข่าวหุ้นได้ กรุณาตรวจสอบการเชื่อมต่อฐานข้อมูลแล้วลองอีกครั้ง
      </main>
    );
  }
  if (!article) notFound();
  const back =
    requestedBack?.startsWith('/admin/market') && !requestedBack.startsWith('//')
      ? requestedBack
      : '/admin/market';
  return <MarketGraphicEditor article={article} back={back} />;
}
