import { timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { UserView } from '@interject/contracts';
import { type DatabaseHandle, JobQueue, schema } from '@interject/db';
import { and, eq, sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';
import { Auth } from './auth.ts';
import type { Env } from './env.ts';
import { HttpError, notFound, unauthorized } from './errors.ts';
import type { MediaServer } from './livekit.ts';
import { authRoutes, photoRoutes } from './routes/auth.ts';
import { meetingRoutes } from './routes/meetings.ts';
import { voiceRoutes } from './routes/voice.ts';

export interface AppContext {
  env: Env;
  handle: DatabaseHandle;
  auth: Auth;
  queue: JobQueue;
  media: MediaServer;
  /** Resolves the signed-in user, or throws a 401. */
  requireUser(req: FastifyRequest): Promise<UserView>;
  currentUser(req: FastifyRequest): Promise<UserView | null>;
  /** Ids of this person's meetings that have not ended. */
  openMeetings(userId: string): Promise<string[]>;
  cookieName: string;
}

export async function buildApp(deps: {
  env: Env;
  handle: DatabaseHandle;
  media: MediaServer;
  logger?: FastifyServerOptions['logger'];
}): Promise<FastifyInstance> {
  const { env, handle, media } = deps;
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: (_address, hop) => hop < env.TRUST_PROXY_HOPS,
    bodyLimit: 64 * 1024,
    requestIdHeader: false,
  });

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"] } } });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/healthz' || req.url === '/readyz',
    errorResponseBuilder: (_req, ctx) =>
      new HttpError(429, 'rate_limited', `Too many requests. Try again in ${ctx.after}.`),
  });

  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'interject_api_' });
  const requests = new Histogram({
    name: 'interject_api_request_seconds',
    help: 'Request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [registry],
  });
  app.addHook('onResponse', async (req, reply) => {
    // The route pattern, never the raw URL: codes and ids would blow up the label set.
    const route = req.routeOptions.url ?? 'unmatched';
    requests.observe({ method: req.method, route, status: reply.statusCode }, reply.elapsedTime / 1000);
  });

  // Cookies are SameSite=Lax; checking Origin as well closes what is left of cross-site requests.
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const origin = req.headers.origin;
    if (origin && origin !== env.WEB_ORIGIN) {
      throw new HttpError(403, 'bad_origin', 'That request came from an unexpected site.');
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (error instanceof HttpError) return reply.status(error.status).send(error.toBody());
    const status = error.statusCode ?? 500;
    if (status < 500) return reply.status(status).send(new HttpError(status, 'bad_request', error.message).toBody());
    req.log.error({ err: error }, 'request failed');
    return reply
      .status(500)
      .send(new HttpError(500, 'internal', 'Something went wrong on our side. Please try again.').toBody());
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send(notFound().toBody()));

  const auth = new Auth(handle.db, env.SESSION_DAYS);
  // The __Host- prefix makes browsers insist on Secure, Path=/ and no Domain.
  const secure = env.WEB_ORIGIN.startsWith('https://');
  const cookieName = secure ? '__Host-interject' : 'interject';
  const currentUser = (req: FastifyRequest) => auth.userFor(req.cookies[cookieName]);
  const ctx: AppContext = {
    env,
    handle,
    auth,
    media,
    cookieName,
    queue: new JobQueue(handle.db),
    currentUser,
    async requireUser(req) {
      const user = await currentUser(req);
      if (!user) throw unauthorized();
      return user;
    },
    async openMeetings(userId) {
      const { meetings } = schema;
      const rows = await handle.db
        .select({ id: meetings.id })
        .from(meetings)
        .where(and(eq(meetings.ownerId, userId), eq(meetings.status, 'open')));
      return rows.map((r) => r.id);
    },
  };

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await handle.db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });
  app.get('/metrics', async (req, reply) => {
    if (!metricsAllowed(env, req.headers.authorization)) throw notFound();
    return reply.type(registry.contentType).send(await registry.metrics());
  });

  await app.register(async (r) => authRoutes(r, ctx), { prefix: '/v1/auth' });
  await app.register(async (r) => photoRoutes(r, ctx), { prefix: '/v1/photos' });
  await app.register(async (r) => meetingRoutes(r, ctx), { prefix: '/v1/meetings' });
  await app.register(async (r) => voiceRoutes(r, ctx), { prefix: '/v1/voice' });
  return app;
}

function metricsAllowed(env: Env, header: string | undefined): boolean {
  if (!env.METRICS_TOKEN) return env.NODE_ENV !== 'production';
  const given = Buffer.from(header ?? '');
  const wanted = Buffer.from(`Bearer ${env.METRICS_TOKEN}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
