import type { ChatMessage } from '../../shared/types';

export type StoreChange =
  | { kind: 'add'; message: ChatMessage }
  | { kind: 'remove'; ids: string[]; userId?: string; all?: boolean }
  | { kind: 'reset' };

/**
 * Bounded, in-memory live chat buffer. No persistence: the buffer is dropped on
 * channel switch or page close. Dedupes by Twitch message id, and remembers
 * deleted ids so a late duplicate of a removed message cannot resurrect it.
 */
export class ChatStore {
  private list: ChatMessage[] = [];
  private seen = new Set<string>();
  private seenOrder: string[] = [];
  private listeners = new Set<(c: StoreChange) => void>();

  constructor(public readonly max = 60) {}

  get messages(): readonly ChatMessage[] {
    return this.list;
  }

  on(fn: (c: StoreChange) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(c: StoreChange) {
    for (const l of this.listeners) l(c);
  }

  private markSeen(id: string) {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > 2000) this.seen.delete(this.seenOrder.shift()!);
  }

  /** Returns false if it was a duplicate. */
  add(m: ChatMessage): boolean {
    if (!m.id || this.seen.has(m.id)) return false;
    this.markSeen(m.id);
    this.list.push(m);
    if (this.list.length > this.max) this.list.splice(0, this.list.length - this.max);
    this.emit({ kind: 'add', message: m });
    return true;
  }

  delete(id: string) {
    this.markSeen(id); // a delete that arrives first still blocks the message
    const before = this.list.length;
    this.list = this.list.filter((m) => m.id !== id);
    void before;
    this.emit({ kind: 'remove', ids: [id] });
  }

  clearUser(userId: string) {
    const ids = this.list.filter((m) => m.userId === userId).map((m) => m.id);
    this.list = this.list.filter((m) => m.userId !== userId);
    this.emit({ kind: 'remove', ids, userId });
  }

  clearAll() {
    const ids = this.list.map((m) => m.id);
    this.list = [];
    this.emit({ kind: 'remove', ids, all: true });
  }

  /** Channel switch: forget everything, including the dedupe memory. */
  reset() {
    this.list = [];
    this.seen.clear();
    this.seenOrder = [];
    this.emit({ kind: 'reset' });
  }
}
