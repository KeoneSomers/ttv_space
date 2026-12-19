import * as THREE from 'three';
import type { ChatMessage, MessagePart, Participant } from '../../shared/types';
import { emoteImage, emoteReady, tokenize, type Token } from './emotes';
import type { Hall } from './hall';

export type AvatarKind = 'participant' | 'self' | 'echo';

interface Bubble { sprite: THREE.Sprite; messageId: string; userId: string; expires: number }
interface Avatar {
  kind: AvatarKind;
  group: THREE.Group;
  body: THREE.Mesh;
  userId?: string;
  tag?: THREE.Sprite;
  bubble?: Bubble;
  phase: number;
  lastActive: number;
  baseY: number;
}

const BUBBLE_MS = 8000;
const CAPSULE = new THREE.CapsuleGeometry(0.27, 0.55, 6, 14);
const HEAD_BAND = new THREE.TorusGeometry(0.27, 0.035, 6, 20);

function hashHue(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return ((h >>> 0) % 360) / 360;
}


/**
 * A speech bubble or label as a sprite: plain text (never HTML) with Twitch emotes drawn
 * inline as images. Emotes that are still loading show as their code, and the bubble
 * redraws itself when they arrive.
 */
function textSprite(content: string | MessagePart[], opts: { font?: number; bg?: string; fg?: string; maxWidth?: number; maxLines?: number; worldWidth?: number; tail?: boolean }) {
  const font = opts.font ?? 34;
  const maxW = opts.maxWidth ?? 520;
  const parts: MessagePart[] = typeof content === 'string' ? [{ t: content }] : content;
  const tokens = tokenize(parts);
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const setFont = () => { g.font = `600 ${font}px system-ui, sans-serif`; };
  const emoteSize = Math.round(font * 1.25);
  const pad = 18;
  const lh = Math.max(font * 1.22, emoteSize + 4);
  const tail = opts.tail ? 18 : 0;
  const maxLines = opts.maxLines ?? 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: true, transparent: true }));
  sprite.center.set(0.5, 0);

  const draw = () => {
    setFont();
    const space = g.measureText(' ').width;
    const width = (t: Token) => ('emote' in t ? (emoteReady(t.emote) ? emoteSize : g.measureText(t.code).width) : g.measureText(t.word).width);
    // Word wrap (words longer than a line are cut).
    const lines: Token[][] = [[]];
    let lineW = 0;
    for (let tk of tokens) {
      let w = width(tk);
      while ('word' in tk && w > maxW) {
        let cut = tk.word.length - 1;
        while (cut > 1 && g.measureText(tk.word.slice(0, cut)).width > maxW) cut--;
        if (lines.at(-1)!.length) { lines.push([]); lineW = 0; }
        lines.at(-1)!.push({ word: tk.word.slice(0, cut) });
        lines.push([]);
        tk = { word: tk.word.slice(cut) };
        w = width(tk);
        lineW = 0;
      }
      const add = lines.at(-1)!.length ? space + w : w;
      if (lineW + add > maxW && lines.at(-1)!.length) { lines.push([tk]); lineW = w; } else { lines.at(-1)!.push(tk); lineW += add; }
    }
    const shown = lines.filter((l) => l.length);
    if (shown.length > maxLines) { shown.length = maxLines; shown[maxLines - 1].push({ word: '…' }); }
    const lineWidth = (l: Token[]) => l.reduce((acc, t, k) => acc + width(t) + (k ? space : 0), 0);
    const w = Math.ceil(Math.max(...shown.map(lineWidth), 40) + pad * 2);
    const h = Math.ceil(shown.length * lh + pad * 2 - (lh - font)) + tail;
    c.width = w;
    c.height = h;
    setFont();
    g.fillStyle = opts.bg ?? 'rgba(255,255,255,0.95)';
    g.beginPath();
    g.roundRect(0, 0, w, h - tail, 16);
    if (tail) { g.moveTo(w / 2 - 14, h - tail); g.lineTo(w / 2, h); g.lineTo(w / 2 + 14, h - tail); }
    g.fill();
    g.fillStyle = opts.fg ?? '#111';
    g.textBaseline = 'middle';
    shown.forEach((line, li) => {
      let x = pad;
      const cy = pad + li * lh + font / 2;
      line.forEach((t, k) => {
        if (k) x += space;
        if ('emote' in t) {
          const img = emoteImage(t.emote, redraw);
          if (img) g.drawImage(img, x, cy - emoteSize / 2, emoteSize, emoteSize);
          else g.fillText(t.code, x, cy);
        } else g.fillText(t.word, x, cy);
        x += width(t);
      });
    });
    sprite.material.map?.dispose();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    sprite.material.map = tex;
    sprite.material.needsUpdate = true;
    const ww = (opts.worldWidth ?? 0.0042) * w;
    const base = new THREE.Vector3(ww, ww * (h / w), 1);
    // Keep any extra scale (distance boost) applied by the caller.
    const k = sprite.userData.base ? sprite.scale.x / (sprite.userData.base as THREE.Vector3).x : 1;
    if (sprite.userData.base) (sprite.userData.base as THREE.Vector3).copy(base);
    sprite.scale.copy(base).multiplyScalar(k);
  };
  let pending = false;
  const redraw = () => {
    if (pending || !sprite.material) return;
    pending = true;
    queueMicrotask(() => { pending = false; if (sprite.parent) draw(); });
  };
  draw();
  return sprite;
}

function disposeSprite(s: THREE.Sprite) {
  s.material.map?.dispose();
  s.material.dispose();
  s.removeFromParent();
}

/**
 * The fictional audience is drawn by Stadium; this adds the people and chat on top:
 *  - participant/self: signed-in people who opted in to join the hall. They stand as
 *    named avatars in the front-centre spots, and the figure there steps aside
 *    (onOccupied reports the taken spots).
 *  - echo: a chat message from someone who has not joined appears as a bubble over a
 *    figure in the audience, which lights up while it shows. Each chatter keeps the same
 *    figure while nobody else holds it; when every figure is taken, a random one is used.
 */
export interface AudienceHost {
  /** Figures currently drawn (spots [0, count)). */
  count(): number;
  headOf(spot: number): THREE.Vector3;
  highlight(spot: number, on: boolean): void;
}

interface ChatBubble extends Bubble { spot: number }

export class Crowd {
  private avatars: Avatar[] = [];
  private seatAvatars = new Map<number, Avatar>(); // participants, self
  private participants: Participant[] = [];
  private selfId: string | null = null;
  /** Spots in use by fictional figures (the first N). */
  filledSpots = 0;
  onOccupied: (spots: number[]) => void = () => {};
  audience: AudienceHost | null = null;
  private chatterSpot = new Map<string, number>();
  private spotChatter = new Map<number, string>();
  private chatBubbles: ChatBubble[] = [];
  readonly group = new THREE.Group();

  constructor(private hall: Hall) {}

  private makeAvatar(kind: AvatarKind, pos: THREE.Vector3, color: number): Avatar {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.55, emissive: color, emissiveIntensity: 0.12 });
    const group = new THREE.Group();
    const body = new THREE.Mesh(CAPSULE, material);
    body.position.y = 0.27 + 0.275;
    group.add(body);
    const band = new THREE.Mesh(HEAD_BAND, new THREE.MeshStandardMaterial({ color: 0x1a1a1a }));
    band.rotation.x = Math.PI / 2;
    band.position.y = 0.9;
    group.add(band);
    group.position.copy(pos);
    this.group.add(group);
    const a: Avatar = { kind, group, body, phase: Math.random() * Math.PI * 2, lastActive: 0, baseY: pos.y };
    this.avatars.push(a);
    return a;
  }

  private removeAvatar(a: Avatar) {
    if (a.bubble) disposeSprite(a.bubble.sprite);
    if (a.tag) disposeSprite(a.tag);
    (a.body.material as THREE.Material).dispose();
    a.group.removeFromParent();
    this.avatars = this.avatars.filter((x) => x !== a);
  }

  setParticipants(list: Participant[], selfId: string | null) {
    this.participants = list.slice(0, this.hall.seats.length);
    this.selfId = selfId;
    // A participant who joins stops being shown on a figure.
    for (const p of this.participants) {
      for (const b of this.chatBubbles.filter((x) => x.userId === p.userId)) this.dropBubble(b);
      const spot = this.chatterSpot.get(p.userId);
      if (spot != null) { this.chatterSpot.delete(p.userId); this.spotChatter.delete(spot); }
    }
    this.rebuildSeats();
  }

  private rebuildSeats() {
    const want = new Map<number, { kind: AvatarKind; p: Participant }>();
    for (const p of this.participants) want.set(p.seat, { kind: p.userId === this.selfId ? 'self' : 'participant', p });
    for (const [seat, a] of this.seatAvatars) {
      const w = want.get(seat);
      if (!w || w.kind !== a.kind || w.p.userId !== a.userId) {
        this.removeAvatar(a);
        this.seatAvatars.delete(seat);
      }
    }
    for (const [seat, w] of want) {
      if (this.seatAvatars.has(seat)) continue;
      const color = new THREE.Color().setHSL(hashHue(w.p.userId), 0.65, 0.55).getHex();
      const label = w.kind === 'self' ? `${w.p.displayName} (you)` : w.p.displayName;
      const a = this.makeAvatar(w.kind, this.hall.seats[seat], color);
      a.userId = w.p.userId;
      a.tag = textSprite(label, { font: 28, bg: 'rgba(20,10,40,0.85)', fg: '#fff', worldWidth: 0.0034 });
      a.tag.position.y = 1.3;
      a.group.add(a.tag);
      this.seatAvatars.set(seat, a);
    }
    this.onOccupied([...this.seatAvatars.keys()]);
  }

  /** The figure a chatter speaks from: theirs if still free, else a free one, else any. */
  private spotFor(userId: string): number {
    // Anyone in the whole audience can be picked, so chat pops up all over the room.
    const pool = this.audience?.count() ?? 0;
    const size = pool > 0 ? pool : this.hall.seats.length;
    const usable = (i: number) => i < size && !this.seatAvatars.has(i);
    const mine = this.chatterSpot.get(userId);
    if (mine != null && usable(mine) && this.spotChatter.get(mine) === userId) return mine;
    let spot = -1;
    for (let k = 0; k < 60 && spot < 0; k++) {
      const i = Math.floor(Math.random() * size);
      if (usable(i) && !this.spotChatter.has(i)) spot = i;
    }
    for (let k = 0; k < 60 && spot < 0; k++) { // everyone's taken: any figure will do
      const i = Math.floor(Math.random() * size);
      if (usable(i)) spot = i;
    }
    if (spot < 0) spot = this.hall.seats.length; // (no usable figure at all)
    const prev = this.spotChatter.get(spot);
    if (prev) this.chatterSpot.delete(prev);
    if (mine != null && this.spotChatter.get(mine) === userId) this.spotChatter.delete(mine);
    this.chatterSpot.set(userId, spot);
    this.spotChatter.set(spot, userId);
    return spot;
  }

  private dropBubble(b: ChatBubble) {
    disposeSprite(b.sprite);
    this.chatBubbles = this.chatBubbles.filter((x) => x !== b);
    if (!this.chatBubbles.some((x) => x.spot === b.spot)) this.audience?.highlight(b.spot, false);
  }

  /** Route a chat message to an avatar or an audience figure. Returns which kind shows it. */
  showMessage(m: ChatMessage, now = performance.now()): AvatarKind | null {
    const target = [...this.seatAvatars.values()].find((a) => a.userId === m.userId);
    if (target) {
      if (target.bubble) disposeSprite(target.bubble.sprite);
      const sprite = textSprite(m.parts ?? m.text, { tail: true, maxLines: 4 });
      sprite.position.y = 1.6;
      target.group.add(sprite);
      target.bubble = { sprite, messageId: m.id, userId: m.userId, expires: now + BUBBLE_MS };
      target.lastActive = now;
      return target.kind;
    }
    const spot = this.spotFor(m.userId);
    // One bubble per chatter and per figure.
    for (const b of this.chatBubbles.filter((x) => x.userId === m.userId || x.spot === spot)) this.dropBubble(b);
    const sprite = textSprite([{ t: `${m.displayName}:` }, ...(m.parts ?? [{ t: m.text }])], { tail: true, maxLines: 4 });
    const at = this.audience ? this.audience.headOf(spot) : this.hall.seats[spot % this.hall.seats.length].clone();
    sprite.position.copy(at).add(new THREE.Vector3(0, 0.25, 0));
    sprite.userData.base = sprite.scale.clone();
    this.group.add(sprite);
    this.chatBubbles.push({ sprite, messageId: m.id, userId: m.userId, expires: now + BUBBLE_MS, spot });
    this.audience?.highlight(spot, true);
    return 'echo';
  }

  removeMessages(ids: string[], userId?: string, all?: boolean) {
    const idSet = new Set(ids);
    const hit = (b: Bubble) => all || idSet.has(b.messageId) || (!!userId && b.userId === userId);
    for (const a of this.avatars) {
      if (a.bubble && hit(a.bubble)) { disposeSprite(a.bubble.sprite); a.bubble = undefined; }
    }
    for (const b of this.chatBubbles.filter(hit)) this.dropBubble(b);
  }

  clearAll() {
    this.removeMessages([], undefined, true);
  }

  update(t: number, camera: THREE.Camera) {
    for (const a of this.avatars) {
      if (a.bubble && t > a.bubble.expires) { disposeSprite(a.bubble.sprite); a.bubble = undefined; }
      const talking = a.bubble ? Math.abs(Math.sin(t / 120)) * 0.04 : 0;
      a.body.scale.y = 1 + Math.sin(t / 1400 + a.phase) * 0.015 + talking;
      if (a.kind === 'self') a.group.visible = camera.position.distanceTo(a.group.position) > 1.1;
    }
    for (const b of this.chatBubbles.filter((x) => t > x.expires)) this.dropBubble(b);
    // Bubbles further away grow, so chat anywhere in a huge arena stays readable.
    for (const b of this.chatBubbles) {
      const k = Math.min(14, Math.max(1, camera.position.distanceTo(b.sprite.position) / 9));
      b.sprite.scale.copy(b.sprite.userData.base).multiplyScalar(k);
    }
  }

  counts() {
    return { participants: this.seatAvatars.size, echoes: this.chatBubbles.length };
  }

  /** Who (if anyone) holds a seat. */
  seatOccupant(seat: number): AvatarKind | null {
    return this.seatAvatars.get(seat)?.kind ?? null;
  }

  /** Debug/test helper: which avatar currently shows a message id. */
  bubbleOwner(messageId: string): { kind: AvatarKind; userId?: string; spot?: number } | null {
    const a = this.avatars.find((x) => x.bubble?.messageId === messageId);
    if (a) return { kind: a.kind, userId: a.userId };
    const b = this.chatBubbles.find((x) => x.messageId === messageId);
    return b ? { kind: 'echo', userId: b.userId, spot: b.spot } : null;
  }

  activeBubbleIds(): string[] {
    return [...this.avatars.filter((a) => a.bubble).map((a) => a.bubble!.messageId), ...this.chatBubbles.map((b) => b.messageId)];
  }
}
