// Stateless sessions: the session lives in an encrypted, httpOnly cookie (AES-256-GCM),
// so any server instance (or a Vercel function) can read it and nothing is kept in
// memory. The browser cannot read or forge it: tokens stay unreadable to page scripts.
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { UserTokens } from './twitch.js';

export interface SessionData {
  user?: { id: string; login: string; displayName: string };
  tokens?: UserTokens;
  oauthState?: string;
  returnTo?: string;
  redirectUri?: string;
  /** Issued at (ms). Sessions older than MAX_AGE are ignored. */
  iat: number;
}

const COOKIE = 't3d_s';
const MAX_AGE_S = 7 * 24 * 3600;

// SESSION_SECRET if set; otherwise derived from the Twitch client secret (stable across
// instances and never sent anywhere); otherwise random per process (no sign-in possible
// then anyway, because sign-in needs the client secret).
const secret = process.env.SESSION_SECRET?.trim() && process.env.SESSION_SECRET !== 'change-me-to-a-long-random-string'
  ? process.env.SESSION_SECRET.trim()
  : process.env.TWITCH_CLIENT_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const key = Buffer.from(crypto.hkdfSync('sha256', secret, 'ttv_space', 'session cookie v1', 32));

function seal(data: SessionData): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

function open(raw: string): SessionData | null {
  try {
    const buf = Buffer.from(raw, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')) as SessionData;
    if (typeof data.iat !== 'number' || Date.now() - data.iat > MAX_AGE_S * 1000) return null;
    return data;
  } catch {
    return null; // tampered, from another secret, or garbage
  }
}

export function isHttps(req: Request): boolean {
  return req.secure || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
}

export interface Session {
  data: SessionData;
  /** Write the (changed) session back to the cookie. */
  save(): void;
  /** Sign out: clear everything. */
  clear(): void;
}

export function getSession(req: Request, res: Response): Session {
  const m = (req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`));
  const data = (m && open(m[1])) || { iat: Date.now() };
  const secure = isHttps(req) ? '; Secure' : '';
  const write = (value: string, maxAge: number) =>
    res.setHeader('Set-Cookie', `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);
  return {
    data,
    save: () => write(seal(data), MAX_AGE_S),
    clear: () => {
      for (const k of Object.keys(data) as (keyof SessionData)[]) delete data[k];
      data.iat = Date.now();
      write('', 0);
    },
  };
}
