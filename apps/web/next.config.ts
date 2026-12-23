import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';
const csp = [
  "default-src 'self'",
  // Next.js inlines its bootstrap script; development also needs eval for fast refresh.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  // The LiveKit address is only known at run time.
  "connect-src 'self' ws: wss: http: https:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** Changes when a model, a background or the MediaPipe runtime does. See src/lib/assets.ts. */
function assetsVersion(): string {
  const hash = createHash('sha256');
  for (const folder of ['assets', 'public/backdrops']) {
    const at = path.join(import.meta.dirname, folder);
    for (const f of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (f.isFile()) hash.update(f.name).update(readFileSync(path.join(at, f.name)));
    }
  }
  const mediapipe = createRequire(import.meta.url).resolve('@mediapipe/tasks-vision');
  return hash
    .update(readFileSync(path.join(path.dirname(mediapipe), 'package.json')))
    .digest('hex')
    .slice(0, 12);
}

const config: NextConfig = {
  env: { ASSETS_VERSION: assetsVersion() },
  // Only for the Docker image: on Windows this needs symlink permission that most accounts lack.
  ...(process.env.STANDALONE ? { output: 'standalone' as const } : {}),
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  transpilePackages: ['@interject/engine', '@interject/contracts'],
  poweredByHeader: false,
  experimental: { optimizePackageImports: ['@phosphor-icons/react'] },
  turbopack: { root: path.join(import.meta.dirname, '../..') },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'microphone=(self), camera=(self), display-capture=(self), geolocation=()',
          },
        ],
      },
      // 23 MB of models and runtime, once per version and not once per visit.
      {
        source: '/:folder(vision|backdrops)/:file',
        has: [{ type: 'query', key: 'v' }],
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
};
export default config;
