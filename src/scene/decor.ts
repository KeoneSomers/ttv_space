import * as THREE from 'three';
import { SCREEN, type Box2 } from './hall';

/**
 * Set dressing: exit doors (always closed), posters from the channel's own Twitch images
 * (category box art, offline banner, profile picture), a name marquee over the screen,
 * a neon sign and a memorabilia corner. Everything on the side walls follows the walls
 * when the hall grows for the stadium (see layout()).
 */

const std = (color: number, rough = 0.8, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function fitText(g: CanvasRenderingContext2D, text: string, maxW: number, size: number, weight = 800) {
  let s = size;
  do { g.font = `${weight} ${s}px system-ui, sans-serif`; s -= 4; } while (g.measureText(text).width > maxW && s > 12);
}

/** A closed double exit door with a push bar and a lit EXIT sign; front faces +z, origin at the floor. */
export function makeExitDoor(): THREE.Group {
  const g = new THREE.Group();
  const frame = std(0x2b2b30, 0.5, 0.6);
  const W = 1.8, H = 2.3;
  const top = new THREE.Mesh(new THREE.BoxGeometry(W + 0.24, 0.12, 0.14), frame);
  top.position.set(0, H + 0.06, 0.04);
  g.add(top);
  for (const s of [-1, 1]) {
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.12, H + 0.12, 0.14), frame);
    jamb.position.set(s * (W / 2 + 0.06), (H + 0.12) / 2, 0.04);
    g.add(jamb);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(W / 2 - 0.01, H, 0.06), std(0x5b3a2a, 0.6));
    leaf.position.set(s * (W / 4), H / 2, 0.02);
    g.add(leaf);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.5), std(0x8fb2c8, 0.1, 0.3));
    glass.position.set(s * (W / 4), 1.6, 0.052);
    g.add(glass);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(W / 2 - 0.25, 0.06, 0.07), std(0xb8bcc4, 0.3, 0.9));
    bar.position.set(s * (W / 4), 1.0, 0.09);
    g.add(bar);
  }
  const signTex = canvasTex(256, 96, (c) => {
    c.fillStyle = '#0d5a2c'; c.fillRect(0, 0, 256, 96);
    c.fillStyle = '#c9ffd9'; c.font = '800 64px system-ui, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = '#5dff96'; c.shadowBlur = 16;
    c.fillText('EXIT', 128, 52);
  });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.28, 0.08), [
    std(0x1d1d1d), std(0x1d1d1d), std(0x1d1d1d), std(0x1d1d1d),
    new THREE.MeshBasicMaterial({ map: signTex }), std(0x1d1d1d),
  ]);
  sign.position.set(0, H + 0.38, 0.08);
  g.add(sign);
  const glow = new THREE.PointLight(0x5dff96, 2.5, 3, 2);
  glow.position.set(0, H + 0.3, 0.5);
  g.add(glow);
  return g;
}

/** A framed picture; front faces +z, centred on the origin. setImage swaps the art. */
class Poster {
  readonly group = new THREE.Group();
  private art: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private url: string | null = null;
  private fallback: THREE.Texture;

  constructor(w: number, h: number, fallback: THREE.Texture, frameColor = 0x1a1412, round = false) {
    this.fallback = fallback;
    const frame = new THREE.Mesh(
      round ? new THREE.CylinderGeometry(w / 2 + 0.1, w / 2 + 0.1, 0.08, 48) : new THREE.BoxGeometry(w + 0.2, h + 0.2, 0.08),
      std(frameColor, 0.4, 0.5),
    );
    if (round) frame.rotation.x = Math.PI / 2;
    this.group.add(frame);
    this.art = new THREE.Mesh(
      round ? (new THREE.CircleGeometry(w / 2, 48) as unknown as THREE.PlaneGeometry) : new THREE.PlaneGeometry(w, h),
      new THREE.MeshStandardMaterial({ map: fallback, roughness: 0.6, emissive: 0xffffff, emissiveMap: fallback, emissiveIntensity: 0.25 }),
    );
    this.art.position.z = 0.045;
    this.group.add(this.art);
    // A small picture light over the frame.
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(Math.min(w * 0.6, 1.2), 0.06, 0.14), std(0x9a8a6a, 0.3, 0.9));
    lamp.position.set(0, h / 2 + 0.2, 0.12);
    this.group.add(lamp);
  }

  /** Show a Twitch CDN image (CORS-enabled), or the fallback art when null or failing. */
  setImage(url: string | null | undefined) {
    url = url || null;
    if (url === this.url) return;
    this.url = url;
    const apply = (t: THREE.Texture) => {
      const m = this.art.material;
      if (m.map && m.map !== this.fallback) m.map.dispose();
      m.map = m.emissiveMap = t;
      m.needsUpdate = true;
    };
    if (!url) return apply(this.fallback);
    new THREE.TextureLoader().load(url, (t) => {
      if (this.url !== url) return t.dispose();
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      apply(t);
    }, undefined, () => { if (this.url === url) apply(this.fallback); });
  }
}

/** A fictional arcade cabinet; front faces +z, origin at the floor. */
function makeArcade(hue: number, title: string): THREE.Group {
  const g = new THREE.Group();
  const body = std(new THREE.Color().setHSL(hue, 0.55, 0.25).getHex(), 0.6);
  // Body parts are narrower than the two side boards that enclose them, and never share
  // a face with each other, so nothing flickers (z-fights) on the sides.
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.72, 1.0, 0.74), body);
  base.position.y = 0.5;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.84, 0.54), body);
  head.position.set(0, 1.43, -0.1);
  const sideMat = std(new THREE.Color().setHSL(hue, 0.6, 0.18).getHex(), 0.6);
  for (const sgn of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.9, 0.8), sideMat);
    side.position.set(sgn * 0.38, 0.95, 0);
    g.add(side);
  }
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.08, 0.35), std(0x111111, 0.5));
  panel.position.set(0, 1.04, 0.2);
  panel.rotation.x = 0.25;
  const screenTex = canvasTex(256, 200, (c) => {
    const grd = c.createLinearGradient(0, 0, 0, 200);
    grd.addColorStop(0, `hsl(${hue * 360},80%,30%)`); grd.addColorStop(1, '#05050a');
    c.fillStyle = grd; c.fillRect(0, 0, 256, 200);
    c.fillStyle = '#ffe36b'; c.textAlign = 'center';
    fitText(c, title, 230, 34); c.fillText(title, 128, 60);
    c.fillStyle = '#fff'; c.font = '700 18px monospace'; c.fillText('INSERT COIN', 128, 160);
    for (let i = 0; i < 6; i++) { c.fillStyle = `hsl(${(hue * 360 + i * 50) % 360},90%,60%)`; c.fillRect(30 + i * 34, 95, 20, 20); }
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.48), new THREE.MeshBasicMaterial({ map: screenTex }));
  screen.position.set(0, 1.45, 0.185);
  screen.rotation.x = -0.08;
  const marqueeTex = canvasTex(256, 64, (c) => {
    c.fillStyle = '#120a1a'; c.fillRect(0, 0, 256, 64);
    c.fillStyle = `hsl(${hue * 360},90%,70%)`; c.textAlign = 'center'; c.textBaseline = 'middle';
    fitText(c, title, 236, 40); c.fillText(title, 128, 34);
  });
  const marquee = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.18), new THREE.MeshBasicMaterial({ map: marqueeTex }));
  marquee.position.set(0, 1.76, 0.185);
  for (const [x, col] of [[-0.2, 0xff3355], [0.0, 0x33aaff], [0.15, 0xffdd33]] as const) {
    const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 12), std(col, 0.4));
    btn.position.set(x, 1.1, 0.24);
    btn.rotation.x = 0.25;
    g.add(btn);
  }
  const stick = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), std(0xdd2222, 0.3));
  stick.position.set(-0.32, 1.15, 0.2);
  g.add(base, head, panel, screen, marquee, stick);
  return g;
}

/** A trophy on a plinth with an engraved plate; origin at the floor. */
function makeTrophy(): { group: THREE.Group; setLabel: (s: string) => void } {
  const g = new THREE.Group();
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.0, 0.6), std(0x1a1520, 0.7));
  plinth.position.y = 0.5;
  const gold = std(0xd4a640, 0.25, 1);
  const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.08, 0.32, 24, 1, true), gold);
  cup.material.side = THREE.DoubleSide;
  cup.position.y = 1.42;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.2, 12), gold);
  stem.position.y = 1.16;
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.06, 20), gold);
  foot.position.y = 1.03;
  for (const s of [-1, 1]) {
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.015, 8, 16, Math.PI), gold);
    handle.position.set(s * 0.2, 1.45, 0);
    handle.rotation.z = s * -Math.PI / 2;
    g.add(handle);
  }
  const plateMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.3 });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.16), plateMat);
  plate.position.set(0, 0.75, 0.305);
  g.add(plinth, cup, stem, foot, plate);
  const spot = new THREE.PointLight(0xffe2a0, 3, 2.5, 2);
  spot.position.set(0, 2.2, 0.3);
  g.add(spot);
  return {
    group: g,
    setLabel: (s) => {
      plateMat.map?.dispose();
      plateMat.map = canvasTex(320, 100, (c) => {
        c.fillStyle = '#b8892e'; c.fillRect(0, 0, 320, 100);
        c.fillStyle = '#2a1a05'; c.textAlign = 'center'; c.textBaseline = 'middle';
        fitText(c, s, 300, 34, 700); c.fillText(s, 160, 52);
      });
      plateMat.needsUpdate = true;
    },
  };
}

/** A small original mascot model (a friendly robot) in a glass case; origin at the floor. */
function makeMascotCase(): THREE.Group {
  const g = new THREE.Group();
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.9, 0.8), std(0x1a1520, 0.7));
  plinth.position.y = 0.45;
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(0.76, 0.9, 0.76),
    new THREE.MeshStandardMaterial({ color: 0xbfd8ff, transparent: true, opacity: 0.12, roughness: 0.05, metalness: 0.2, depthWrite: false }),
  );
  glass.position.y = 1.35;
  const purple = std(0x8b5cf6, 0.45, 0.1);
  const bot = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.2), purple);
  body.position.y = 0.13;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.22), purple);
  head.position.y = 0.38;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.14), new THREE.MeshBasicMaterial({ color: 0x120a24 }));
  face.position.set(0, 0.38, 0.111);
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.CircleGeometry(0.025, 12), new THREE.MeshBasicMaterial({ color: 0x9effff }));
    eye.position.set(s * 0.055, 0.39, 0.112);
    bot.add(eye);
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.03, 0.12, 2, 6), purple);
    arm.position.set(s * 0.17, 0.14, 0);
    arm.rotation.z = s * 0.4;
    bot.add(arm);
  }
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.1), std(0xcccccc, 0.3, 0.8));
  antenna.position.y = 0.54;
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.025, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff5ad1 }));
  tip.position.y = 0.6;
  bot.add(body, head, face, antenna, tip);
  bot.position.y = 0.9;
  bot.rotation.y = -0.3;
  const light = new THREE.PointLight(0xc9a8ff, 2.5, 2, 2);
  light.position.set(0, 1.7, 0.2);
  g.add(plinth, glass, bot, light);
  g.userData.spin = bot;
  return g;
}

function makePlant(): THREE.Group {
  const g = new THREE.Group();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.2, 0.5, 16), std(0x3b2a22, 0.8));
  pot.position.y = 0.25;
  g.add(pot);
  const leaf = std(0x2f6b3a, 0.8);
  for (let i = 0; i < 9; i++) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), leaf);
    const a = i * 2.4, r = i === 0 ? 0 : 0.18;
    l.position.set(Math.cos(a) * r, 0.75 + (i % 3) * 0.25, Math.sin(a) * r);
    l.scale.set(1, 1.3, 1);
    g.add(l);
  }
  return g;
}

function makeBeanBag(color: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 12), std(color, 0.95));
  m.scale.set(1, 0.6, 1);
  m.position.y = 0.26;
  return m;
}

/** A round rug; origin at the floor. */
function makeRug(r: number, color: number, edge: number): THREE.Group {
  const g = new THREE.Group();
  const rug = new THREE.Mesh(new THREE.CircleGeometry(r, 48), std(color, 1));
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = 0.012;
  const ring = new THREE.Mesh(new THREE.RingGeometry(r - 0.12, r, 48), std(edge, 1));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.014;
  g.add(rug, ring);
  return g;
}

/** A low round coffee table with a couple of snacks; origin at the floor. */
function makeCoffeeTable(): THREE.Group {
  const g = new THREE.Group();
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.05, 28), std(0x6b4a32, 0.5));
  top.position.y = 0.4;
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, 0.38, 10), std(0x2b2b30, 0.4, 0.6));
  leg.position.y = 0.19;
  const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), std(0xe8e2d0, 0.5));
  bowl.material.side = THREE.DoubleSide;
  bowl.position.set(-0.12, 0.555, 0.05);
  bowl.rotation.x = Math.PI;
  const popcorn = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 6), std(0xf6e3a1, 0.9));
  popcorn.scale.y = 0.45;
  popcorn.position.set(-0.12, 0.53, 0.05);
  const can1 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 12), std(0xd23b5a, 0.3, 0.6));
  can1.position.set(0.2, 0.485, -0.05);
  const can2 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 12), std(0x3b8bd2, 0.3, 0.6));
  can2.position.set(0.12, 0.485, 0.18);
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.03, 0.12), std(0x1b1b22, 0.5));
  pad.position.set(0.05, 0.44, -0.25);
  pad.rotation.y = 0.4;
  g.add(top, leg, bowl, popcorn, can1, can2, pad);
  return g;
}

/** A small two-seat couch; front faces +z, origin at the floor. */
function makeCouch(color: number): THREE.Group {
  const g = new THREE.Group();
  const m = std(color, 0.95);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.42, 0.8), m);
  seat.position.y = 0.21;
  const back = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.5, 0.22), m);
  back.position.set(0, 0.62, -0.29);
  g.add(seat, back);
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.8), m);
    arm.position.set(s * 0.95, 0.5, 0);
    g.add(arm);
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.62), std(new THREE.Color(color).offsetHSL(0, 0, 0.06).getHex(), 0.95));
    cushion.position.set(s * 0.38, 0.48, 0.06);
    g.add(cushion);
  }
  return g;
}

/** A floor cushion (pouf); origin at the floor. */
function makePouf(color: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.3, 20), std(color, 0.95));
  m.position.y = 0.15;
  return m;
}

/** A standing floor lamp with a warm glow; origin at the floor. */
function makeFloorLamp(): THREE.Group {
  const g = new THREE.Group();
  const metal = std(0x2b2b30, 0.4, 0.7);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.04, 20), metal);
  base.position.y = 0.02;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.5, 8), metal);
  pole.position.y = 0.77;
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, 0.32, 20, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xf2d9b0, emissive: 0xffc27a, emissiveIntensity: 0.6, side: THREE.DoubleSide, roughness: 0.9 }));
  shade.position.y = 1.62;
  const light = new THREE.PointLight(0xffc27a, 5, 5, 2);
  light.position.y = 1.55;
  g.add(base, pole, shade, light);
  return g;
}

/** A neon chat bubble with "LIVE" in it (an original design, not Twitch's logo). */
function makeNeon(): THREE.Mesh {
  const tex = canvasTex(512, 320, (c) => {
    c.clearRect(0, 0, 512, 320);
    c.strokeStyle = '#c69bff'; c.lineWidth = 14; c.lineJoin = 'round';
    c.shadowColor = '#9146ff'; c.shadowBlur = 30;
    c.beginPath();
    c.moveTo(60, 30); c.lineTo(452, 30); c.lineTo(452, 220); c.lineTo(200, 220);
    c.lineTo(120, 290); c.lineTo(130, 220); c.lineTo(60, 220); c.closePath();
    c.stroke(); c.stroke();
    c.fillStyle = '#ffd1f4'; c.shadowColor = '#ff4fb8'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = '900 110px system-ui, sans-serif';
    c.fillText('LIVE', 256, 128); c.fillText('LIVE', 256, 128);
  });
  return new THREE.Mesh(new THREE.PlaneGeometry(2.0, 1.25), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
}

const placeholder = {
  boxArt: () => canvasTex(570, 760, (c) => {
    const grd = c.createLinearGradient(0, 0, 570, 760);
    grd.addColorStop(0, '#2b1d5c'); grd.addColorStop(1, '#0d3b4f');
    c.fillStyle = grd; c.fillRect(0, 0, 570, 760);
    c.fillStyle = 'rgba(255,255,255,0.08)';
    for (let i = 0; i < 12; i++) { c.beginPath(); c.arc(80 + (i * 97) % 450, 120 + (i * 151) % 520, 30 + (i % 4) * 20, 0, Math.PI * 2); c.fill(); }
    c.fillStyle = '#fff'; c.textAlign = 'center';
    c.font = '800 54px system-ui, sans-serif'; c.fillText('NOW', 285, 330); c.fillText('PLAYING', 285, 395);
    c.font = '500 26px system-ui, sans-serif'; c.fillStyle = '#cfc3ff'; c.fillText('category art appears here', 285, 470);
  }),
  banner: () => canvasTex(960, 540, (c) => {
    const grd = c.createLinearGradient(0, 0, 960, 0);
    grd.addColorStop(0, '#3a1a5e'); grd.addColorStop(1, '#5e1a3f');
    c.fillStyle = grd; c.fillRect(0, 0, 960, 540);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '800 64px system-ui, sans-serif';
    c.fillText('CHANNEL BANNER', 480, 280);
    c.font = '500 28px system-ui, sans-serif'; c.fillStyle = '#e6d6ff'; c.fillText("the channel's offline image appears here", 480, 340);
  }),
  profile: () => canvasTex(512, 512, (c) => {
    c.fillStyle = '#4b2a8a'; c.fillRect(0, 0, 512, 512);
    c.fillStyle = '#d9c8ff'; c.beginPath(); c.arc(256, 200, 90, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(256, 450, 170, 140, 0, 0, Math.PI * 2); c.fill();
  }),
};

/** A pendant lamp hanging from the ceiling (the cable is stretched by setCeiling). */
function makePendant(): { group: THREE.Group; setCeiling: (h: number) => void } {
  const g = new THREE.Group();
  const y = 6.4;
  const shade = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.4, 20, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }));
  shade.position.y = y;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffe2b0 }));
  bulb.position.y = y - 0.14;
  const cableGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 6);
  cableGeo.translate(0, 0.5, 0);
  const cable = new THREE.Mesh(cableGeo, std(0x111111, 0.6));
  cable.position.y = y + 0.2;
  const light = new THREE.PointLight(0xffb070, 40, 16, 1.4);
  light.position.y = y - 0.3;
  g.add(shade, bulb, cable, light);
  return { group: g, setCeiling: (h) => { cable.scale.y = Math.max(0.01, h - cable.position.y); } };
}

/** What the audience scoreboards show. */
export interface AudienceInfo {
  viewers: number | null;
  mode: 'live' | 'offline' | 'demo' | 'unknown';
  joined: number;
  chatting: number;
  /** Whether the crowd is drawn, and whether it hit the figure cap. */
  crowdShown: boolean;
  capped: number | null;
}

function drawScoreboard(c: CanvasRenderingContext2D, a: AudienceInfo) {
  const W = 1024, H = 576;
  c.fillStyle = '#07060a'; c.fillRect(0, 0, W, H);
  c.fillStyle = 'rgba(255,255,255,0.025)'; // LED dot texture
  for (let y = 4; y < H; y += 8) for (let x = 4; x < W; x += 8) c.fillRect(x, y, 3, 3);
  c.textAlign = 'center'; c.textBaseline = 'middle';
  const head = a.mode === 'demo' ? 'DEMO VIEWERS' : a.mode === 'offline' ? 'OFFLINE' : 'LIVE VIEWERS';
  c.shadowBlur = 20;
  c.shadowColor = a.mode === 'live' ? '#ff3b5c' : '#9c8cff';
  c.fillStyle = a.mode === 'live' ? '#ff6b80' : '#b9adff';
  c.font = '800 76px system-ui, sans-serif';
  c.fillText(head, W / 2, 120);
  c.shadowColor = '#ffb347'; c.fillStyle = '#ffd27a';
  const big = a.viewers == null ? '—' : a.viewers.toLocaleString();
  fitText(c, big, W - 120, 260, 900);
  c.fillText(big, W / 2, 345);
}

export interface DecorLayout {
  wallX: number;
  /** Ceiling height, for the side lamps' cables. */
  height: number;
  sideEndZ: number;
  /** The door at the top of the centre aisle (stadium), or on the hall's back wall. */
  backDoor: { x: number; y: number; z: number; ry: number };
}

export class Decor {
  readonly group = new THREE.Group();
  private readonly left = new THREE.Group(); // things on/along the left wall (x = -wallX)
  private readonly right = new THREE.Group();
  private readonly backDoor = makeExitDoor();
  private readonly boxArt = new Poster(2.1, 2.8, placeholder.boxArt(), 0x2a2018);
  private readonly banner = new Poster(4.4, 2.475, placeholder.banner(), 0x1a1412);
  private readonly profile = new Poster(2.0, 2.0, placeholder.profile(), 0x9a7b3c, true);
  private readonly marqueeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly gameMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly trophy = makeTrophy();
  private readonly mascot = makeMascotCase();
  private readonly floorItems: { obj: THREE.Object3D; side: -1 | 1; z: [number, number]; box: Box2; hw: number; hd: number }[] = [];
  private names = { display: '', game: '' };
  private readonly boardMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private boardKey = '';
  /** Lamps over the side floors, only when the hall is wide (the stadium exists). */
  private readonly sideLamps = [makePendant(), makePendant(), makePendant(), makePendant()];

  constructor(private colliders: Box2[]) {
    this.group.add(this.left, this.right, this.backDoor);

    // Front wall, left of the screen: the category's box art with a NOW PLAYING plate,
    // mirroring the chat display on the right.
    this.boxArt.group.position.set(-7.4, 4.6, -13.9);
    this.group.add(this.boxArt.group);
    const gamePlate = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 0.42), this.gameMat);
    gamePlate.position.set(-7.4, 2.85, -13.9);
    this.group.add(gamePlate);

    // A lit marquee with the channel's name above the screen.
    const marquee = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.95, 0.16), [
      std(0x15101a), std(0x15101a), std(0x15101a), std(0x15101a), this.marqueeMat, std(0x15101a),
    ]);
    marquee.position.set(0, SCREEN.centerY + SCREEN.height / 2 + 0.95, -13.86);
    this.group.add(marquee);
    for (let i = 0; i < 14; i++) {
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff1c4 }));
      const t = i / 13;
      bulb.position.set(-3.05 + t * 6.1, marquee.position.y + (i % 2 ? 0.42 : -0.42), -13.76);
      this.group.add(bulb);
    }

    // Audience scoreboards on the front wall, either side of the stage.
    for (const x of [-13.6, 13.6]) {
      const board = new THREE.Mesh(new THREE.BoxGeometry(5.6, 3.15, 0.2), [
        std(0x111014), std(0x111014), std(0x111014), std(0x111014), this.boardMat, std(0x111014),
      ]);
      board.position.set(x, 5.3, -13.85);
      const trim = new THREE.Mesh(new THREE.BoxGeometry(5.9, 3.45, 0.12), std(0x2b2b30, 0.4, 0.7));
      trim.position.set(x, 5.3, -13.93);
      const glow = new THREE.PointLight(0xffc26b, 6, 6, 2);
      glow.position.set(x, 5.3, -12.6);
      this.group.add(trim, board, glow);
    }
    this.setAudience({ viewers: null, mode: 'unknown', joined: 0, chatting: 0, crowdShown: true, capped: null });

    // Left wall: the channel banner, a side exit, and the neon sign above it.
    this.banner.group.position.set(0, 4.7, -11.3);
    this.banner.group.rotation.y = Math.PI / 2;
    const leftDoor = makeExitDoor();
    leftDoor.position.set(0, 0, -7.5);
    leftDoor.rotation.y = Math.PI / 2;
    const neon = makeNeon();
    neon.position.set(0.05, 4.4, -7.5);
    neon.rotation.y = Math.PI / 2;
    this.left.add(this.banner.group, leftDoor, neon);

    // Right wall: a side exit with the profile picture above it.
    const rightDoor = makeExitDoor();
    rightDoor.position.set(0, 0, -7.5);
    rightDoor.rotation.y = -Math.PI / 2;
    this.profile.group.position.set(0, 4.5, -7.5);
    this.profile.group.rotation.y = -Math.PI / 2;
    this.right.add(rightDoor, this.profile.group);

    // The memorabilia corners, along the side walls.
    const add = (obj: THREE.Object3D, side: -1 | 1, z: [number, number], hw: number, hd: number) => {
      obj.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2; // face into the room
      this.group.add(obj);
      const box = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
      this.colliders.push(box);
      this.floorItems.push({ obj, side, z, box, hw, hd });
    };
    // [z when the hall is a plain room, z when it has grown for the stadium]
    add(makeArcade(0.78, 'STAR HOPPER'), -1, [-4.6, -12.9], 0.4, 0.4);
    add(makeArcade(0.08, 'PIXEL DASH'), -1, [-3.6, -11.9], 0.4, 0.4);
    add(this.trophy.group, -1, [-2.3, -10.6], 0.3, 0.3);
    add(makePlant(), -1, [-1.2, -9.4], 0.3, 0.3);
    add(this.mascot, 1, [-4.2, -12.8], 0.4, 0.4);
    add(makeBeanBag(0x6d3bd1), 1, [-2.9, -11.6], 0.4, 0.4);
    add(makeBeanBag(0x2f8f83), 1, [-1.9, -10.6], 0.4, 0.4);
    add(makePlant(), 1, [-0.9, -9.4], 0.3, 0.3);
    this.sideLamps.forEach((l, i) => {
      l.group.position.set(i % 2 ? 4.5 : 4.5, 0, i < 2 ? -11 : -7.5);
      (i % 2 ? this.right : this.left).add(l.group);
    });
    this.trophy.setLabel('TOP CHATTER');
    this.buildLounge();
    this.setNames('', '');
  }

  /**
   * The hangout space between the stage and the crowd: rugs, beanbags, couches, poufs,
   * coffee tables and floor lamps, either side of the centre aisle (kept clear).
   */
  private buildLounge() {
    const solid = (x: number, z: number, hx: number, hz: number) =>
      this.colliders.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz });
    const put = (o: THREE.Object3D, x: number, z: number, ry = 0) => {
      o.position.x = x; o.position.z = z; o.rotation.y = ry;
      this.group.add(o);
      return o;
    };
    for (const sgn of [-1, 1]) {
      const cx = sgn * 3.1;
      put(makeRug(1.75, sgn < 0 ? 0x3b2a5c : 0x24524c, 0xe0c58f), cx, -7.0);
      put(makeCoffeeTable(), cx, -7.1);
      solid(cx, -7.1, 0.5, 0.5);
      // Beanbags around the table, turned toward the stage.
      const bags: [number, number, number][] = [[-1.05, 0.55, 0x6d3bd1], [1.05, 0.5, 0xd1813b], [0.1, 1.25, 0x2f8f83]];
      for (const [dx, dz, col] of bags) {
        const b = put(makeBeanBag(col), cx + sgn * dx, -7.1 + dz);
        b.position.y = 0.26;
        solid(cx + sgn * dx, -7.1 + dz, 0.4, 0.4);
      }
      put(makePouf(sgn < 0 ? 0xc94f7c : 0x4f7cc9), cx + sgn * 1.2, -8.3);
      solid(cx + sgn * 1.2, -8.3, 0.33, 0.33);
      // A couch out to the side, angled at the screen.
      const couchX = sgn * 6.0, couchZ = -8.0;
      put(makeCouch(sgn < 0 ? 0x5a2e3a : 0x2e3a5a), couchX, couchZ, Math.atan2(-couchX, -14 - couchZ)); // facing the screen
      solid(couchX, couchZ, 0.9, 0.9);
      put(makeFloorLamp(), sgn * 7.6, -8.6);
      solid(sgn * 7.6, -8.6, 0.2, 0.2);
      put(makePlant(), sgn * 4.9, -8.7);
      solid(sgn * 4.9, -8.7, 0.3, 0.3);
    }
  }

  /** Follow the walls (the hall is wider when the stadium exists). */
  layout(l: DecorLayout) {
    this.left.position.x = -l.wallX + 0.05;
    this.right.position.x = l.wallX - 0.05;
    this.backDoor.position.set(l.backDoor.x, l.backDoor.y, l.backDoor.z);
    this.backDoor.rotation.y = l.backDoor.ry;
    const grown = l.sideEndZ < 0;
    this.sideLamps.forEach((lamp, i) => {
      lamp.group.visible = grown;
      lamp.group.position.x = i % 2 ? -4.5 : 4.5; // in from the wall
      lamp.setCeiling(l.height);
    });
    for (const it of this.floorItems) {
      const x = it.side * (l.wallX - 0.6);
      const z = it.z[grown ? 1 : 0];
      it.obj.position.set(x, 0, z);
      Object.assign(it.box, { minX: x - it.hd, maxX: x + it.hd, minZ: z - it.hw, maxZ: z + it.hw });
    }
  }

  setImages(i: { boxArt?: string | null; banner?: string | null; profile?: string | null }) {
    if ('boxArt' in i) this.boxArt.setImage(i.boxArt);
    if ('banner' in i) this.banner.setImage(i.banner);
    if ('profile' in i) this.profile.setImage(i.profile);
  }

  setNames(display: string, game: string) {
    if (display === this.names.display && game === this.names.game && this.marqueeMat.map) return;
    this.names = { display, game };
    this.marqueeMat.map?.dispose();
    this.marqueeMat.map = canvasTex(1024, 152, (c) => {
      c.fillStyle = '#1b0f26'; c.fillRect(0, 0, 1024, 152);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = '#ffe9b8'; c.shadowColor = '#ffb347'; c.shadowBlur = 22;
      const t = display ? display.toUpperCase() : 'TTV_SPACE';
      fitText(c, t, 940, 96, 900);
      c.fillText(t, 512, 80);
    });
    this.marqueeMat.needsUpdate = true;
    this.gameMat.map?.dispose();
    this.gameMat.map = canvasTex(560, 102, (c) => {
      c.fillStyle = '#0f0b14'; c.fillRect(0, 0, 560, 102);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = '#9c8cff'; c.font = '700 22px system-ui, sans-serif'; c.fillText('NOW PLAYING', 280, 26);
      c.fillStyle = '#fff'; const g = game || '—'; fitText(c, g, 520, 40, 800); c.fillText(g, 280, 68);
    });
    this.gameMat.needsUpdate = true;
  }

  setAudience(a: AudienceInfo) {
    const key = JSON.stringify(a);
    if (key === this.boardKey) return;
    this.boardKey = key;
    this.boardMat.map?.dispose();
    this.boardMat.map = canvasTex(1024, 576, (c) => drawScoreboard(c, a));
    this.boardMat.needsUpdate = true;
  }

  update(dt: number) {
    (this.mascot.userData.spin as THREE.Object3D).rotation.y += dt * 0.6;
  }
}
