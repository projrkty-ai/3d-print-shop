import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { t } from './i18n';
import { HttpError } from './http';

const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;

const digest = (value: string) => createHash('sha256').update(value).digest();

export function adminAuth(adminToken: string) {
  if (!adminToken.trim()) throw new Error('ADMIN_TOKEN must not be empty.');
  const expected = digest(adminToken);
  const sessions = new Map<string, number>();
  let nextSweep = 0;
  /** Wrong keys per client, whether typed at login or sent as Bearer: every route is a way to test a key. */
  const failures = new Map<string, { count: number; resetAt: number }>();

  const getCookie = (req: Request, name: string): string | undefined => {
    const cookie = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    if (!cookie) return undefined;
    try {
      return decodeURIComponent(cookie.slice(name.length + 1));
    } catch {
      return undefined;
    }
  };

  const sweepExpiredSessions = (now: number) => {
    if (now < nextSweep) return;
    nextSweep = now + 60_000;
    for (const [session, expires] of sessions) {
      if (expires <= now) sessions.delete(session);
    }
    for (const [client, entry] of failures) {
      if (entry.resetAt <= now) failures.delete(client);
    }
  };

  const hasSession = (req: Request): boolean => {
    const session = getCookie(req, 'pf_admin_session');
    const expires = session && sessions.get(session);
    return !!expires && expires >= Date.now();
  };

  const keyMatches = (req: Request, key: string): boolean => {
    const now = Date.now();
    const client = req.ip ?? '';
    const previous = failures.get(client);
    const active = previous && previous.resetAt > now ? previous : undefined;
    // Even the right key is refused while blocked, or guessing could simply continue. Signed-in
    // administrators already proved the key, so someone else behind their address can't lock them out.
    if (active && active.count >= MAX_FAILURES && !hasSession(req)) {
      req.res?.setHeader('Retry-After', String(Math.ceil((active.resetAt - now) / 1000)));
      throw new HttpError(429, t('tooManyRequests'));
    }
    if (timingSafeEqual(digest(key), expected)) return true;
    if (active) active.count++;
    else {
      if (failures.size >= 100_000) failures.delete(failures.keys().next().value!);
      failures.set(client, { count: 1, resetAt: now + FAILURE_WINDOW_MS });
    }
    return false;
  };

  const isAdmin = (req: Request): boolean => {
    sweepExpiredSessions(Date.now());
    const authorization = req.headers.authorization;
    const match = authorization?.match(/^Bearer\s+(.+)$/i);
    // An explicit key is decisive: a leftover session cookie must never make a wrong key look valid.
    if (match) return keyMatches(req, match[1]);
    return hasSession(req);
  };

  const requireAdmin: RequestHandler = (req, _res, next) => {
    _res.setHeader('Cache-Control', 'private, no-store');
    next(isAdmin(req) ? undefined : new HttpError(401, t('adminRequired')));
  };

  const login = (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (!keyMatches(req, token)) throw new HttpError(401, t('adminRequired'));
    const now = Date.now();
    sweepExpiredSessions(now);
    if (sessions.size >= 100_000) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    const session = randomBytes(32).toString('base64url');
    sessions.set(session, Date.now() + 8 * 60 * 60 * 1000);
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `pf_admin_session=${session}; HttpOnly; SameSite=Strict; Path=/api${secure}; Max-Age=28800`);
    res.status(204).end();
  };

  const logout = (req: Request, res: Response) => {
    const session = getCookie(req, 'pf_admin_session');
    if (session) sessions.delete(session);
    res.setHeader('Set-Cookie', 'pf_admin_session=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0');
    res.status(204).end();
  };

  return { isAdmin, requireAdmin, login, logout };
}

export type AdminAuth = ReturnType<typeof adminAuth>;
