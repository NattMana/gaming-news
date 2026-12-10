export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startMarketAutoPosterLoop } = await import('@/lib/market/auto-poster');
    startMarketAutoPosterLoop();
  }
}
