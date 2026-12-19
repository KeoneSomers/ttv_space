import { EventSubClient, EVENTSUB_URL, mapChatEvent, SubscribeError } from '../../shared/eventsub';
import type { ChatState, Participant, RoomEvent } from '../../shared/types';

export interface RoomSource {
  start(onEvent: (e: RoomEvent) => void): void;
  stop(): void;
  /** Force a disconnect + reconnect (used by tests / the demo panel). */
  simulateDrop?(): void;
}

export interface TwitchSourceOptions {
  /** The server has Twitch credentials (chat, viewer counts and presence work). */
  configured: boolean;
  /** Someone is signed in with Twitch (needed to read chat and to join). */
  signedIn: boolean;
  /** EventSub WebSocket URL override (tests); Twitch's own by default. */
  eventsubUrl?: string;
}

const STREAM_POLL_MS = 60_000;
const PRESENCE_POLL_MS = 8_000;
const HEARTBEAT_MS = 20_000;

/**
 * Real mode. The browser holds the EventSub WebSocket to Twitch itself; on each new
 * session the server creates the chat subscriptions with the signed-in user's token
 * (which never reaches the page). Viewer count and hall presence are polled from the
 * server, so it works on serverless hosts. Every timer and socket is torn down on stop,
 * so switching channels never stacks subscriptions.
 */
export class TwitchRoomSource implements RoomSource {
  private eventsub: EventSubClient | null = null;
  private timers: number[] = [];
  private stopped = false;
  private joined = false;
  private lastPresence = '';
  private onEvent: (e: RoomEvent) => void = () => {};

  constructor(private channel: string, private opts: TwitchSourceOptions) {}

  start(onEvent: (e: RoomEvent) => void) {
    this.onEvent = onEvent;
    this.stopped = false;
    if (!this.opts.configured) {
      this.status('not_configured', 'Server has no Twitch credentials');
      return;
    }
    // Viewer count, live state and category.
    this.timers.push(window.setInterval(() => void this.pollStream(), STREAM_POLL_MS));
    // Who has joined the hall.
    void this.pollPresence();
    this.timers.push(window.setInterval(() => void this.pollPresence(), PRESENCE_POLL_MS));
    window.addEventListener('pagehide', this.onPageHide);

    if (!this.opts.signedIn) {
      this.status('auth_required', 'Sign in with Twitch to read chat');
      return;
    }
    this.eventsub = new EventSubClient({
      url: this.opts.eventsubUrl || EVENTSUB_URL,
      subscribe: async (sessionId) => {
        const r = await fetch('/api/eventsub/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: this.channel, sessionId }),
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new SubscribeError(r.status, j.message ?? `subscribe failed (${r.status})`);
        }
      },
      onEvent: (type, event) => {
        const ev = mapChatEvent(type, event);
        if (ev && !this.stopped) this.onEvent(ev);
      },
      onStatus: (state, detail) => this.status(state, detail),
    });
    this.eventsub.start();
  }

  private status(state: ChatState, detail?: string) {
    if (!this.stopped) this.onEvent({ type: 'status', state, detail });
  }

  private async pollStream() {
    try {
      const r = await fetch(`/api/channel/${encodeURIComponent(this.channel)}`);
      if (!r.ok || this.stopped) return;
      const j = await r.json();
      this.onEvent({ type: 'stream', live: j.live, viewerCount: j.viewerCount, gameName: j.gameName, boxArt: j.boxArt, title: j.title });
    } catch { /* transient */ }
  }

  private emitPresence(participants: Participant[]) {
    const key = JSON.stringify(participants.map((p) => [p.userId, p.seat]).sort());
    if (key === this.lastPresence || this.stopped) return;
    this.lastPresence = key;
    this.onEvent({ type: 'presence', participants });
  }

  private async pollPresence() {
    try {
      const r = await fetch(`/api/hall?channel=${encodeURIComponent(this.channel)}`);
      if (r.ok) this.emitPresence((await r.json()).participants ?? []);
    } catch { /* transient */ }
  }

  private async hall(path: 'join' | 'leave', keepalive = false): Promise<{ ok: boolean; message?: string }> {
    const r = await fetch(`/api/hall/${path}`, {
      method: 'POST',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: this.channel }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.participants) this.emitPresence(j.participants);
    return { ok: r.ok, message: j.message ?? (r.ok ? undefined : `Could not ${path} (${r.status})`) };
  }

  /** Join the hall and keep the spot with heartbeats until leave() or stop(). */
  async join() {
    const res = await this.hall('join');
    if (res.ok && !this.joined && !this.stopped) {
      this.joined = true;
      this.timers.push(window.setInterval(() => { if (this.joined) void this.hall('join').catch(() => undefined); }, HEARTBEAT_MS));
    }
    return res;
  }

  async leave() {
    this.joined = false;
    return this.hall('leave');
  }

  private onPageHide = () => {
    if (this.joined) void this.hall('leave', true).catch(() => undefined);
  };

  simulateDrop() {
    this.eventsub?.simulateDrop();
  }

  stop() {
    if (this.joined) void this.hall('leave', true).catch(() => undefined);
    this.joined = false;
    this.stopped = true;
    this.timers.forEach((t) => clearInterval(t));
    this.timers = [];
    window.removeEventListener('pagehide', this.onPageHide);
    this.eventsub?.stop();
    this.eventsub = null;
  }
}
