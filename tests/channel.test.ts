import { describe, expect, it } from 'vitest';
import { parseChannel } from '../shared/channel';
import { backoffDelay } from '../shared/backoff';

describe('parseChannel', () => {
  it.each([
    ['shroud', 'shroud'],
    ['@Shroud', 'shroud'],
    ['  twitch.tv/Some_User  ', 'some_user'],
    ['https://www.twitch.tv/some_user/videos?filter=all', 'some_user'],
    ['https://m.twitch.tv/abc123', 'abc123'],
  ])('%s -> %s', (input, out) => expect(parseChannel(input)).toBe(out));

  it.each(['', 'https://youtube.com/foo', 'bad name', 'x'.repeat(26), 'https://twitch.tv/directory', '<script>'])(
    'rejects %s',
    (input) => expect(parseChannel(input)).toBeNull(),
  );
});

describe('backoffDelay', () => {
  it('grows and caps', () => {
    const d = [0, 1, 2, 3, 10].map((a) => backoffDelay(a, 1000, 30000, () => 0.5));
    expect(d[0]).toBeLessThan(d[1]);
    expect(d[2]).toBeLessThan(d[3]);
    expect(d[4]).toBeLessThanOrEqual(30000);
  });
});
