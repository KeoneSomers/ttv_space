// "Join the hall" presence: who has joined each channel's hall, and their seat.
// Joined browsers send a heartbeat (re-join) every 20 s and entries expire after 45 s, so
// a closed tab drops out on its own. Everyone polls the list.
//
// Storage: Upstash Redis over its REST API when configured (needed on Vercel, where each
// request may hit a different function instance), else this process's memory (fine for
// local dev or a single Node server). Nothing but the participant list is stored.
import { HALL_SEATS, type Participant } from '../shared/types.js';

export const PRESENCE_TTL_MS = 45_000;

interface Entry extends Participant { exp: number }

export interface PresenceStore {
  readonly kind: 'redis' | 'memory';
  list(channel: string): Promise<Participant[]>;
  /** Join or refresh; returns the seat, or -1 when the hall is full. */
  join(channel: string, user: { id: string; login: string; displayName: string }): Promise<number>;
  leave(channel: string, userId: string): Promise<void>;
}

const strip = ({ exp: _e, ...p }: Entry): Participant => p;

function pickSeat(others: Entry[], prefer?: number): number {
  const taken = new Set(others.map((e) => e.seat));
  if (prefer !== undefined && prefer >= 0 && !taken.has(prefer)) return prefer;
  for (let i = 0; i < HALL_SEATS; i++) if (!taken.has(i)) return i;
  return -1;
}

class MemoryStore implements PresenceStore {
  readonly kind = 'memory' as const;
  private halls = new Map<string, Map<string, Entry>>();
  private live(channel: string): Map<string, Entry> {
    const h = this.halls.get(channel) ?? new Map<string, Entry>();
    const now = Date.now();
    for (const [k, e] of h) if (e.exp < now) h.delete(k);
    this.halls.set(channel, h);
    return h;
  }
  async list(channel: string) {
    return [...this.live(channel).values()].map(strip);
  }
  async join(channel: string, u: { id: string; login: string; displayName: string }) {
    const h = this.live(channel);
    const seat = pickSeat([...h.values()].filter((e) => e.userId !== u.id), h.get(u.id)?.seat);
    if (seat < 0) return -1;
    h.set(u.id, { userId: u.id, login: u.login, displayName: u.displayName, seat, exp: Date.now() + PRESENCE_TTL_MS });
    return seat;
  }
  async leave(channel: string, userId: string) {
    this.halls.get(channel)?.delete(userId);
  }
}

class RedisStore implements PresenceStore {
  readonly kind = 'redis' as const;
  constructor(private url: string, private token: string) {}
  private async cmd(...args: (string | number)[]): Promise<any> {
    const r = await fetch(this.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`Presence store: ${j.error ?? r.status}`);
    return j.result;
  }
  private key(channel: string) { return `ttv_space:hall:${channel}`; }
  private async entries(channel: string): Promise<Entry[]> {
    const flat: string[] = (await this.cmd('HGETALL', this.key(channel))) ?? [];
    const now = Date.now();
    const out: Entry[] = [];
    const stale: string[] = [];
    for (let i = 0; i < flat.length; i += 2) {
      try {
        const e = JSON.parse(flat[i + 1]) as Entry;
        if (e.exp >= now) out.push(e); else stale.push(flat[i]);
      } catch { stale.push(flat[i]); }
    }
    if (stale.length) await this.cmd('HDEL', this.key(channel), ...stale).catch(() => undefined);
    return out;
  }
  async list(channel: string) {
    return (await this.entries(channel)).map(strip);
  }
  async join(channel: string, u: { id: string; login: string; displayName: string }) {
    const all = await this.entries(channel);
    const others = all.filter((e) => e.userId !== u.id);
    let seat = pickSeat(others, all.find((e) => e.userId === u.id)?.seat);
    if (seat < 0) return -1;
    const write = (s: number) => this.cmd('HSET', this.key(channel), u.id,
      JSON.stringify({ userId: u.id, login: u.login, displayName: u.displayName, seat: s, exp: Date.now() + PRESENCE_TTL_MS }));
    await write(seat);
    await this.cmd('EXPIRE', this.key(channel), 600);
    // Two people joining at the same moment can pick the same seat: the lower user id
    // keeps it, the other moves to the next free one.
    const clash = (await this.entries(channel)).find((e) => e.userId !== u.id && e.seat === seat);
    if (clash && clash.userId < u.id) {
      seat = pickSeat((await this.entries(channel)).filter((e) => e.userId !== u.id));
      if (seat < 0) { await this.leave(channel, u.id); return -1; }
      await write(seat);
    }
    return seat;
  }
  async leave(channel: string, userId: string) {
    await this.cmd('HDEL', this.key(channel), userId);
  }
}

/** Upstash's own variable names, or the ones Vercel's Upstash/KV integration sets. */
export function createPresenceStore(): PresenceStore {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? new RedisStore(url.replace(/\/$/, ''), token) : new MemoryStore();
}
