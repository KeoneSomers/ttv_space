import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BASE_ROOM, SCREEN, STAGE, type RoomShape } from './hall';

/**
 * The audience: one fictional figure per Twitch viewer, in arcs centred on the stage
 * screen. The first rows stand on the hall floor and fill the whole semicircle in front
 * of the stage; past those, rows climb a grandstand, each raised above the one in front,
 * so people at the back can still see. It grows (more tiers, a taller room) as the count
 * rises and shrinks as it falls.
 *
 * Every figure has a little random offset, size and turn (no grid lines), sways gently
 * and now and then jumps. The motion runs in the vertex shader, so tens of thousands of
 * figures stay one cheap draw call.
 *
 * Spots are numbered in fill order (front row first, centre-out). The first HALL_SEATS
 * spots double as the hall's seats: people who join and chatters stand there as named
 * avatars, and the fictional figure in that spot steps aside (see setOccupied).
 */
export const STADIUM = {
  centerZ: SCREEN.z - 0.15,
  floorR0: 10, // first floor row: leaves an open hangout space in front of the stage
  r0: 21, // first raised tier
  rowDepth: 0.95,
  rise: 0.42, // tier height step (below the 0.5 m you can walk up)
  baseH: 0.3, // height of the first tier
  span: THREE.MathUtils.degToRad(66), // half-angle of each arc
  seatW: 0.72,
  aisle: 0.8, // half-width of the centre aisle (kept clear so you can walk up)
  stageClear: STAGE.maxZ + 0.8, // no floor spots this close to the stage
  /** Hard cap on figures drawn, for very large channels. */
  maxFigures: 120_000,
};
/**
 * The raised tiers come in theatre-style sections: SECTION_ROWS rows of people, then a
 * walkway landing, then the next section starts SECTION_JUMP higher behind a parapet.
 */
const SECTION_ROWS = 5;
const SECTION_JUMP = 0.9;
const SECTION = SECTION_ROWS + 1;
const isLanding = (tier: number) => tier % SECTION === SECTION_ROWS;
const FLOOR_ROWS = Math.floor((STADIUM.r0 - STADIUM.floorR0) / STADIUM.rowDepth);
const BODY_R = 0.27, BODY_L = 0.55; // the same capsule as the named avatars
const BODY_Y = BODY_R + BODY_L / 2;

export interface Spot { x: number; z: number; h: number }
interface RowInfo { r: number; h: number; spots: Spot[] }

/** Deterministic pseudo-random in [0, 1) per integer. */
function rand(i: number, salt = 0) {
  let h = (i * 374761393 + salt * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class Stadium {
  readonly group = new THREE.Group();
  private rows: RowInfo[] = [];
  private tiers: THREE.Mesh | null = null;
  private walls: THREE.Mesh | null = null;
  /** Lit landmarks that repeat at fixed spacing, so the arena's size stays readable. */
  private fixtures = new THREE.Group();
  private people: THREE.InstancedMesh | null = null;
  private seeds: THREE.InstancedBufferAttribute | null = null;
  private capacity = 0;
  /** Spots holding a figure: [0, count). */
  count = 0;
  private visible = true;
  private builtTiers = -1;
  private occupied = new Set<number>();
  private readonly time = { value: 0 };
  private readonly bodyGeo = new THREE.CapsuleGeometry(BODY_R, BODY_L, 2, 8);
  private readonly bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  private readonly tierMat = new THREE.MeshStandardMaterial({ color: 0x3a2430, roughness: 0.95, side: THREE.DoubleSide });
  private readonly wallMat = new THREE.MeshStandardMaterial({ color: 0x3a3148, emissive: 0x120e18, roughness: 0.95, side: THREE.DoubleSide });
  /** Called with the room shape needed whenever the number of tiers changes. */
  onResize: (shape: RoomShape) => void = () => {};

  constructor() {
    const time = this.time;
    this.bodyMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nattribute float aSeed;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          {
            float ph = uTime * (0.7 + fract(aSeed * 7.13) * 0.6) + aSeed * 6.2831;
            float up = transformed.y + ${BODY_Y.toFixed(3)}; // 0 at the feet
            transformed.y *= 1.0 + 0.025 * sin(ph * 1.6);          // breathing
            transformed.x += 0.045 * sin(ph) * up;                 // sway from the feet
            transformed.z += 0.02 * sin(ph * 0.7 + 1.3) * up;
            // About a third of the crowd hops now and then (each on its own clock).
            float cyc = fract(uTime * (0.07 + fract(aSeed * 3.7) * 0.06) + aSeed * 13.7);
            float jt = cyc / 0.03;
            if (jt < 1.0 && fract(aSeed * 91.7) < 0.35) transformed.y += 1.4 * jt * (1.0 - jt);
          }`);
    };
  }

  /** Row k: floor rows first (height 0), then the raised tiers. */
  private row(k: number): RowInfo {
    while (this.rows.length <= k) {
      const i = this.rows.length;
      const floor = i < FLOOR_ROWS;
      const r = floor ? STADIUM.floorR0 + i * STADIUM.rowDepth : STADIUM.r0 + (i - FLOOR_ROWS) * STADIUM.rowDepth;
      const t = i - FLOOR_ROWS;
      const h = floor ? 0 : STADIUM.baseH + t * STADIUM.rise + Math.floor(t / SECTION) * SECTION_JUMP;
      const landing = !floor && isLanding(t);
      const n = Math.floor((2 * STADIUM.span * r) / STADIUM.seatW);
      const shift = rand(i, 1) - 0.5; // stagger rows so no radial lines line up
      const spots: (Spot & { a: number })[] = [];
      for (let j = 0; j < n; j++) {
        const a = -STADIUM.span + ((j + 0.5 + shift * 0.9) / n) * 2 * STADIUM.span;
        if (Math.abs(a) > STADIUM.span) continue;
        const x = r * Math.sin(a), z = STADIUM.centerZ + r * Math.cos(a);
        if (Math.abs(x) < STADIUM.aisle) continue;
        if (floor && z < STADIUM.stageClear) continue;
        if (landing) continue; // walkways stay clear
        spots.push({ x, z, h, a });
      }
      spots.sort((p, q) => Math.abs(p.a) - Math.abs(q.a));
      this.rows.push({ r, h, spots });
    }
    return this.rows[k];
  }

  /** Spot n in fill order. */
  spot(n: number): Spot {
    let k = 0;
    while (n >= this.row(k).spots.length) n -= this.row(k++).spots.length;
    return this.row(k).spots[n];
  }

  /** Rows needed to hold n figures. */
  private rowsFor(n: number): number {
    let rows = 0, held = 0;
    while (held < n) held += this.row(rows++).spots.length;
    return rows;
  }

  setCount(n: number) {
    n = Math.max(0, Math.min(STADIUM.maxFigures, Math.floor(n)));
    const tiers = Math.max(0, this.rowsFor(n) - FLOOR_ROWS);
    if (tiers !== this.builtTiers) this.buildTiers(tiers);
    if (n > this.capacity) this.allocate(Math.ceil(n * 1.25) + 64);
    if (this.people) {
      if (n > this.count) this.place(this.count, n);
      this.people.count = n;
      this.people.visible = this.visible && n > 0;
    }
    this.count = n;
  }

  setVisible(on: boolean) {
    this.visible = on;
    if (this.people) this.people.visible = on && this.count > 0;
  }

  /** Spots taken by named avatars: their fictional figure steps aside. */
  setOccupied(spots: Iterable<number>) {
    const next = new Set(spots);
    const changed = [...next].filter((s) => !this.occupied.has(s)).concat([...this.occupied].filter((s) => !next.has(s)));
    this.occupied = next;
    for (const s of changed) if (s < this.capacity) this.place(s, s + 1);
  }

  /** Fictional figures actually shown (spots in use minus those taken by named avatars). */
  get shown(): number {
    if (!this.visible) return 0;
    let n = this.count;
    for (const s of this.occupied) if (s < this.count) n--;
    return n;
  }

  update(t: number) {
    this.time.value = t / 1000;
  }

  private allocate(cap: number) {
    const old = this.people;
    const geo = this.bodyGeo.clone();
    this.seeds = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    geo.setAttribute('aSeed', this.seeds);
    this.people = new THREE.InstancedMesh(geo, this.bodyMat, cap);
    this.people.setColorAt(0, new THREE.Color());
    this.people.frustumCulled = false;
    this.capacity = cap;
    this.group.add(this.people);
    if (old) { old.removeFromParent(); old.geometry.dispose(); old.dispose(); }
    this.place(0, Math.min(cap, Math.max(this.count, 0)));
  }

  /** Write matrices, colours and seeds for spots [from, to). */
  private place(from: number, to: number) {
    if (!this.people || !this.seeds) return;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    let k = 0, idx = 0;
    while (idx + this.row(k).spots.length <= from) idx += this.row(k++).spots.length;
    for (let i = from; i < to; i++) {
      let info = this.row(k);
      while (i - idx >= info.spots.length) { idx += info.spots.length; info = this.row(++k); }
      const spot = info.spots[i - idx];
      if (this.occupied.has(i)) {
        m.makeScale(0, 0, 0);
      } else {
        const sc = this.pose(i, spot, p);
        q.setFromAxisAngle(up, (rand(i, 5) - 0.5) * 1.2);
        s.set(0.92 + rand(i, 6) * 0.16, sc, 0.92 + rand(i, 6) * 0.16);
        m.compose(p, q, s);
      }
      this.people.setMatrixAt(i, m);
      this.people.setColorAt(i, this.colorOf(i, c));
      this.seeds.setX(i, rand(i, 10) * 100);
    }
    this.people.instanceMatrix.needsUpdate = true;
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.seeds.needsUpdate = true;
  }

  /** Body centre of figure i (with its random offset) into out; returns its height scale. */
  private pose(i: number, spot: Spot, out: THREE.Vector3): number {
    const sc = 0.88 + rand(i, 2) * 0.22;
    out.set(spot.x + (rand(i, 3) - 0.5) * 0.24, spot.h + BODY_Y * sc, spot.z + (rand(i, 4) - 0.5) * 0.22);
    return sc;
  }

  /** Clearly fictional: unnamed, in muted low-saturation tones. Lit up while chatting. */
  private colorOf(i: number, c: THREE.Color): THREE.Color {
    if (this.lit.has(i)) return c.setHSL(0.52, 0.75, 0.68);
    return c.setHSL(rand(i, 7), 0.16 + rand(i, 8) * 0.08, 0.36 + rand(i, 9) * 0.22);
  }

  private lit = new Set<number>();

  /** The top of figure i's head (where a chat bubble goes). */
  headOf(i: number): THREE.Vector3 {
    const p = new THREE.Vector3();
    const sc = this.pose(i, this.spot(i), p);
    p.y += (BODY_R + BODY_L / 2) * sc;
    return p;
  }

  /** Light figure i up (a chatter's message is showing over it) or back to normal. */
  highlight(i: number, on: boolean) {
    if (on === this.lit.has(i)) return;
    if (on) this.lit.add(i); else this.lit.delete(i);
    if (this.people && i < this.capacity) {
      this.people.setColorAt(i, this.colorOf(i, new THREE.Color()));
      this.people.instanceColor!.needsUpdate = true;
    }
  }

  private get start() { return STADIUM.r0 - STADIUM.rowDepth / 2; }
  private get backR() { return this.start + Math.max(0, this.builtTiers) * STADIUM.rowDepth; }
  /** Ceiling height: headroom above the top tier (never below the original hall). */
  private get height() {
    return Math.max(BASE_ROOM.height, this.builtTiers > 0 ? this.row(FLOOR_ROWS + this.builtTiers - 1).h + 5 : 0);
  }

  private buildTiers(tiers: number) {
    this.builtTiers = tiers;
    if (this.tiers) { this.tiers.removeFromParent(); this.tiers.geometry.dispose(); this.tiers = null; }
    const segs = 48;
    if (tiers > 0) {
      const parts: THREE.BufferGeometry[] = [];
      for (let t = 0; t < tiers; t++) {
        const { r, h } = this.row(FLOOR_ROWS + t);
        const inner = r - STADIUM.rowDepth / 2, outer = r + STADIUM.rowDepth / 2;
        const tread = new THREE.RingGeometry(inner, outer, segs, 1, -Math.PI / 2 - STADIUM.span, 2 * STADIUM.span);
        tread.rotateX(-Math.PI / 2);
        tread.translate(0, h, STADIUM.centerZ);
        parts.push(tread.toNonIndexed());
        const prevH = t === 0 ? 0 : this.row(FLOOR_ROWS + t - 1).h;
        const riser = new THREE.CylinderGeometry(inner, inner, h - prevH, segs, 1, true, -STADIUM.span, 2 * STADIUM.span);
        riser.translate(0, (h + prevH) / 2, STADIUM.centerZ);
        parts.push(riser.toNonIndexed());
        // Aisle stairs across each landing, up to the next (raised) section.
        if (isLanding(t) && t + 1 < tiers) {
          const nextH = this.row(FLOOR_ROWS + t + 1).h;
          for (let n = 1; n <= 3; n++) {
            const top = h + (n * (nextH - h)) / 4;
            const stair = new THREE.BoxGeometry(2 * STADIUM.aisle, top - h, STADIUM.rowDepth / 4);
            stair.translate(0, (h + top) / 2, STADIUM.centerZ + inner + (n + 0.5) * (STADIUM.rowDepth / 4));
            parts.push(stair.toNonIndexed());
          }
        }
      }
      const geo = mergeGeometries(parts.map((g) => { g.deleteAttribute('uv'); return g; }));
      parts.forEach((g) => g.dispose());
      this.tiers = new THREE.Mesh(geo, this.tierMat);
      this.group.add(this.tiers);
    }
    // Walls from floor to ceiling around the audience: the curved back wall, and an end
    // wall on each side of the tiers, so nobody sees (or walks) under or behind them.
    if (this.walls) { this.walls.removeFromParent(); this.walls.geometry.dispose(); }
    const H = this.height, backR = this.backR, start = this.start;
    const back = new THREE.CylinderGeometry(backR, backR, H, 64, 1, true, -STADIUM.span, 2 * STADIUM.span);
    back.translate(0, H / 2, STADIUM.centerZ);
    const parts = [back.toNonIndexed()];
    if (backR > start) {
      for (const sgn of [-1, 1]) {
        const a = sgn * STADIUM.span, len = backR - start, mid = (start + backR) / 2;
        const end = new THREE.PlaneGeometry(len, H);
        end.rotateY(a - Math.PI / 2);
        end.translate(mid * Math.sin(a), H / 2, STADIUM.centerZ + mid * Math.cos(a));
        parts.push(end.toNonIndexed());
      }
    }
    this.walls = new THREE.Mesh(mergeGeometries(parts.map((g) => { g.deleteAttribute('uv'); return g; })), this.wallMat);
    parts.forEach((g) => g.dispose());
    this.group.add(this.walls);
    this.buildFixtures(tiers);
    this.onResize(this.shape());
  }

  /**
   * Scale cues that repeat at fixed real-world spacing however big the arena gets:
   * pilasters and wall lamps (with soft light pools) on the back and end walls, ceiling
   * beams and a grid of downlights, step lights up the aisle and a glowing band on every
   * fifth tier. All instanced or merged, so a huge arena costs a handful of draw calls.
   */
  private buildFixtures(tiers: number) {
    this.fixtures.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.fixtures.removeFromParent();
    this.fixtures = new THREE.Group();
    const sh = this.shape();
    const H = sh.height, backR = this.backR, start = this.start, cz = STADIUM.centerZ;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    type Mount = { x: number; y: number; z: number; ry: number };
    const lamps: Mount[] = [];
    const pilasters: Mount[] = [];
    const LAMP_DY = 6, ARC_DX = 9;

    // Back wall: pilasters every ~9 m of arc, a lamp between each pair on every level.
    // An odd count keeps a pilaster off the centre line, where the exit door is.
    const nCols = Math.max(3, Math.round((2 * STADIUM.span * backR) / ARC_DX)) | 1;
    for (let k = 0; k <= nCols; k++) {
      const a = -STADIUM.span + (k / nCols) * 2 * STADIUM.span;
      const r = backR - 0.16;
      pilasters.push({ x: r * Math.sin(a), y: 0, z: cz + r * Math.cos(a), ry: a + Math.PI });
      if (k === nCols) continue;
      const am = a + STADIUM.span / nCols;
      const floorY = tiers > 0 ? this.row(FLOOR_ROWS + tiers - 1).h : 0;
      for (let y = floorY + 3.2; y < H - 1.5; y += LAMP_DY) {
        const rr = backR - 0.08;
        lamps.push({ x: rr * Math.sin(am), y, z: cz + rr * Math.cos(am), ry: am + Math.PI });
      }
    }
    // End walls (only when there are tiers): along each wall, lamps above the tier height there.
    if (backR > start + 1) {
      for (const sgn of [-1, 1]) {
        const a = sgn * STADIUM.span;
        const ry = Math.atan2(-sgn * Math.cos(a), sgn * Math.sin(a));
        const len = backR - start;
        const n = Math.max(1, Math.round(len / ARC_DX));
        for (let k = 0; k <= n; k++) {
          const r = start + (k / n) * len;
          const off = 0.16;
          const px = r * Math.sin(a) - sgn * Math.cos(a) * off, pz = cz + r * Math.cos(a) + sgn * Math.sin(a) * off;
          pilasters.push({ x: px, y: 0, z: pz, ry });
          if (k === n) continue;
          const rm = r + len / n / 2;
          const ground = this.row(FLOOR_ROWS + Math.min(tiers - 1, Math.floor((rm - start) / STADIUM.rowDepth))).h;
          for (let y = ground + 3.2; y < H - 1.5; y += LAMP_DY) {
            const o = 0.08;
            lamps.push({ x: rm * Math.sin(a) - sgn * Math.cos(a) * o, y, z: cz + rm * Math.cos(a) + sgn * Math.sin(a) * o, ry });
          }
        }
      }
    }
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, list: Mount[], dy = 0) => {
      const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
      list.forEach((t, i) => {
        q.setFromAxisAngle(up, t.ry);
        m.compose(pos.set(t.x, t.y + dy, t.z), q, one);
        mesh.setMatrixAt(i, m);
      });
      mesh.count = list.length;
      mesh.frustumCulled = false;
      this.fixtures.add(mesh);
      return mesh;
    };
    const pilGeo = new THREE.BoxGeometry(0.9, H, 0.32);
    pilGeo.translate(0, H / 2, 0);
    inst(pilGeo, this.pilasterMat, pilasters);
    inst(new THREE.BoxGeometry(0.55, 0.3, 0.14), this.lampMat, lamps);
    const pool = new THREE.PlaneGeometry(6, 6);
    pool.translate(0, 0, 0.09);
    inst(pool, this.poolMat, lamps);

    // Glowing lines around the back wall: a cornice under the ceiling, and a faint band
    // at each lamp level, so you can count the storeys of the wall.
    {
      const rings: THREE.BufferGeometry[] = [];
      const ring = (y: number, hgt: number) => {
        const g = new THREE.CylinderGeometry(backR - 0.05, backR - 0.05, hgt, 128, 1, true, -STADIUM.span, 2 * STADIUM.span);
        g.translate(0, y, cz);
        rings.push(g);
      };
      const floorY = tiers > 0 ? this.row(FLOOR_ROWS + tiers - 1).h : 0;
      for (let y = floorY + 3.2 + LAMP_DY / 2; y < H - 2; y += LAMP_DY) ring(y, 0.06);
      if (rings.length) {
        const g = mergeGeometries(rings);
        rings.forEach((r) => r.dispose());
        this.fixtures.add(new THREE.Mesh(g, this.bandMat));
      }
      const cornice = new THREE.CylinderGeometry(backR - 0.06, backR - 0.06, 0.14, 128, 1, true, -STADIUM.span, 2 * STADIUM.span);
      cornice.translate(0, H - 0.5, cz);
      this.fixtures.add(new THREE.Mesh(cornice, this.lampMat));
    }

    // Ceiling: beams across the arena every 12 m and a 7 m grid of downlights.
    const inside = (x: number, z: number, pad: number) => {
      const r = Math.hypot(x, z - cz), a = Math.atan2(x, z - cz);
      if (r < backR - pad && Math.abs(a) < STADIUM.span - pad / Math.max(r, 1)) return true;
      return Math.abs(x) < sh.wallX - pad && z < sh.sideEndZ && z > -14 + pad;
    };
    const lights: Mount[] = [];
    for (let z = -10; z < sh.maxZ; z += 7) {
      for (let x = -Math.floor(sh.maxX / 7) * 7; x <= sh.maxX; x += 7) {
        if (inside(x, z, 1.5)) lights.push({ x, y: H - 0.04, z, ry: 0 });
      }
    }
    const disc = new THREE.CircleGeometry(0.32, 16);
    disc.rotateX(Math.PI / 2);
    inst(disc, this.lampMat, lights);
    const halo = new THREE.CircleGeometry(1.4, 24);
    halo.rotateX(Math.PI / 2);
    halo.translate(0, -0.01, 0);
    inst(halo, this.poolMat, lights);
    const beams: THREE.BufferGeometry[] = [];
    for (let z = -2; z < sh.maxZ; z += 12) {
      const b = new THREE.BoxGeometry(2 * sh.maxX, 0.6, 0.5);
      b.translate(0, H - 0.3, z);
      beams.push(b);
    }
    if (beams.length) {
      const g = mergeGeometries(beams);
      beams.forEach((b) => b.dispose());
      this.fixtures.add(new THREE.Mesh(g, this.pilasterMat));
    }

    // Stands: step lights each side of the aisle on every riser, a band on every 5th tier.
    const steps: Mount[] = [];
    const bands: THREE.BufferGeometry[] = [];
    for (let t = 0; t < tiers; t++) {
      const { r, h } = this.row(FLOOR_ROWS + t);
      const inner = r - STADIUM.rowDepth / 2 - 0.01;
      for (const sx of [-1, 1]) {
        const a = Math.asin((sx * (STADIUM.aisle + 0.05)) / inner);
        steps.push({ x: inner * Math.sin(a), y: h - 0.09, z: cz + inner * Math.cos(a), ry: a + Math.PI });
      }
      if (t > 0 && t % SECTION === 0) { // the parapet at the front of each raised section
        const band = new THREE.CylinderGeometry(inner, inner, 0.035, 96, 1, true, -STADIUM.span, 2 * STADIUM.span);
        band.translate(0, h - 0.03, cz);
        bands.push(band);
      }
    }
    inst(new THREE.BoxGeometry(0.16, 0.05, 0.02), this.stepMat, steps);
    if (bands.length) {
      const g = mergeGeometries(bands);
      bands.forEach((b) => b.dispose());
      this.fixtures.add(new THREE.Mesh(g, this.bandMat));
    }
    this.group.add(this.fixtures);
  }

  private readonly pilasterMat = new THREE.MeshStandardMaterial({ color: 0x3b3046, roughness: 0.8 });
  private readonly lampMat = new THREE.MeshBasicMaterial({ color: 0xffe0b0, fog: false });
  private readonly stepMat = new THREE.MeshBasicMaterial({ color: 0x9fd8ff, fog: false });
  private readonly bandMat = new THREE.MeshBasicMaterial({ color: 0x7a5ab8, side: THREE.DoubleSide });
  private readonly poolMat = new THREE.MeshBasicMaterial({
    map: glowTexture(), color: 0xffb870, transparent: true, opacity: 0.85,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });

  /** The arena around the audience. */
  shape(): RoomShape {
    if (this.builtTiers < 0) this.buildTiers(0);
    const backR = this.backR, start = this.start;
    return {
      wallX: start * Math.sin(STADIUM.span),
      sideEndZ: STADIUM.centerZ + start * Math.cos(STADIUM.span),
      maxX: backR * Math.sin(STADIUM.span) + 0.5,
      maxZ: STADIUM.centerZ + backR + 0.5,
      height: this.height,
      backWall: false,
    };
  }

  /** The exit in the back wall at the top of the centre aisle. */
  door(): { x: number; y: number; z: number; ry: number } {
    const y = this.builtTiers > 0 ? this.row(FLOOR_ROWS + this.builtTiers - 1).h : 0;
    return { x: 0, y, z: STADIUM.centerZ + this.backR - 0.02, ry: Math.PI };
  }

  /**
   * Ground on the tiers: the tier height, 99 (a wall) beside or behind them, and null in
   * front of them, where the hall decides.
   */
  groundAt(x: number, z: number): number | null {
    const dz = z - STADIUM.centerZ;
    const r = Math.hypot(x, dz);
    if (r < this.start) return null;
    const a = Math.atan2(x, dz);
    const margin = 0.3;
    if (Math.abs(a) > STADIUM.span - margin / r || r > this.backR - margin) return 99;
    const t = Math.floor((r - this.start) / STADIUM.rowDepth);
    const h = this.row(FLOOR_ROWS + t).h;
    // In the aisle, a landing has stairs up to the next section (each step under 0.5 m).
    if (isLanding(t) && t + 1 < this.builtTiers && Math.abs(x) < STADIUM.aisle) {
      const f = (r - this.start) / STADIUM.rowDepth - t;
      const n = Math.min(3, Math.floor(f * 4));
      return h + (n * (this.row(FLOOR_ROWS + t + 1).h - h)) / 4;
    }
    return h;
  }
}

/** A soft radial glow, for the light pools around lamps. */
function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.35)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
