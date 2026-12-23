import { connect } from '@interject/db';
import { buildApp } from './app.ts';
import { loadEnv } from './env.ts';
import { LiveKitMedia } from './livekit.ts';

const env = loadEnv();
const handle = connect(env.DATABASE_URL, {
  onError: (e) => app.log.error({ err: e }, 'idle database connection failed'),
});
const app = await buildApp({
  env,
  handle,
  media: new LiveKitMedia(env),
  logger: {
    level: env.LOG_LEVEL,
    redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
  },
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await handle.close();
    process.exit(0);
  });
}

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
