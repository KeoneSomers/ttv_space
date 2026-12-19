/**
 * Accepts "name", "@name", "twitch.tv/name", "https://www.twitch.tv/name/videos" etc.
 * Returns a lowercase login or null if it is not a valid Twitch login.
 */
export function parseChannel(input: string): string | null {
  let s = (input ?? '').trim();
  if (!s) return null;
  s = s.replace(/^@/, '');
  const urlMatch = s.match(/^(?:https?:\/\/)?(?:www\.|m\.|go\.)?twitch\.tv\/([^/?#]+)/i);
  if (urlMatch) s = urlMatch[1];
  else if (/[/:]/.test(s)) return null;
  s = s.toLowerCase();
  // Twitch logins: 4-25 chars historically, some legacy 1-3 char names exist. Letters, digits, underscore.
  if (!/^[a-z0-9_]{1,25}$/.test(s)) return null;
  const reserved = ['directory', 'settings', 'videos', 'p', 'search', 'downloads', 'jobs', 'turbo'];
  if (reserved.includes(s)) return null;
  return s;
}
