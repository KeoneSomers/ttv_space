// ttv_space API. Stateless, so it runs the same as a long-running Node server (npm start),
// in local dev, and as a Vercel function (api/index.ts):
// - OAuth authorization-code flow. The client secret and user tokens stay server-side:
//   tokens live only inside an encrypted httpOnly cookie the page cannot read.
// - Channel validation, live status and viewer count via Helix (app access token).
// - Chat: each browser holds its own EventSub WebSocket to Twitch (no token needed to
//   connect) and asks this server to create the chat subscriptions for its session id,
//   which the server does with the signed-in user's token.
// - Opt-in hall presence with heartbeats (see presence.ts).
// No chat is stored: the server never sees chat messages at all.
import express, { type Request } from 'express';
import crypto from 'node:crypto';
import {
  authorizeUrl, exchangeCode, getUserFromToken, helix, loadConfig, lookupChannel, refreshTokens,
  revoke, topSafeStream, TwitchError,
} from './twitch.js';
import { CHAT_SUBSCRIPTIONS } from '../shared/eventsub.js';
import { getSession, isHttps, type Session } from './session.js';
import { createPresenceStore } from './presence.js';
import { parseChannel } from '../shared/channel.js';
import type { ChannelInfo } from '../shared/types.js';

const cfg = loadConfig();
const presence = createPresenceStore();
export const configured = !!cfg;
export const presenceKind = presence.kind;

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '8kb' }));

function redirectUriFor(req: Request): string {
  if (cfg?.redirectUri) return cfg.redirectUri;
  const proto = isHttps(req) ? 'https' : 'http';
  return `${proto}://${req.headers['x-forwarded-host'] ?? req.headers.host}/auth/callback`;
}

/** Run fn with the user's access token, refreshing it once on a 401. */
async function withUserToken<T>(s: Session, fn: (token: string) => Promise<T>): Promise<T> {
  const t = s.data.tokens;
  if (!cfg || !t) throw new TwitchError(401, 'Not signed in');
  try {
    return await fn(t.accessToken);
  } catch (e: any) {
    if (e?.status !== 401) throw e;
    try {
      s.data.tokens = await refreshTokens(cfg, t);
      s.save();
    } catch {
      s.clear();
      throw new TwitchError(401, 'Twitch session expired, please sign in again');
    }
    return fn(s.data.tokens!.accessToken);
  }
}

// ---------------------------------------------------------------- channel cache (per instance)
const channelCache = new Map<string, { info: ChannelInfo | null; at: number }>();
async function getChannel(login: string): Promise<ChannelInfo | null> {
  const c = channelCache.get(login);
  if (c && Date.now() - c.at < 30_000) return c.info;
  const info = await lookupChannel(cfg!, login);
  channelCache.set(login, { info, at: Date.now() });
  if (channelCache.size > 500) channelCache.delete(channelCache.keys().next().value!);
  return info;
}

// ---------------------------------------------------------------- routes
app.get('/api/config', (req, res) => {
  const s = getSession(req, res);
  res.json({
    configured: !!cfg,
    chatSend: !!cfg?.chatSend && !!s.data.tokens?.scopes.includes('user:write:chat'),
    user: s.data.user ?? null,
    // Lets the e2e tests point browsers at a mock Twitch; normally Twitch's own URL.
    eventsubUrl: process.env.TWITCH_EVENTSUB_URL || undefined,
  });
});

app.get('/auth/login', (req, res) => {
  if (!cfg) return res.status(503).send('Twitch credentials are not configured on the server. See README.');
  const s = getSession(req, res);
  s.data.oauthState = crypto.randomBytes(16).toString('hex');
  const ret = String(req.query.return ?? '/');
  s.data.returnTo = ret.startsWith('/') && !ret.startsWith('//') ? ret : '/';
  s.data.redirectUri = redirectUriFor(req);
  s.save();
  res.redirect(authorizeUrl(cfg, s.data.oauthState, s.data.redirectUri));
});

app.get('/auth/callback', async (req, res) => {
  if (!cfg) return res.status(503).send('Not configured');
  const s = getSession(req, res);
  const back = s.data.returnTo ?? '/';
  if (req.query.error) return res.redirect(`${back}${back.includes('?') ? '&' : '?'}auth_error=${encodeURIComponent(String(req.query.error))}`);
  if (!s.data.oauthState || req.query.state !== s.data.oauthState) return res.status(400).send('OAuth state mismatch. Try signing in again.');
  const redirectUri = s.data.redirectUri ?? redirectUriFor(req);
  s.data.oauthState = s.data.returnTo = s.data.redirectUri = undefined;
  try {
    s.data.tokens = await exchangeCode(cfg, String(req.query.code ?? ''), redirectUri);
    s.data.user = await getUserFromToken(cfg, s.data.tokens.accessToken);
    s.save();
    res.redirect(back);
  } catch (e: any) {
    res.status(502).send(`Twitch sign-in failed: ${e.message}`);
  }
});

app.post('/auth/logout', async (req, res) => {
  const s = getSession(req, res);
  if (cfg && s.data.tokens) await revoke(cfg, s.data.tokens.accessToken);
  s.clear();
  res.json({ ok: true });
});

/** Channel info, live state and viewer count. Browsers poll this for the live count. */
app.get('/api/channel/:name', async (req, res) => {
  const login = parseChannel(req.params.name);
  if (!login) return res.status(400).json({ error: 'invalid', message: 'That is not a valid Twitch channel name.' });
  if (!cfg) return res.status(503).json({ error: 'not_configured', message: 'Server has no Twitch credentials; cannot validate channel.' });
  try {
    const info = await getChannel(login);
    if (!info) return res.status(404).json({ error: 'not_found', message: `No Twitch channel named "${login}".` });
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30');
    res.json(info);
  } catch (e: any) {
    res.status(502).json({ error: 'twitch_error', message: e.message });
  }
});

// The channel to open when the site is visited without one: the top live stream that
// isn't marked mature (cached for two minutes).
let topCache: { at: number; value: Awaited<ReturnType<typeof topSafeStream>> } | null = null;
app.get('/api/top', async (_req, res) => {
  if (!cfg) return res.status(503).json({ error: 'not_configured', message: 'Server has no Twitch credentials.' });
  try {
    if (!topCache || Date.now() - topCache.at > 120_000) topCache = { at: Date.now(), value: await topSafeStream(cfg) };
    if (!topCache.value) return res.status(404).json({ error: 'none', message: 'No suitable live stream right now.' });
    res.json(topCache.value);
  } catch (e: any) {
    res.status(502).json({ error: 'twitch_error', message: e.message });
  }
});

/**
 * Create the chat subscriptions for the browser's EventSub WebSocket session, using the
 * signed-in user's token (Twitch requires a user token for WebSocket subscriptions).
 */
app.post('/api/eventsub/subscribe', async (req, res) => {
  const s = getSession(req, res);
  if (!cfg) return res.status(503).json({ error: 'not_configured' });
  if (!s.data.user || !s.data.tokens) return res.status(401).json({ error: 'auth_required', message: 'Sign in with Twitch to read chat' });
  const login = parseChannel(String(req.body?.channel ?? ''));
  const sessionId = String(req.body?.sessionId ?? '');
  if (!login || !/^[\w-]{1,200}$/.test(sessionId)) return res.status(400).json({ error: 'invalid' });
  try {
    const info = await getChannel(login);
    if (!info) return res.status(404).json({ error: 'not_found', message: 'Channel not found' });
    const user = s.data.user;
    for (const type of CHAT_SUBSCRIPTIONS) {
      await withUserToken(s, (token) =>
        helix(cfg, token, '/eventsub/subscriptions', {
          method: 'POST',
          body: JSON.stringify({
            type,
            version: '1',
            condition: { broadcaster_user_id: info.id, user_id: user.id },
            transport: { method: 'websocket', session_id: sessionId },
          }),
        }),
      );
    }
    res.json({ ok: true });
  } catch (e: any) {
    const status = e?.status === 401 || e?.status === 403 ? e.status : 502;
    res.status(status).json({ error: status === 502 ? 'twitch_error' : 'auth_required', message: e.message });
  }
});

app.get('/api/hall', async (req, res) => {
  const login = parseChannel(String(req.query.channel ?? ''));
  if (!login) return res.status(400).json({ error: 'invalid' });
  try {
    res.json({ participants: await presence.list(login) });
  } catch (e: any) {
    res.status(502).json({ error: 'presence_error', message: e.message });
  }
});

/** Join the hall, or refresh (heartbeat) an existing spot. */
app.post('/api/hall/join', async (req, res) => {
  const s = getSession(req, res);
  if (!s.data.user) return res.status(401).json({ error: 'auth_required' });
  const login = parseChannel(String(req.body?.channel ?? ''));
  if (!login) return res.status(400).json({ error: 'invalid' });
  try {
    const seat = await presence.join(login, s.data.user);
    if (seat < 0) return res.status(409).json({ error: 'full', message: 'The hall is full.' });
    res.json({ ok: true, seat, participants: await presence.list(login) });
  } catch (e: any) {
    res.status(502).json({ error: 'presence_error', message: e.message });
  }
});

app.post('/api/hall/leave', async (req, res) => {
  const s = getSession(req, res);
  const login = parseChannel(String(req.body?.channel ?? ''));
  try {
    if (login && s.data.user) await presence.leave(login, s.data.user.id);
    res.json({ ok: true, participants: login ? await presence.list(login) : [] });
  } catch (e: any) {
    res.status(502).json({ error: 'presence_error', message: e.message });
  }
});

app.post('/api/chat/send', async (req, res) => {
  const s = getSession(req, res);
  if (!cfg?.chatSend) return res.status(403).json({ error: 'disabled', message: 'Chat sending is disabled.' });
  const user = s.data.user;
  if (!user || !s.data.tokens?.scopes.includes('user:write:chat'))
    return res.status(401).json({ error: 'auth_required', message: 'Sign in with chat permission.' });
  const login = parseChannel(String(req.body?.channel ?? ''));
  const text = String(req.body?.text ?? '').trim().slice(0, 500);
  if (!login || !text) return res.status(400).json({ error: 'invalid' });
  try {
    const info = await getChannel(login);
    if (!info) return res.status(404).json({ error: 'not_found' });
    const j = await withUserToken(s, (token) =>
      helix(cfg, token, '/chat/messages', {
        method: 'POST',
        body: JSON.stringify({ broadcaster_id: info.id, sender_id: user.id, message: text }),
      }),
    );
    const r = j.data?.[0];
    if (r && !r.is_sent) return res.status(422).json({ error: 'dropped', message: r.drop_reason?.message ?? 'Message was not sent' });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(e.status ?? 502).json({ error: 'twitch_error', message: e.message });
  }
});
