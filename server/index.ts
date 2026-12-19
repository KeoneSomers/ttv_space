// Twitch 3D API server.
// - OAuth authorization-code flow (client secret + tokens stay here, browser gets an httpOnly session cookie)
// - Channel validation / live status via Helix (app access token)
// - EventSub WebSocket per browser connection, relayed to the browser via Server-Sent Events
// - Opt-in hall presence per channel (in memory, no persistence)
// No chat is stored: messages are relayed and forgotten.
import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  authorizeUrl, exchangeCode, getUserFromToken, helix, loadConfig, lookupChannel, refreshTokens,
  revoke, streamStatus, topSafeStream, TwitchError, type UserTokens,
} from './twitch.js';
import { CHAT_SUBSCRIPTIONS, EventSubClient, mapChatEvent, SubscribeError } from './eventsub.js';
import { parseChannel } from '../shared/channel.js';
import { HALL_SEATS, type ChannelInfo, type Participant, type RoomEvent } from '../shared/types.js';

const cfg = loadConfig();
// API_PORT in dev (PORT is often set for the web dev server by tooling); PORT is honoured in production.
const PORT = Number(process.env.API_PORT ?? (process.env.NODE_ENV === 'production' ? process.env.PORT : undefined) ?? 8787);
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '8kb' }));

// ---------------------------------------------------------------- sessions (memory only)
interface Session {
  id: string;
  oauthState?: string;
  returnTo?: string;
  user?: { id: string; login: string; displayName: string };
  tokens?: UserTokens;
  created: number;
}
const sessions = new Map<string, Session>();
const COOKIE = 't3d_sid';

function getSession(req: Request, res: Response): Session {
  const raw = req.headers.cookie ?? '';
  const m = raw.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  let s = m ? sessions.get(m[1]) : undefined;
  if (!s) {
    s = { id: crypto.randomBytes(32).toString('hex'), created: Date.now() };
    sessions.set(s.id, s);
    const secure = process.env.NODE_ENV === 'production' && req.secure ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${s.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`);
  }
  return s;
}
setInterval(() => {
  const cutoff = Date.now() - 7 * 864e5;
  for (const [k, s] of sessions) if (s.created < cutoff) sessions.delete(k);
}, 3600_000).unref();

async function withUserToken<T>(s: Session, fn: (token: string) => Promise<T>): Promise<T> {
  if (!cfg || !s.tokens) throw new TwitchError(401, 'Not signed in');
  try {
    return await fn(s.tokens.accessToken);
  } catch (e: any) {
    if (e?.status !== 401) throw e;
    try {
      s.tokens = await refreshTokens(cfg, s.tokens);
    } catch {
      s.tokens = undefined;
      s.user = undefined;
      throw new TwitchError(401, 'Twitch session expired, please sign in again');
    }
    return fn(s.tokens.accessToken);
  }
}

// ---------------------------------------------------------------- channel cache
const channelCache = new Map<string, { info: ChannelInfo | null; at: number }>();
async function getChannel(login: string): Promise<ChannelInfo | null> {
  const c = channelCache.get(login);
  if (c && Date.now() - c.at < 30_000) return c.info;
  const info = await lookupChannel(cfg!, login);
  channelCache.set(login, { info, at: Date.now() });
  return info;
}

// ---------------------------------------------------------------- rooms
interface Client {
  res: Response;
  session: Session;
  eventsub?: EventSubClient;
}
interface Room {
  login: string;
  broadcasterId: string;
  clients: Set<Client>;
  participants: Map<string, Participant & { sessionId: string }>;
  poll?: NodeJS.Timeout;
}
const rooms = new Map<string, Room>();

function send(c: Client, ev: RoomEvent) {
  c.res.write(`data: ${JSON.stringify(ev)}\n\n`);
}
function presence(room: Room): RoomEvent {
  return {
    type: 'presence',
    participants: [...room.participants.values()].map(({ sessionId: _s, ...p }) => p),
  };
}
function broadcast(room: Room, ev: RoomEvent) {
  for (const c of room.clients) send(c, ev);
}
function getRoom(info: ChannelInfo): Room {
  let r = rooms.get(info.login);
  if (!r) {
    r = { login: info.login, broadcasterId: info.id, clients: new Set(), participants: new Map() };
    const room = r;
    room.poll = setInterval(async () => {
      try {
        const st = await streamStatus(cfg!, room.broadcasterId);
        broadcast(room, { type: 'stream', live: st.live, viewerCount: st.viewerCount, gameName: st.gameName, boxArt: st.boxArt, title: st.title });
      } catch { /* transient */ }
    }, 60_000);
    rooms.set(info.login, r);
  }
  return r;
}
function dropClient(room: Room, c: Client) {
  c.eventsub?.stop();
  room.clients.delete(c);
  // A participant leaves when none of their session's connections remain in the room.
  const stillHere = new Set([...room.clients].map((x) => x.session.id));
  let changed = false;
  for (const [uid, p] of room.participants) {
    if (!stillHere.has(p.sessionId)) { room.participants.delete(uid); changed = true; }
  }
  if (changed) broadcast(room, presence(room));
  if (room.clients.size === 0) {
    clearInterval(room.poll);
    rooms.delete(room.login);
  }
}

// ---------------------------------------------------------------- routes
app.get('/api/config', (req, res) => {
  const s = getSession(req, res);
  res.json({
    configured: !!cfg,
    chatSend: !!cfg?.chatSend && !!s.tokens?.scopes.includes('user:write:chat'),
    user: s.user ?? null,
  });
});

app.get('/auth/login', (req, res) => {
  if (!cfg) return res.status(503).send('Twitch credentials are not configured on the server. See README.');
  const s = getSession(req, res);
  s.oauthState = crypto.randomBytes(16).toString('hex');
  const ret = String(req.query.return ?? '/');
  s.returnTo = ret.startsWith('/') && !ret.startsWith('//') ? ret : '/';
  res.redirect(authorizeUrl(cfg, s.oauthState));
});

app.get('/auth/callback', async (req, res) => {
  if (!cfg) return res.status(503).send('Not configured');
  const s = getSession(req, res);
  const back = s.returnTo ?? '/';
  if (req.query.error) return res.redirect(`${back}${back.includes('?') ? '&' : '?'}auth_error=${encodeURIComponent(String(req.query.error))}`);
  if (!s.oauthState || req.query.state !== s.oauthState) return res.status(400).send('OAuth state mismatch. Try signing in again.');
  s.oauthState = undefined;
  try {
    s.tokens = await exchangeCode(cfg, String(req.query.code ?? ''));
    s.user = await getUserFromToken(cfg, s.tokens.accessToken);
    res.redirect(back);
  } catch (e: any) {
    res.status(502).send(`Twitch sign-in failed: ${e.message}`);
  }
});

app.post('/auth/logout', async (req, res) => {
  const s = getSession(req, res);
  if (cfg && s.tokens) await revoke(cfg, s.tokens.accessToken);
  s.tokens = undefined;
  s.user = undefined;
  res.json({ ok: true });
});

app.get('/api/channel/:name', async (req, res) => {
  const login = parseChannel(req.params.name);
  if (!login) return res.status(400).json({ error: 'invalid', message: 'That is not a valid Twitch channel name.' });
  if (!cfg) return res.status(503).json({ error: 'not_configured', message: 'Server has no Twitch credentials; cannot validate channel.' });
  try {
    const info = await getChannel(login);
    if (!info) return res.status(404).json({ error: 'not_found', message: `No Twitch channel named "${login}".` });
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

app.get('/api/events', async (req, res) => {
  const s = getSession(req, res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const c: Client = { res, session: s };
  const hb = setInterval(() => res.write(': hb\n\n'), 15_000);
  let room: Room | null = null;
  req.on('close', () => {
    clearInterval(hb);
    if (room) dropClient(room, c);
    else c.eventsub?.stop();
  });

  const login = parseChannel(String(req.query.channel ?? ''));
  if (!login) return send(c, { type: 'status', state: 'error', detail: 'Invalid channel' });
  if (!cfg) return send(c, { type: 'status', state: 'not_configured', detail: 'Server has no Twitch credentials' });
  let info: ChannelInfo | null;
  try {
    info = await getChannel(login);
  } catch (e: any) {
    return send(c, { type: 'status', state: 'error', detail: e.message });
  }
  if (res.writableEnded || req.destroyed) return;
  if (!info) return send(c, { type: 'status', state: 'error', detail: 'Channel not found' });
  room = getRoom(info);
  room.clients.add(c);
  send(c, presence(room));
  send(c, { type: 'stream', live: info.live, viewerCount: info.viewerCount, gameName: info.gameName, boxArt: info.boxArt, title: info.title });

  if (!s.user || !s.tokens) return send(c, { type: 'status', state: 'auth_required', detail: 'Sign in with Twitch to read chat' });

  const broadcasterId = info.id;
  const user = s.user;
  c.eventsub = new EventSubClient({
    subscribe: async (sessionId) => {
      for (const type of CHAT_SUBSCRIPTIONS) {
        await withUserToken(s, (token) =>
          helix(cfg, token, '/eventsub/subscriptions', {
            method: 'POST',
            body: JSON.stringify({
              type,
              version: '1',
              condition: { broadcaster_user_id: broadcasterId, user_id: user.id },
              transport: { method: 'websocket', session_id: sessionId },
            }),
          }),
        ).catch((e: any) => {
          throw new SubscribeError(e.status ?? 0, `${type}: ${e.message}`);
        });
      }
    },
    onEvent: (type, event) => {
      const ev = mapChatEvent(type, event);
      if (ev) send(c, ev);
    },
    onStatus: (state, detail) => send(c, { type: 'status', state, detail }),
  });
  c.eventsub.start();
});

app.post('/api/hall/join', async (req, res) => {
  const s = getSession(req, res);
  if (!s.user) return res.status(401).json({ error: 'auth_required' });
  const login = parseChannel(String(req.body?.channel ?? ''));
  const room = login ? rooms.get(login) : undefined;
  if (!room || ![...room.clients].some((c) => c.session.id === s.id))
    return res.status(409).json({ error: 'not_connected', message: 'Open the room first.' });
  if (!room.participants.has(s.user.id)) {
    const taken = new Set([...room.participants.values()].map((p) => p.seat));
    let seat = -1;
    for (let i = 0; i < HALL_SEATS; i++) if (!taken.has(i)) { seat = i; break; }
    if (seat < 0) return res.status(409).json({ error: 'full', message: 'The hall is full.' });
    room.participants.set(s.user.id, { ...s.user, userId: s.user.id, seat, sessionId: s.id });
    broadcast(room, presence(room));
  }
  res.json({ ok: true, seat: room.participants.get(s.user.id)!.seat });
});

app.post('/api/hall/leave', (req, res) => {
  const s = getSession(req, res);
  const login = parseChannel(String(req.body?.channel ?? ''));
  const room = login ? rooms.get(login) : undefined;
  if (room && s.user && room.participants.delete(s.user.id)) broadcast(room, presence(room));
  res.json({ ok: true });
});

app.post('/api/chat/send', async (req, res) => {
  const s = getSession(req, res);
  if (!cfg?.chatSend) return res.status(403).json({ error: 'disabled', message: 'Chat sending is disabled.' });
  if (!s.user || !s.tokens?.scopes.includes('user:write:chat'))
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
        body: JSON.stringify({ broadcaster_id: info.id, sender_id: s.user!.id, message: text }),
      }),
    );
    const r = j.data?.[0];
    if (r && !r.is_sent) return res.status(422).json({ error: 'dropped', message: r.drop_reason?.message ?? 'Message was not sent' });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(e.status ?? 502).json({ error: 'twitch_error', message: e.message });
  }
});

// ---------------------------------------------------------------- static (production)
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false }));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`[twitch3d] API on http://localhost:${PORT}  (Twitch credentials: ${cfg ? 'configured' : 'NOT configured - demo / player-only'})`);
});
