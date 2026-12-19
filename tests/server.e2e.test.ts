// End-to-end: runs the real server against a mock Twitch (OAuth + Helix + EventSub WS).
// Proves sign-in with an encrypted cookie session, channel validation, EventSub
// subscriptions for a browser-held socket, chat + moderation mapping, hall presence,
// and resubscribe after a dropped socket.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import path from 'node:path';
import { EventSubClient, mapChatEvent, SubscribeError } from '../shared/eventsub';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000) {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await wait(20); }
}

let mock: http.Server;
let wss: WebSocketServer;
let server: ChildProcess;
const sockets: WebSocket[] = [];
const subscriptions: any[] = [];
let mockPort = 0;
const apiPort = 18787 + Math.floor(Math.random() * 1000);
const api = `http://127.0.0.1:${apiPort}`;
let n = 0;

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      if (url.pathname === '/oauth2/token') {
        const p = new URLSearchParams(body);
        if (p.get('grant_type') === 'client_credentials') return json(res, 200, { access_token: 'app-token', expires_in: 3600 });
        return json(res, 200, { access_token: 'user-token', refresh_token: 'r', scope: ['user:read:chat'] });
      }
      if (url.pathname === '/helix/users') {
        if (url.searchParams.get('login') === 'nosuch') return json(res, 200, { data: [] });
        if (url.searchParams.get('login')) return json(res, 200, { data: [{ id: '100', login: url.searchParams.get('login'), display_name: 'Streamer' }] });
        return json(res, 200, { data: [{ id: '42', login: 'viewer', display_name: 'Viewer' }] });
      }
      if (url.pathname === '/helix/streams' && url.searchParams.get('type') === 'live') {
        // Top streams, most-watched first: one flagged mature, one with a content label, then a clean one.
        return json(res, 200, { data: [
          { user_id: '1', user_login: 'maturestream', user_name: 'Mature', viewer_count: 9000, is_mature: true },
          { user_id: '2', user_login: 'labelled', user_name: 'Labelled', viewer_count: 8000, is_mature: false },
          { user_id: '3', user_login: 'cleanstream', user_name: 'Clean', viewer_count: 7000, is_mature: false },
        ] });
      }
      if (url.pathname === '/helix/channels') {
        const ids = url.searchParams.getAll('broadcaster_id');
        return json(res, 200, { data: ids.map((id) => ({ broadcaster_id: id, content_classification_labels: id === '2' ? ['MatureGame'] : [] })) });
      }
      if (url.pathname === '/helix/streams') return json(res, 200, { data: [{ viewer_count: 777, title: 't', game_name: 'g' }] });
      if (url.pathname === '/helix/eventsub/subscriptions') {
        subscriptions.push(JSON.parse(body));
        return json(res, 202, { data: [{}] });
      }
      json(res, 404, {});
    });
  });
  wss = new WebSocketServer({ server: mock });
  wss.on('connection', (ws) => {
    sockets.push(ws);
    ws.send(JSON.stringify({ metadata: { message_id: `w${++n}`, message_type: 'session_welcome' }, payload: { session: { id: `sess${n}`, keepalive_timeout_seconds: 30 } } }));
  });
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  mockPort = (mock.address() as any).port;

  const tsx = path.resolve('node_modules/tsx/dist/cli.mjs');
  server = spawn(process.execPath, [tsx, 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(apiPort),
      TWITCH_CLIENT_ID: 'cid',
      TWITCH_CLIENT_SECRET: 'secret',
      TWITCH_REDIRECT_URI: `${api}/auth/callback`,
      TWITCH_HELIX_URL: `http://127.0.0.1:${mockPort}/helix`,
      TWITCH_OAUTH_URL: `http://127.0.0.1:${mockPort}/oauth2`,
      TWITCH_EVENTSUB_URL: `ws://127.0.0.1:${mockPort}/ws`,
    },
    stdio: 'pipe',
  });
  let ready = false;
  server.stdout!.on('data', (d) => { if (String(d).includes('API on')) ready = true; });
  await until(() => ready, 15000);
}, 30000);

afterAll(() => {
  server?.kill();
  wss?.close();
  mock?.close();
});

function notify(ws: WebSocket, mid: string, type: string, event: any) {
  ws.send(JSON.stringify({ metadata: { message_id: mid, message_type: 'notification' }, payload: { subscription: { type }, event } }));
}

describe('server against mock Twitch', () => {
  let cookie = '';

  it('signs in via OAuth code flow without exposing tokens', async () => {
    const r1 = await fetch(`${api}/auth/login?return=/?channel=streamer`, { redirect: 'manual' });
    cookie = r1.headers.get('set-cookie')!.split(';')[0];
    const loc = new URL(r1.headers.get('location')!);
    expect(loc.searchParams.get('scope')).toBe('user:read:chat');
    const state = loc.searchParams.get('state')!;
    const r2 = await fetch(`${api}/auth/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { cookie } });
    expect(r2.status).toBe(302);
    expect(r2.headers.get('location')).toBe('/?channel=streamer');
    // The session lives in the cookie, so signing in issues a new one.
    cookie = r2.headers.get('set-cookie')!.split(';')[0];
    const cfg = await (await fetch(`${api}/api/config`, { headers: { cookie } })).json();
    expect(cfg.user).toEqual({ id: '42', login: 'viewer', displayName: 'Viewer' });
    expect(JSON.stringify(cfg)).not.toContain('user-token');
  });

  it('validates channels', async () => {
    expect((await fetch(`${api}/api/channel/nosuch`)).status).toBe(404);
    const ok = await (await fetch(`${api}/api/channel/streamer`)).json();
    expect(ok).toMatchObject({ id: '100', live: true, viewerCount: 777 });
  });

  it('keeps the session in an encrypted cookie that cannot be forged', async () => {
    expect(cookie).toMatch(/^t3d_s=/);
    expect(decodeURIComponent(cookie)).not.toContain('user-token');
    const forged = cookie.slice(0, -4) + (cookie.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    const cfg = await (await fetch(`${api}/api/config`, { headers: { cookie: forged } })).json();
    expect(cfg.user).toBeNull();
    const r = await fetch(`${api}/api/eventsub/subscribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'streamer', sessionId: 'x' }) });
    expect(r.status).toBe(401);
  });

  it('browser-held EventSub: server subscribes for the session, events map, drop resubscribes', async () => {
    const cfg = await (await fetch(`${api}/api/config`, { headers: { cookie } })).json();
    expect(cfg.eventsubUrl).toBe(`ws://127.0.0.1:${mockPort}/ws`);
    const events: any[] = [];
    const states: string[] = [];
    const client = new EventSubClient({
      url: cfg.eventsubUrl,
      backoffBaseMs: 50,
      subscribe: async (sessionId) => {
        const r = await fetch(`${api}/api/eventsub/subscribe`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'streamer', sessionId }) });
        if (!r.ok) throw new SubscribeError(r.status, 'subscribe failed');
      },
      onEvent: (type, e) => { const ev = mapChatEvent(type, e); if (ev) events.push(ev); },
      onStatus: (st) => states.push(st),
    });
    client.start();
    try {
      await until(() => states.includes('connected'));
      expect(subscriptions.map((x) => x.type).sort()).toEqual(
        ['channel.chat.clear', 'channel.chat.clear_user_messages', 'channel.chat.message', 'channel.chat.message_delete'],
      );
      expect(subscriptions[0].condition).toEqual({ broadcaster_user_id: '100', user_id: '42' });
      expect(subscriptions[0].transport).toEqual({ method: 'websocket', session_id: 'sess1' });

      const ws = sockets[0];
      notify(ws, 'n1', 'channel.chat.message', { message_id: 'c1', chatter_user_id: '42', chatter_user_login: 'viewer', chatter_user_name: 'Viewer', color: '#00ff00', message: { text: 'hello hall' } });
      notify(ws, 'n1', 'channel.chat.message', { message_id: 'c1', chatter_user_id: '42', chatter_user_login: 'viewer', chatter_user_name: 'Viewer', color: '#00ff00', message: { text: 'hello hall' } });
      notify(ws, 'n2', 'channel.chat.message_delete', { message_id: 'c1' });
      notify(ws, 'n3', 'channel.chat.clear_user_messages', { target_user_id: '42' });
      notify(ws, 'n4', 'channel.chat.clear', {});
      await until(() => events.some((e) => e.type === 'clear'));
      expect(events.filter((e) => e.type === 'chat')).toHaveLength(1);
      expect(events.find((e) => e.type === 'chat').message).toMatchObject({ id: 'c1', userId: '42', text: 'hello hall' });
      expect(events.find((e) => e.type === 'delete')).toEqual({ type: 'delete', messageId: 'c1' });

      // Drop the socket: the client backs off, reconnects, and the server subscribes the new session.
      ws.terminate();
      await until(() => states.includes('reconnecting'));
      await until(() => subscriptions.length === 8, 10000);
      expect(subscriptions[4].transport.session_id).toBe('sess2');
      notify(sockets[1], 'n5', 'channel.chat.message', { message_id: 'c2', chatter_user_id: '7', chatter_user_login: 'other', chatter_user_name: 'Other', message: { text: 'after reconnect' } });
      await until(() => events.filter((e) => e.type === 'chat').length === 2);
    } finally {
      client.stop();
    }
  }, 30000);

  it('hall presence: join, heartbeat keeps the seat, list, leave', async () => {
    const post = (p: string) => fetch(`${api}/api/hall/${p}`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'streamer' }) });
    expect((await fetch(`${api}/api/hall/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"channel":"streamer"}' })).status).toBe(401);
    const j1 = await (await post('join')).json();
    expect(j1.seat).toBe(0);
    expect((await (await post('join')).json()).seat).toBe(0); // heartbeat
    const list = await (await fetch(`${api}/api/hall?channel=streamer`)).json();
    expect(list.participants).toEqual([{ userId: '42', login: 'viewer', displayName: 'Viewer', seat: 0 }]);
    await post('leave');
    expect((await (await fetch(`${api}/api/hall?channel=streamer`)).json()).participants).toEqual([]);
  });

  it('picks the top live stream that is not mature or content-labelled', async () => {
    const r = await fetch(`${api}/api/top`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ login: 'cleanstream', viewerCount: 7000 });
  });
});
