// DEMO MODE: everything here is simulated and fictional. No Twitch data is used.
import type { ChatMessage, MessagePart, Participant, RoomEvent } from '../shared/types';
import type { RoomSource } from './chat/source';

const NAMES = [
  'pixel_otter', 'MossyLantern', 'quietkoala', 'NeonTurnip', 'bytewren', 'LunaFerret', 'cobalt_moth',
  'SnackGoblin', 'tidepool42', 'OrbitalToast', 'fernwhistle', 'Glitchbean', 'hazelnode', 'VelvetYak',
];
const LINES = [
  'hello from the back row!', 'that play was clean', 'LUL', 'the audio sounds great today',
  'first time here, cosy hall', 'what game is next?', 'gg', 'chat is moving fast', 'hype!!',
  'can we get a replay of that?', 'love the stage lights', 'this is my favourite segment',
  'o7', 'brb grabbing tea', 'who else is watching from work', 'the big screen is huge',
];
// A few lines with real Twitch global emotes (ids from Twitch's public emote set).
const EMOTE_LINES: MessagePart[][] = [
  [{ t: 'that was so good ' }, { emote: '25', code: 'Kappa' }],
  [{ emote: '425618', code: 'LUL' }, { t: ' ' }, { emote: '425618', code: 'LUL' }, { t: ' no way' }],
  [{ t: 'love this stream ' }, { emote: '9', code: '<3' }],
  [{ emote: '30259', code: 'HeyGuys' }, { t: ' hi everyone' }],
  [{ t: 'clean ' }, { emote: '64138', code: 'SeemsGood' }],
];
const COLORS = ['#ff7f50', '#9acd32', '#1e90ff', '#ff69b4', '#daa520', '#5f9ea0', '#b19cd9', '#ff4500'];

export const DEMO_SELF: Participant = { userId: 'demo-self', login: 'you_demo', displayName: 'You (demo)', seat: 19 };

function demoUser(i: number) {
  const login = NAMES[i % NAMES.length];
  return { userId: `demo-${i}`, login: login.toLowerCase(), displayName: login, color: COLORS[i % COLORS.length] };
}

/** Fictional participants who "joined the hall" in demo mode. */
export const DEMO_PARTICIPANTS: Participant[] = [0, 1, 2, 3, 4].map((i) => ({
  ...demoUser(i),
  seat: [3, 10, 12, 27, 36][i],
}));

export class DemoSource implements RoomSource {
  private timers: number[] = [];
  private onEvent: (e: RoomEvent) => void = () => {};
  private n = 0;
  private recent: ChatMessage[] = [];
  private selfJoined = false;
  private connected = false;
  private viewers = 1234;

  start(onEvent: (e: RoomEvent) => void) {
    this.onEvent = onEvent;
    this.connect();
    this.emitPresence();
    onEvent({ type: 'stream', live: true, viewerCount: this.viewers, gameName: 'Starlight Puzzle Quest (fictional)' });
    // The simulated viewer count drifts, so the crowd visibly grows and shrinks.
    const drift = () => {
      this.viewers = Math.max(0, Math.round(this.viewers * (1 + (Math.random() - 0.45) * 0.06)));
      this.onEvent({ type: 'stream', live: true, viewerCount: this.viewers });
      this.timers.push(window.setTimeout(drift, 4000));
    };
    this.timers.push(window.setTimeout(drift, 4000));
  }

  /** Demo: jump the simulated viewer count (×10 / ÷10 hotkeys). */
  scaleViewers(f: number) {
    this.viewers = Math.max(1, Math.min(100_000, Math.round(this.viewers * f)));
    this.onEvent({ type: 'stream', live: true, viewerCount: this.viewers });
  }

  private connect() {
    this.onEvent({ type: 'status', state: 'connecting', detail: 'Demo: connecting to simulated chat' });
    this.timers.push(window.setTimeout(() => {
      this.connected = true;
      this.onEvent({ type: 'status', state: 'connected', detail: 'Demo: simulated chat' });
      this.tick();
    }, 400));
  }

  private tick() {
    if (!this.connected) return;
    this.chat();
    this.timers.push(window.setTimeout(() => this.tick(), 900 + Math.random() * 1800));
  }

  private emitPresence() {
    const participants = [...DEMO_PARTICIPANTS, ...(this.selfJoined ? [DEMO_SELF] : [])];
    this.onEvent({ type: 'presence', participants });
  }

  /** Emit a simulated chat line. `who` < 5 are hall participants, others are chat-only. */
  chat(who = Math.floor(Math.random() * NAMES.length), text = LINES[Math.floor(Math.random() * LINES.length)]) {
    const u = demoUser(who);
    const m: ChatMessage = { id: `demo-msg-${++this.n}`, ...u, text, ts: Date.now() };
    if (arguments.length < 2 && Math.random() < 0.3) {
      m.parts = EMOTE_LINES[Math.floor(Math.random() * EMOTE_LINES.length)];
      m.text = m.parts.map((p) => ('t' in p ? p.t : p.code)).join('');
    }
    this.recent.push(m);
    if (this.recent.length > 10) this.recent.shift();
    this.onEvent({ type: 'chat', message: m });
    return m;
  }

  say(text: string) {
    const m: ChatMessage = {
      id: `demo-msg-${++this.n}`, userId: DEMO_SELF.userId, login: DEMO_SELF.login,
      displayName: DEMO_SELF.displayName, color: '#9146ff', text, ts: Date.now(),
    };
    this.recent.push(m);
    this.onEvent({ type: 'chat', message: m });
    return m;
  }

  setSelfJoined(j: boolean) {
    this.selfJoined = j;
    this.emitPresence();
  }

  deleteLatest() {
    const m = this.recent.pop();
    if (m) this.onEvent({ type: 'delete', messageId: m.id });
    return m;
  }

  clearUserLatest() {
    const m = this.recent[this.recent.length - 1];
    if (!m) return;
    this.recent = this.recent.filter((x) => x.userId !== m.userId);
    this.onEvent({ type: 'clear_user', userId: m.userId });
    return m.userId;
  }

  clearChat() {
    this.recent = [];
    this.onEvent({ type: 'clear' });
  }

  /** Drop the connection, then reconnect and re-deliver the last 3 messages (dedupe test). */
  simulateDrop() {
    this.connected = false;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.onEvent({ type: 'status', state: 'reconnecting', detail: 'Demo: simulated network drop' });
    this.timers.push(window.setTimeout(() => {
      this.onEvent({ type: 'status', state: 'connected', detail: 'Demo: reconnected (replayed 3 duplicates, should be ignored)' });
      for (const m of this.recent.slice(-3)) this.onEvent({ type: 'chat', message: m });
      this.connected = true;
      this.tick();
    }, 1500));
  }

  stop() {
    this.connected = false;
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }
}
