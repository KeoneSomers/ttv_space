import { backoffDelay } from '../../shared/backoff';
import type { ChatState, RoomEvent } from '../../shared/types';

export interface RoomSource {
  start(onEvent: (e: RoomEvent) => void): void;
  stop(): void;
  /** Force a disconnect + reconnect (used by tests / the demo panel). */
  simulateDrop?(): void;
}

/**
 * Real mode: Server-Sent Events from our server, which holds the EventSub
 * connection. Reconnects with exponential backoff; each connection is fully torn
 * down before a new one is created so subscriptions never stack up.
 */
export class ServerRoomSource implements RoomSource {
  private es: EventSource | null = null;
  private timer: number | null = null;
  private attempt = 0;
  private stopped = false;
  private onEvent: (e: RoomEvent) => void = () => {};
  private terminal = false;

  constructor(private channel: string) {}

  start(onEvent: (e: RoomEvent) => void) {
    this.onEvent = onEvent;
    this.stopped = false;
    this.connect();
  }

  private status(state: ChatState, detail?: string) {
    this.onEvent({ type: 'status', state, detail });
  }

  private connect() {
    if (this.stopped) return;
    this.terminal = false;
    const es = new EventSource(`/api/events?channel=${encodeURIComponent(this.channel)}`);
    this.es = es;
    es.onopen = () => {
      this.attempt = 0;
    };
    es.onmessage = (m) => {
      let ev: RoomEvent;
      try { ev = JSON.parse(m.data); } catch { return; }
      if (ev.type === 'status' && ['auth_required', 'not_configured', 'error'].includes(ev.state)) this.terminal = true;
      if (ev.type === 'status' && ev.state === 'disconnected') this.terminal = false;
      this.onEvent(ev);
    };
    es.onerror = () => {
      if (this.stopped || es !== this.es) return;
      es.close();
      this.es = null;
      if (this.terminal) return; // server told us why; don't hammer it
      const delay = backoffDelay(this.attempt++);
      this.status('reconnecting', `Connection to room server lost; retrying in ${Math.round(delay / 1000)}s`);
      this.timer = window.setTimeout(() => this.connect(), delay);
    };
  }

  simulateDrop() {
    if (!this.es) return;
    this.es.close();
    this.es = null;
    this.status('reconnecting', 'Simulated drop; reconnecting');
    this.timer = window.setTimeout(() => this.connect(), 500);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.es?.close();
    this.es = null;
  }
}
