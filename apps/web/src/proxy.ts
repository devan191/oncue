import { type NextRequest, NextResponse } from 'next/server';

/** Sends /api to the API server, so the browser sees one origin and cookies stay first-party. */
export function proxy(req: NextRequest) {
  const target = new URL(
    req.nextUrl.pathname.replace(/^\/api/, '') + req.nextUrl.search,
    process.env.API_URL ?? 'http://localhost:4000',
  );
  return NextResponse.rewrite(target);
}
export const config = { matcher: '/api/:path*' };
