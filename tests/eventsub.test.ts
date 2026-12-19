import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { EventSubClient, mapChatEvent, mapFragments, SubscribeError } from '../server/eventsub';

let n = 0;
const welcome = (id: string, reconnect = false) => ({
  metadata: { message_id: `w-${++n}`, message_type: 'session_welcome' },
  payload: { session: { id, keepalive_timeout_seconds: 10, reconnect_url: reconnect ? 'x' : null } },
});
const note = (mid: string, msgId: string, text = 'hi') => ({
  metadata: { message_id: mid, message_type: 'notification', subscription_type: 'channel.chat.message' },
  payload: {
    subscription: { type: 'channel.chat.message' },
    event: { message_id: msgId, chatter_user_id: '1', chatter_user_login: 'a', chatter_user_name: 'A', color: '#ff0000', message: { text } },
  },
});

const servers: WebSocketServer[] = [];
let client: EventSubClient | null = null;
afterEach(() => {
  client?.stop();
  servers.forEach((s) => s.close());
  servers.length = 0;
});

function server(): Promise<{ wss: WebSocketServer; url: string; conns: WebSocket[] }> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0 });
    servers.push(wss);
    const conns: WebSocket[] = [];
    wss.on('connection', (ws) => conns.push(ws));
    wss.on('listening', () => resolve({ wss, url: `ws://127.0.0.1:${(wss.address() as any).port}`, conns }));
  });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000) {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await wait(10); }
}

describe('EventSubClient', () => {
  it('subscribes on welcome, dedupes, migrates on session_reconnect, and resubscribes after a drop without duplicates', async () => {
    const a = await server();
    const b = await server();
    const subs: string[] = [];
    const events: string[] = [];
    const states: string[] = [];
    client = new EventSubClient({
      url: a.url,
      backoffBaseMs: 20,
      subscribe: async (sid) => { subs.push(sid); },
      onEvent: (_t, e) => events.push(e.message_id),
      onStatus: (s) => states.push(s),
    });
    client.start();
    await until(() => a.conns.length === 1);
    a.conns[0].send(JSON.stringify(welcome('s1')));
    await until(() => states.includes('connected'));
    expect(subs).toEqual(['s1']);

    a.conns[0].send(JSON.stringify(note('n1', 'chat-1')));
    a.conns[0].send(JSON.stringify(note('n1', 'chat-1'))); // duplicate delivery
    await until(() => events.length >= 1);
    await wait(50);
    expect(events).toEqual(['chat-1']);

    // Twitch-initiated migration: new socket, no resubscribe, old socket closed.
    a.conns[0].send(JSON.stringify({ metadata: { message_id: 'r1', message_type: 'session_reconnect' }, payload: { session: { id: 's1', reconnect_url: b.url } } }));
    await until(() => b.conns.length === 1);
    b.conns[0].send(JSON.stringify(welcome('s1', true)));
    await wait(80);
    expect(subs).toEqual(['s1']);
    b.conns[0].send(JSON.stringify(note('n2', 'chat-2')));
    b.conns[0].send(JSON.stringify(note('n1', 'chat-1'))); // replay across sockets: ignored
    await until(() => events.length >= 2);
    await wait(50);
    expect(events).toEqual(['chat-1', 'chat-2']);

    // Unexpected drop: backoff reconnect to the base URL and resubscribe.
    b.conns[0].terminate();
    await until(() => states.includes('reconnecting'));
    await until(() => a.conns.length === 2);
    a.conns[1].send(JSON.stringify(welcome('s2')));
    await until(() => subs.length === 2);
    expect(subs).toEqual(['s1', 's2']);
    a.conns[1].send(JSON.stringify(note('n3', 'chat-3')));
    await until(() => events.length === 3);
    expect(events).toEqual(['chat-1', 'chat-2', 'chat-3']);
  });

  it('reports auth_required and stops when subscribing is unauthorized', async () => {
    const a = await server();
    const states: string[] = [];
    client = new EventSubClient({
      url: a.url,
      subscribe: async () => { throw new SubscribeError(403, 'missing scope'); },
      onEvent: () => {},
      onStatus: (s) => states.push(s),
    });
    client.start();
    await until(() => a.conns.length === 1);
    a.conns[0].send(JSON.stringify(welcome('s1')));
    await until(() => states.includes('auth_required'));
    await wait(100);
    expect(a.conns.length).toBe(1);
  });

  it('reconnects when keepalives stop', async () => {
    const a = await server();
    const states: string[] = [];
    client = new EventSubClient({ url: a.url, backoffBaseMs: 10, subscribe: async () => {}, onEvent: () => {}, onStatus: (s) => states.push(s) });
    client.start();
    await until(() => a.conns.length === 1);
    // keepalive_timeout 0 -> client waits 5s; shorten by sending a tiny value via welcome.
    a.conns[0].send(JSON.stringify({ metadata: { message_id: 'w-k', message_type: 'session_welcome' }, payload: { session: { id: 'k', keepalive_timeout_seconds: -4.9 } } }));
    await until(() => states.includes('reconnecting'), 2000);
    await until(() => a.conns.length === 2, 2000);
  });
});

describe('mapChatEvent', () => {
  it('maps chat, delete, clear-user and clear; strips bad colours', () => {
    const chat = mapChatEvent('channel.chat.message', { message_id: 'm', chatter_user_id: '9', chatter_user_login: 'x', chatter_user_name: 'X', color: 'javascript:1', message: { text: '<b>hi</b>' } });
    expect(chat).toMatchObject({ type: 'chat', message: { id: 'm', userId: '9', color: '', text: '<b>hi</b>' } });
    expect(mapChatEvent('channel.chat.message_delete', { message_id: 'm' })).toEqual({ type: 'delete', messageId: 'm' });
    expect(mapChatEvent('channel.chat.clear_user_messages', { target_user_id: '9' })).toEqual({ type: 'clear_user', userId: '9' });
    expect(mapChatEvent('channel.chat.clear', {})).toEqual({ type: 'clear' });
    expect(mapChatEvent('channel.follow', {})).toBeNull();
  });
});

describe('emote fragments', () => {
  it('keeps emotes as parts, with text runs between them', () => {
    const ev = mapChatEvent('channel.chat.message', {
      message_id: 'm1', chatter_user_id: '1', chatter_user_login: 'a', chatter_user_name: 'A',
      message: {
        text: 'gg Kappa wow',
        fragments: [
          { type: 'text', text: 'gg ' },
          { type: 'emote', text: 'Kappa', emote: { id: '25' } },
          { type: 'text', text: ' wow' },
        ],
      },
    }) as any;
    expect(ev.message.parts).toEqual([{ t: 'gg ' }, { emote: '25', code: 'Kappa' }, { t: ' wow' }]);
  });

  it('omits parts for plain messages and treats a bad emote id as text', () => {
    expect(mapFragments([{ type: 'text', text: 'hi' }])).toBeUndefined();
    expect(mapFragments([{ type: 'emote', text: 'x', emote: { id: '../evil' } }])).toBeUndefined();
    expect(mapFragments('nope')).toBeUndefined();
  });
});
