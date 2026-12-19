import * as THREE from 'three';
import type { ChatMessage, ChatState } from '../../shared/types';
import { emoteImage, emoteReady, tokenize, type Token } from './emotes';

/**
 * Renders the live chat feed onto the wall display's canvas texture: plain text (never
 * HTML) with Twitch emotes drawn inline. Emotes still loading show as their code, and the
 * display redraws once they arrive.
 */
export class ChatWall {
  private canvas = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  private dirty = true;
  private messages: readonly ChatMessage[] = [];
  private header = 'ttv_space';
  private state: ChatState = 'idle';

  constructor(mesh: THREE.Mesh) {
    // Matches the 5 x 5.06 m display beside the screen.
    this.canvas.width = 1200;
    this.canvas.height = 1214;
    this.g = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    (mesh.material as THREE.MeshBasicMaterial).map = this.texture;
    (mesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
  }

  set(messages: readonly ChatMessage[]) { this.messages = messages; this.dirty = true; }
  setHeader(h: string, state: ChatState) { this.header = h; this.state = state; this.dirty = true; }

  render() {
    if (!this.dirty) return;
    this.dirty = false;
    const { g, canvas } = this;
    const W = canvas.width, H = canvas.height;
    g.fillStyle = '#0e0c16';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#9146ff';
    g.fillRect(0, 0, W, 100);
    g.fillStyle = '#fff';
    g.font = 'bold 54px system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.fillText(this.header.length > 22 ? this.header.slice(0, 21) + '…' : this.header, 30, 52);
    const stateColor: Record<string, string> = { connected: '#3ddc84', connecting: '#ffd166', reconnecting: '#ffd166' };
    g.fillStyle = stateColor[this.state] ?? '#ff6b6b';
    g.font = 'bold 32px system-ui, sans-serif';
    g.textAlign = 'right';
    g.fillText(this.state.replace('_', ' ').toUpperCase(), W - 30, 52);
    g.textAlign = 'left';

    // Lay out newest at the bottom, wrapping long lines (up to 3 per message).
    const font = 54, lh = 64, maxW = W - 60, emoteSize = 60, x0 = 30;
    const redraw = () => { this.dirty = true; };
    const bodyFont = `${font}px system-ui, sans-serif`;
    g.textBaseline = 'middle';
    let y = H - 24;
    for (let i = this.messages.length - 1; i >= 0 && y > 120; i--) {
      const m = this.messages[i];
      g.font = `bold ${font}px system-ui, sans-serif`;
      const name = `${m.displayName}: `;
      const nameW = g.measureText(name).width;
      g.font = bodyFont;
      const lines = layout(g, tokenize(m.parts ?? [{ t: m.text }]), maxW, maxW - nameW, emoteSize).slice(0, 3);
      y -= lines.length * lh + 8;
      if (y < 112) break;
      const mid = (k: number) => y + k * lh + lh / 2 - 4;
      g.font = `bold ${font}px system-ui, sans-serif`;
      g.fillStyle = m.color || '#b9a3ff';
      g.fillText(name, x0, mid(0));
      g.font = bodyFont;
      g.fillStyle = '#eceaf2';
      const space = g.measureText(' ').width;
      lines.forEach((line, k) => {
        let x = k === 0 ? x0 + nameW : x0;
        line.forEach((t, n) => {
          if (n) x += space;
          if ('emote' in t) {
            const img = emoteImage(t.emote, redraw);
            if (img) { g.drawImage(img, x, mid(k) - emoteSize / 2, emoteSize, emoteSize); x += emoteSize; return; }
            g.fillText(t.code, x, mid(k));
            x += g.measureText(t.code).width;
          } else {
            g.fillText(t.word, x, mid(k));
            x += g.measureText(t.word).width;
          }
        });
      });
    }
    g.textBaseline = 'top';
    if (!this.messages.length) {
      g.fillStyle = '#77738a';
      g.font = '36px system-ui, sans-serif';
      g.fillText('Waiting for chat…', 30, 140);
    }
    this.texture.needsUpdate = true;
  }
}

/** Wrap words and emotes into lines (the first line is shorter: the name sits before it). */
function layout(g: CanvasRenderingContext2D, tokens: Token[], maxW: number, firstW: number, emoteSize: number): Token[][] {
  const space = g.measureText(' ').width;
  const width = (t: Token) => ('emote' in t ? (emoteReady(t.emote) ? emoteSize : g.measureText(t.code).width) : g.measureText(t.word).width);
  const out: Token[][] = [[]];
  let lineW = 0, limit = firstW;
  for (let t of tokens) {
    // A single word wider than a line is cut with an ellipsis.
    if ('word' in t && g.measureText(t.word).width > maxW) {
      let cut = t.word.length - 1;
      while (cut > 1 && g.measureText(t.word.slice(0, cut) + '…').width > maxW) cut--;
      t = { word: t.word.slice(0, cut) + '…' };
    }
    const w = width(t);
    const add = out.at(-1)!.length ? space + w : w;
    if (lineW + add > limit && out.at(-1)!.length) { out.push([t]); lineW = w; limit = maxW; } else { out.at(-1)!.push(t); lineW += add; }
  }
  return out.filter((l) => l.length);
}
