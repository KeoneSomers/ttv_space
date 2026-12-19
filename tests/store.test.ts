import { describe, expect, it } from 'vitest';
import { ChatStore, type StoreChange } from '../src/chat/store';
import type { ChatMessage } from '../shared/types';

const msg = (id: string, userId = 'u1', text = 'hi'): ChatMessage => ({ id, userId, login: userId, displayName: userId, color: '', text, ts: 0 });

describe('ChatStore', () => {
  it('dedupes by message id (reconnect replays do not duplicate)', () => {
    const s = new ChatStore();
    expect(s.add(msg('a'))).toBe(true);
    expect(s.add(msg('a'))).toBe(false);
    expect(s.messages).toHaveLength(1);
  });

  it('is bounded', () => {
    const s = new ChatStore(5);
    for (let i = 0; i < 12; i++) s.add(msg(`m${i}`));
    expect(s.messages.map((m) => m.id)).toEqual(['m7', 'm8', 'm9', 'm10', 'm11']);
  });

  it('applies message deletion and emits the id so bubbles can be removed', () => {
    const s = new ChatStore();
    const changes: StoreChange[] = [];
    s.on((c) => changes.push(c));
    s.add(msg('a'));
    s.add(msg('b'));
    s.delete('a');
    expect(s.messages.map((m) => m.id)).toEqual(['b']);
    expect(changes.at(-1)).toEqual({ kind: 'remove', ids: ['a'] });
  });

  it('a delete that arrives before the message blocks it', () => {
    const s = new ChatStore();
    s.delete('late');
    expect(s.add(msg('late'))).toBe(false);
  });

  it('clears one user', () => {
    const s = new ChatStore();
    const changes: StoreChange[] = [];
    s.on((c) => changes.push(c));
    s.add(msg('a', 'u1'));
    s.add(msg('b', 'u2'));
    s.add(msg('c', 'u1'));
    s.clearUser('u1');
    expect(s.messages.map((m) => m.id)).toEqual(['b']);
    expect(changes.at(-1)).toEqual({ kind: 'remove', ids: ['a', 'c'], userId: 'u1' });
  });

  it('clears the channel', () => {
    const s = new ChatStore();
    s.add(msg('a'));
    s.add(msg('b'));
    s.clearAll();
    expect(s.messages).toHaveLength(0);
  });

  it('reset (channel switch) forgets dedupe memory', () => {
    const s = new ChatStore();
    s.add(msg('a'));
    s.reset();
    expect(s.messages).toHaveLength(0);
    expect(s.add(msg('a'))).toBe(true);
  });
});
