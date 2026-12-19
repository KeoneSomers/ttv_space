// Official Twitch interactive player (https://player.twitch.tv/js/embed/v1.js) in a
// normal DOM layer, placed in 3D on the stage screen with CSS3DRenderer. We never
// capture, proxy or texture the video and never hide its controls or ads. The
// iframe itself is always laid out at 1280x720 (above Twitch's 400x300 minimum).

declare global {
  interface Window { Twitch?: any }
}

export const PLAYER_W = 1280;
export const PLAYER_H = 720;
const SCRIPT = 'https://player.twitch.tv/js/embed/v1.js';
let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.Twitch?.Player) return Promise.resolve();
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { scriptPromise = null; reject(new Error('Could not load the Twitch player script')); };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/** Parent domains for the embed: the page host (Twitch requires it to match). */
export function embedParents(): string[] {
  return [location.hostname];
}

export interface PlayerCallbacks {
  onOnline?: () => void;
  onOffline?: () => void;
  onReady?: () => void;
  onError?: (msg: string) => void;
}

export class StreamPlayer {
  private player: any = null;
  private host: HTMLDivElement | null = null;
  ready = false;
  private destroyed = false;
  private last: { channel: string; cb: PlayerCallbacks } | null = null;
  /** True while the stream is stopped by the user (P): the screen shows a placeholder. */
  stopped = false;

  constructor(private container: HTMLElement) {}

  async mount(channel: string, cb: PlayerCallbacks = {}, opts: { muted?: boolean } = {}) {
    this.destroy();
    this.last = { channel, cb };
    this.stopped = false;
    this.destroyed = false;
    const host = document.createElement('div');
    host.id = `twitch-player-${Math.random().toString(36).slice(2)}`;
    host.className = 'twitch-host';
    this.container.appendChild(host);
    this.host = host;
    try {
      await loadScript();
    } catch (e: any) {
      cb.onError?.(e.message);
      return;
    }
    if (this.destroyed || this.host !== host) return;
    const T = window.Twitch;
    this.player = new T.Player(host.id, {
      channel,
      width: '100%',
      height: '100%',
      parent: embedParents(),
      autoplay: true,
      muted: !!opts.muted,
    });
    this.player.addEventListener(T.Player.READY, () => { this.ready = true; cb.onReady?.(); });
    this.player.addEventListener(T.Player.ONLINE, () => cb.onOnline?.());
    this.player.addEventListener(T.Player.OFFLINE, () => cb.onOffline?.());
  }

  /** Reload the official player in place; a player that loads in the hall autoplays. */
  async restart(opts: { muted?: boolean } = {}) {
    if (this.last) await this.mount(this.last.channel, this.last.cb, opts);
  }

  /** Stop the stream: remove the player (keeping the channel so restart() resumes it). */
  stop(lines: string[]) {
    const keep = this.last;
    this.mountPlaceholder(lines);
    this.last = keep;
    this.stopped = true;
  }

  /** Twitch's playback state ("Playing", "Buffering", "Idle", "Ready", "Ended"), if known. */
  playback(): string | null {
    try { return this.ready ? this.player.getPlayerState?.()?.playback ?? null : null; } catch { return null; }
  }

  /** Playing or about to (buffering), not paused. */
  isPlaying(): boolean {
    const pb = this.playback();
    return !this.isPaused() && (pb === 'Playing' || pb === 'Buffering');
  }

  mountPlaceholder(lines: string[]) {
    this.destroy();
    this.last = null;
    this.stopped = false;
    this.destroyed = false;
    const host = document.createElement('div');
    host.className = 'twitch-host demo-stage';
    for (const l of lines) {
      const p = document.createElement('p');
      p.textContent = l;
      host.appendChild(p);
    }
    this.container.appendChild(host);
    this.host = host;
  }

  /** Twitch's documented volume API (0..1). Only used by the opt-in falloff. */
  getVolume(): number | null {
    try { return this.ready ? this.player.getVolume() : null; } catch { return null; }
  }
  setVolume(v: number) {
    try { if (this.ready) this.player.setVolume(Math.max(0, Math.min(1, v))); } catch { /* ignore */ }
  }
  isPaused(): boolean {
    try { return this.ready ? this.player.isPaused() : false; } catch { return false; }
  }
  setMuted(m: boolean) { try { if (this.ready) this.player.setMuted(m); } catch { /* ignore */ } }
  get isTwitch(): boolean { return !!this.player; }
  getMuted(): boolean {
    try { return this.ready ? this.player.getMuted() : false; } catch { return false; }
  }

  destroy() {
    this.destroyed = true;
    this.ready = false;
    this.player = null;
    // Removing the host removes the iframe and everything the embed created.
    this.host?.remove();
    this.host = null;
    this.container.replaceChildren();
  }
}
