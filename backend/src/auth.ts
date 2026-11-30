import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { t } from './i18n';
import { HttpError } from './http';

const digest = (value: string) => createHash('sha256').update(value).digest();

export function adminAuth(adminToken: string) {
  if (!adminToken.trim()) throw new Error('ADMIN_TOKEN must not be empty.');
  const expected = digest(adminToken);
  const sessions = new Map<string, number>();
  let nextSweep = 0;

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
  };

  const isAdmin = (req: Request): boolean => {
    sweepExpiredSessions(Date.now());
    const authorization = req.headers.authorization;
    const match = authorization?.match(/^Bearer\s+(.+)$/i);
    if (match && timingSafeEqual(digest(match[1]), expected)) return true;
    const session = getCookie(req, 'pf_admin_session');
    if (!session) return false;
    const expires = sessions.get(session);
    if (!expires || expires < Date.now()) {
      if (expires) sessions.delete(session);
      return false;
    }
    return true;
  };

  const requireAdmin: RequestHandler = (req, _res, next) => {
    _res.setHeader('Cache-Control', 'private, no-store');
    next(isAdmin(req) ? undefined : new HttpError(401, t('adminRequired')));
  };

  const login = (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (!timingSafeEqual(digest(token), expected)) throw new HttpError(401, t('adminRequired'));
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
