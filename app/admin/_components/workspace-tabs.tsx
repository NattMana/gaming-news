'use client';
import Link from 'next/link';

export function WorkspaceTabs({ active }: { active: 'gaming' | 'market' }) {
  return (
    <nav className="workspace-tabs" aria-label="สลับแท็บข่าว">
      <Link
        href="/admin/articles"
        className={`workspace-tab ${active === 'gaming' ? 'active' : ''}`}
        aria-current={active === 'gaming' ? 'page' : undefined}
      >
        <span aria-hidden="true">🎮</span>
        <span>Gaming</span>
      </Link>
      <Link
        href="/admin/market"
        className={`workspace-tab ${active === 'market' ? 'active' : ''}`}
        aria-current={active === 'market' ? 'page' : undefined}
      >
        <span aria-hidden="true">📈</span>
        <span>US Market</span>
      </Link>
    </nav>
  );
}

