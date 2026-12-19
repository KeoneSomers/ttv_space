// EventSub WebSocket client. It runs in the browser: each tab holds its own connection
// to Twitch (opening one needs no token), and the server creates the chat subscriptions
// for it with the signed-in user's token, which never leaves the server. It also runs in
// Node 22+ (global WebSocket) for tests.
// Handles welcome, keepalive timeouts, session_reconnect migration, revocation, and
// backoff reconnects. Notifications are deduped by EventSub message id so reconnects
// never replay duplicates.
import { backoffDelay } from './backoff.js';
import type { ChatState, MessagePart } from './types.js';

export const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';

type Timer = ReturnType<typeof setTimeout>;

/** Detach a socket's handlers and close it. */
function retire(s: WebSocket | null) {
  if (!s) return;
  s.onmessage = s.onclose = s.onerror = s.onopen = null;
  try { s.close(); } catch { /* ignore */ }
}

export class SubscribeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface EventSubOptions {
  url?: string;
  /** Create all subscriptions for a fresh session. Must resolve within ~10s of welcome. */
  subscribe: (sessionId: string) => Promise<void>;
  onEvent: (subscriptionType: string, event: any) => void;
  onStatus: (state: ChatState, detail?: string) => void;
  backoffBaseMs?: number;
  maxAttempts?: number;
}

export class EventSubClient {
  private ws: WebSocket | null = null;
  private pending: WebSocket | null = null; // reconnect target during migration
  private keepaliveTimer: Timer | null = null;
  private retryTimer: Timer | null = null;
  private keepaliveMs = 20_000;
  private attempt = 0;
  private stopped = false;
  private seen: string[] = [];
  private seenSet = new Set<string>();
  sessionId: string | null = null;

  constructor(private opts: EventSubOptions) {}

  start() {
    this.stopped = false;
    this.opts.onStatus('connecting');
    this.open(this.opts.url ?? EVENTSUB_URL, false);
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    retire(this.ws);
    retire(this.pending);
    this.ws = this.pending = null;
  }

  /** Drop the connection as if the network failed (demo/testing). */
  simulateDrop() {
    this.dropAndRetry('simulated drop');
  }

  private clearTimers() {
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.keepaliveTimer = this.retryTimer = null;
  }

  private armKeepalive() {
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = setTimeout(() => {
      // No message inside the keepalive window: assume the connection is dead.
      this.dropAndRetry('keepalive timeout');
    }, this.keepaliveMs);
  }

  private remember(id: string): boolean {
    if (this.seenSet.has(id)) return false;
    this.seenSet.add(id);
    this.seen.push(id);
    if (this.seen.length > 1000) this.seenSet.delete(this.seen.shift()!);
    return true;
  }

  private open(url: string, migration: boolean) {
    const sock = new WebSocket(url);
    if (migration) this.pending = sock;
    else this.ws = sock;

    sock.onmessage = (m: MessageEvent) => {
      if (this.stopped) return;
      let msg: any;
      try { msg = JSON.parse(String(m.data)); } catch { return; }
      const meta = msg.metadata ?? {};
      const type: string = meta.message_type;
      if (meta.message_id && !this.remember(meta.message_id)) return; // duplicate delivery
      if (sock === this.ws || sock === this.pending) this.armKeepalive();

      switch (type) {
        case 'session_welcome': {
          const session = msg.payload.session;
          this.keepaliveMs = ((session.keepalive_timeout_seconds ?? 10) + 5) * 1000;
          this.sessionId = session.id;
          this.armKeepalive();
          if (sock === this.pending) {
            // Migration: subscriptions carry over; retire the old socket.
            const old = this.ws;
            this.ws = sock;
            this.pending = null;
            retire(old);
            this.opts.onStatus('connected');
            return;
          }
          this.opts
            .subscribe(session.id)
            .then(() => {
              if (this.stopped || sock !== this.ws) return;
              this.attempt = 0;
              this.opts.onStatus('connected');
            })
            .catch((err: any) => {
              if (this.stopped) return;
              const status = err?.status ?? 0;
              if (status === 401 || status === 403) {
                this.opts.onStatus('auth_required', err.message);
                this.stop();
              } else {
                this.dropAndRetry(`subscribe failed: ${err?.message ?? err}`);
              }
            });
          break;
        }
        case 'session_keepalive':
          break;
        case 'notification':
          this.opts.onEvent(msg.payload.subscription.type, msg.payload.event);
          break;
        case 'session_reconnect':
          this.open(msg.payload.session.reconnect_url, true);
          break;
        case 'revocation': {
          const status = msg.payload.subscription?.status;
          if (status === 'authorization_revoked' || status === 'user_removed') {
            this.opts.onStatus('auth_required', `Subscription revoked: ${status}`);
            this.stop();
          } else {
            this.opts.onStatus('error', `Subscription revoked: ${status}`);
          }
          break;
        }
      }
    };

    sock.onclose = () => {
      if (this.stopped) return;
      if (sock === this.pending) { this.pending = null; return; }
      if (sock === this.ws) this.dropAndRetry('socket closed');
    };
    sock.onerror = () => {
      /* 'close' follows */
    };
  }

  private dropAndRetry(reason: string) {
    if (this.stopped) return;
    retire(this.ws);
    retire(this.pending);
    this.ws = this.pending = null;
    this.clearTimers();
    const max = this.opts.maxAttempts ?? Infinity;
    if (this.attempt >= max) {
      this.opts.onStatus('disconnected', reason);
      return;
    }
    const delay = backoffDelay(this.attempt++, this.opts.backoffBaseMs ?? 1000);
    this.opts.onStatus('reconnecting', `${reason}; retrying in ${Math.round(delay / 100) / 10}s`);
    this.retryTimer = setTimeout(() => this.open(this.opts.url ?? EVENTSUB_URL, false), delay);
  }
}

/** EventSub message fragments → text runs and emotes (ids checked, sizes capped). */
export function mapFragments(fragments: unknown): MessagePart[] | undefined {
  if (!Array.isArray(fragments)) return undefined;
  const parts: MessagePart[] = [];
  let len = 0;
  for (const f of fragments.slice(0, 200)) {
    const text = String(f?.text ?? '');
    if (len + text.length > 500) break;
    len += text.length;
    const id = f?.type === 'emote' ? String(f?.emote?.id ?? '') : '';
    if (id && /^[\w-]{1,64}$/.test(id)) parts.push({ emote: id, code: text.slice(0, 64) });
    else if (text) parts.push({ t: text });
  }
  return parts.some((p) => 'emote' in p) ? parts : undefined;
}

/** Map raw EventSub chat events to room events. */
export function mapChatEvent(type: string, e: any) {
  switch (type) {
    case 'channel.chat.message':
      return {
        type: 'chat' as const,
        message: {
          id: String(e.message_id),
          userId: String(e.chatter_user_id),
          login: String(e.chatter_user_login),
          displayName: String(e.chatter_user_name),
          color: typeof e.color === 'string' && /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '',
          text: String(e.message?.text ?? '').slice(0, 500),
          parts: mapFragments(e.message?.fragments),
          ts: Date.now(),
        },
      };
    case 'channel.chat.message_delete':
      return { type: 'delete' as const, messageId: String(e.message_id) };
    case 'channel.chat.clear_user_messages':
      return { type: 'clear_user' as const, userId: String(e.target_user_id) };
    case 'channel.chat.clear':
      return { type: 'clear' as const };
    default:
      return null;
  }
}

export const CHAT_SUBSCRIPTIONS = [
  'channel.chat.message',
  'channel.chat.message_delete',
  'channel.chat.clear_user_messages',
  'channel.chat.clear',
];
