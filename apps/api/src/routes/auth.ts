import {
  ChangeEmailBody,
  ChangePasswordBody,
  DeleteAccountBody,
  LoginBody,
  PHOTO_MAX_BYTES,
  PHOTO_TYPES,
  type SessionView,
  SignupBody,
  UpdateAccountBody,
  type UserView,
} from '@interject/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.ts';
import { HttpError, notFound, parse } from '../errors.ts';

/** The first bytes decide what a file is, not what the browser calls it. */
function imageType(b: Buffer): (typeof PHOTO_TYPES)[number] | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const secure = ctx.env.WEB_ORIGIN.startsWith('https://');
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  const startSession = async (req: FastifyRequest, reply: FastifyReply, user: UserView) => {
    const { token, maxAge } = await ctx.auth.createSession(user.id, req.headers['user-agent']);
    reply.setCookie(ctx.cookieName, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge });
    return { user };
  };

  app.post('/signup', strict, async (req, reply) => {
    const body = parse(SignupBody, req.body);
    if (ctx.env.SIGNUP_CODE && body.code !== ctx.env.SIGNUP_CODE) {
      throw new HttpError(400, 'invalid_input', 'Some details need fixing.', {
        code: 'That invite code is not right.',
      });
    }
    const user = await ctx.auth.signup(body);
    if (!user) throw new HttpError(409, 'email_taken', 'There is already an account with that email. Try signing in.');
    reply.status(201);
    return startSession(req, reply, user);
  });

  app.post('/login', strict, async (req, reply) => {
    const body = parse(LoginBody, req.body);
    const user = await ctx.auth.login(body.email, body.password);
    if (!user) throw new HttpError(401, 'bad_credentials', 'That email and password do not match.');
    return startSession(req, reply, user);
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies[ctx.cookieName];
    if (token) await ctx.auth.destroySession(token);
    reply.clearCookie(ctx.cookieName, { path: '/', secure });
    return { ok: true };
  });

  app.get('/me', async (req) => ({ user: await ctx.currentUser(req) }));

  app.patch('/me', async (req) => {
    const user = await ctx.requireUser(req);
    return { user: await ctx.auth.update(user.id, parse(UpdateAccountBody, req.body)) };
  });

  // ---- everything below is about the signed-in account

  const tokenOf = (req: FastifyRequest) => req.cookies[ctx.cookieName] ?? '';
  const withPassword = async (req: FastifyRequest, password: string, field: string) => {
    const user = await ctx.requireUser(req);
    if (!(await ctx.auth.checkPassword(user.id, password))) {
      throw new HttpError(400, 'invalid_input', 'Some details need fixing.', { [field]: 'That is not your password' });
    }
    return user;
  };

  app.post('/me/password', strict, async (req) => {
    const body = parse(ChangePasswordBody, req.body);
    const user = await withPassword(req, body.current, 'current');
    await ctx.auth.changePassword(user.id, body.next, tokenOf(req));
    return { ok: true };
  });

  app.post('/me/email', strict, async (req) => {
    const body = parse(ChangeEmailBody, req.body);
    const user = await withPassword(req, body.password, 'password');
    if (!(await ctx.auth.changeEmail(user.id, body.email))) {
      throw new HttpError(409, 'email_taken', 'Some details need fixing.', {
        email: 'Another account uses that address',
      });
    }
    return { ok: true };
  });

  app.post('/me/delete', strict, async (req, reply) => {
    const user = await withPassword(req, parse(DeleteAccountBody, req.body).password, 'password');
    // Nobody could end these calls afterwards.
    for (const id of await ctx.openMeetings(user.id)) {
      await ctx.queue.requestStop('attend', id);
      await ctx.media.closeRoom(id).catch((err) => req.log.warn({ err }, 'could not close the room'));
    }
    await ctx.auth.deleteAccount(user.id);
    reply.clearCookie(ctx.cookieName, { path: '/', secure });
    return { ok: true };
  });

  app.get('/me/sessions', async (req): Promise<{ sessions: SessionView[] }> => {
    const user = await ctx.requireUser(req);
    return { sessions: await ctx.auth.sessions(user.id, tokenOf(req)) };
  });

  app.post('/me/sign-out-others', async (req) => {
    const user = await ctx.requireUser(req);
    await ctx.auth.destroyOtherSessions(user.id, tokenOf(req));
    return { ok: true };
  });

  app.addContentTypeParser([...PHOTO_TYPES], { parseAs: 'buffer', bodyLimit: PHOTO_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );
  app.put('/me/photo', { bodyLimit: PHOTO_MAX_BYTES }, async (req) => {
    const user = await ctx.requireUser(req);
    const bytes = req.body;
    const type = Buffer.isBuffer(bytes) ? imageType(bytes) : null;
    if (!type) throw new HttpError(400, 'bad_photo', 'That file is not a picture this app can use.');
    return { user: await ctx.auth.setPhoto(user.id, { type, bytes: bytes as Buffer }) };
  });
  app.delete('/me/photo', async (req) => {
    const user = await ctx.requireUser(req);
    return { user: await ctx.auth.setPhoto(user.id, null) };
  });

  app.get('/options', async () => ({ signupCode: Boolean(ctx.env.SIGNUP_CODE) }));
}

/** Pictures are shown to everybody in a call, guests too, so the address is all it takes. It is not guessable. */
export async function photoRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const photo = /^[0-9a-f-]{36}$/i.test(id) ? await ctx.auth.photo(id) : null;
    if (!photo) throw notFound('That picture');
    return reply.type(photo.type).header('cache-control', 'public, max-age=31536000, immutable').send(photo.bytes);
  });
}
