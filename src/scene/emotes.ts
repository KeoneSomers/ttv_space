import { emoteUrl, type MessagePart } from '../../shared/types';

/**
 * Twitch emote images, loaded once per id from Twitch's emote CDN (CORS-enabled, so they
 * can be drawn onto canvases). Shared by the chat bubbles and the stage chat display.
 */
const cache = new Map<string, { img: HTMLImageElement; ready: boolean; waiters: (() => void)[] }>();

/** The image if it has loaded; otherwise null, and onReady runs once it arrives. */
export function emoteImage(id: string, onReady: () => void): HTMLImageElement | null {
  let e = cache.get(id);
  if (!e) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const entry = { img, ready: false, waiters: [] as (() => void)[] };
    e = entry;
    cache.set(id, entry);
    img.onload = () => { entry.ready = true; entry.waiters.splice(0).forEach((f) => f()); };
    img.onerror = () => { entry.waiters.length = 0; };
    img.src = emoteUrl(id);
  }
  if (e.ready) return e.img;
  if (!e.waiters.includes(onReady)) e.waiters.push(onReady);
  return null;
}

export function emoteReady(id: string): boolean {
  return !!cache.get(id)?.ready;
}

/** A word of text, or an emote. */
export type Token = { word: string } | { emote: string; code: string };

/** Split message parts into words and emotes for layout. */
export function tokenize(parts: MessagePart[]): Token[] {
  const tokens: Token[] = [];
  for (const part of parts) {
    if ('emote' in part) tokens.push({ emote: part.emote, code: part.code });
    else for (const w of part.t.split(/\s+/)) if (w) tokens.push({ word: w });
  }
  return tokens;
}
