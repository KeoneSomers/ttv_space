import * as THREE from 'three';

export interface Box2 { minX: number; maxX: number; minZ: number; maxZ: number }

/** The hall's bounds. The stadium behind the seats can grow it (see Hall.resize). */
export const ROOM = { minX: -10, maxX: 10, minZ: -14, maxZ: 14, height: 9 };
export const BASE_ROOM = { ...ROOM };
export const SCREEN = { width: 9, height: 9 * 9 / 16, z: -13.85, centerY: 1 + 0.45 + (9 * 9 / 16) / 2 };
export const STAGE = { minX: -9, maxX: 9, minZ: -14, maxZ: -9, height: 1 };
export const EYE = 1.65;
export const START = new THREE.Vector3(0, EYE, 9);
/** Chat display: on the stage wall, right of the screen, angled toward the middle of the room. */
export const CHAT_DISPLAY = { width: 5, height: SCREEN.height, x: 7.3, z: -12.95, yaw: -0.45 };


/**
 * The room: straight side walls at ±wallX from the stage wall to sideEndZ, then (when the
 * stadium exists) its own end and back walls. Floor and ceiling cover ±maxX, up to maxZ.
 */
export interface RoomShape { wallX: number; sideEndZ: number; maxX: number; maxZ: number; height: number; backWall: boolean }

export interface Hall {
  group: THREE.Group;
  colliders: Box2[];
  /** The hall's HALL_SEATS seats: spots in the audience (feet positions), set by main.ts. */
  seats: THREE.Vector3[];
  screenCorners: THREE.Vector3[]; // TL, TR, BR, BL in world space
  screenNormal: THREE.Vector3;
  chatWall: THREE.Mesh;
  screenMesh: THREE.Mesh;
  /** Placeholder picture shown when no player is visible. */
  screenPlaceholder: THREE.Material;
  /**
   * Writes fully transparent pixels (and depth) so the DOM player behind the
   * click-through WebGL canvas shows through exactly where the screen is visible,
   * while anything in front of the screen (speakers, people) still covers it.
   */
  screenHole: THREE.Material;
  speakers: THREE.Object3D[];
  /** Grow or shrink the room (never below the original hall). See RoomShape. */
  resize(shape: RoomShape): void;
  /** Floor height at a point: the stage, the stadium tiers, and 99 for walls you can't pass. */
  groundAt(x: number, z: number): number;
  /** The stadium's ground: a height, or null where it has no say (in front of the stands). */
  extraGround: ((x: number, z: number) => number | null) | null;
  /** Half-width of the room's straight side walls (the part in front of the stands). */
  wallX: number;
  /** Where the straight side walls end (the stands' end walls take over from there). */
  sideEndZ: number;
}

function mat(color: number, rough = 0.85, metal = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
}

function labelTexture(lines: string[], w = 1024, h = 576, bg = '#0b0b12'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#9146ff';
  g.textAlign = 'center';
  g.font = 'bold 64px system-ui, sans-serif';
  g.fillText(lines[0], w / 2, h / 2 - 20);
  g.fillStyle = '#c9c9d6';
  g.font = '30px system-ui, sans-serif';
  lines.slice(1).forEach((l, i) => g.fillText(l, w / 2, h / 2 + 40 + i * 40));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildHall(): Hall {
  const group = new THREE.Group();
  const colliders: Box2[] = [];

  // Floor, ceiling and walls are unit planes scaled by resize(), so the hall can grow.
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat(0x4a2c2a, 0.95));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);
  // Aisle runner
  // (the centre aisle, from the stage up to the first tier)
  const runner = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 14.8), mat(0x6b2d33, 0.9));
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.005, -1.2);
  group.add(runner);

  // A faint glow keeps the ceiling and walls readable as surfaces even when the arena
  // grows huge and the lights are far away.
  const ceilMat = mat(0x2a2433, 1);
  ceilMat.emissive.setHex(0x1a1424);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  group.add(ceil);

  // Walls (wood panelling lower, dark fabric upper)
  const wallMat = mat(0x3a3148, 0.95);
  wallMat.emissive.setHex(0x120e18);
  const panelMat = mat(0x5a3b28, 0.7);
  const walls: { wall: THREE.Mesh; panel: THREE.Mesh }[] = [];
  for (let i = 0; i < 4; i++) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), wallMat);
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1.2), panelMat);
    group.add(wall, panel);
    walls.push({ wall, panel });
  }
  const hangers: THREE.Mesh[] = [];
  const resize = (sh: RoomShape) => {
    ROOM.maxX = Math.max(BASE_ROOM.maxX, sh.maxX);
    ROOM.minX = -ROOM.maxX;
    ROOM.maxZ = Math.max(BASE_ROOM.maxZ, sh.maxZ);
    ROOM.height = Math.max(BASE_ROOM.height, sh.height);
    hall.wallX = sh.wallX;
    hall.sideEndZ = sh.sideEndZ;
    const w = ROOM.maxX - ROOM.minX, d = ROOM.maxZ - ROOM.minZ, cz = (ROOM.minZ + ROOM.maxZ) / 2;
    floor.scale.set(w, d, 1);
    floor.position.set(0, 0, cz);
    ceil.scale.set(w, d, 1);
    ceil.position.set(0, ROOM.height, cz);
    const place = (i: number, len: number, x: number, z: number, ry: number) => {
      const { wall, panel } = walls[i];
      wall.scale.set(len, ROOM.height, 1);
      wall.position.set(x, ROOM.height / 2, z);
      wall.rotation.y = ry;
      panel.scale.set(len, 1, 1);
      panel.position.set(x, 0.6, z);
      panel.rotation.y = ry;
      panel.translateZ(0.01);
    };
    const sideLen = sh.sideEndZ - ROOM.minZ, sideZ = (ROOM.minZ + sh.sideEndZ) / 2;
    place(0, 2 * sh.wallX, 0, ROOM.minZ, 0);
    place(1, 2 * sh.wallX, 0, ROOM.maxZ, Math.PI);
    walls[1].wall.visible = walls[1].panel.visible = sh.backWall;
    place(2, sideLen, -sh.wallX, sideZ, Math.PI / 2);
    place(3, sideLen, sh.wallX, sideZ, -Math.PI / 2);
    for (const c of hangers) c.scale.y = Math.max(0.01, ROOM.height - c.position.y);
  };

  // Stage
  const stage = new THREE.Mesh(new THREE.BoxGeometry(STAGE.maxX - STAGE.minX, STAGE.height, STAGE.maxZ - STAGE.minZ), mat(0x3b2a20, 0.6));
  stage.position.set(0, STAGE.height / 2, (STAGE.minZ + STAGE.maxZ) / 2);
  stage.receiveShadow = true;
  group.add(stage);
  const lip = new THREE.Mesh(new THREE.BoxGeometry(STAGE.maxX - STAGE.minX, 0.06, 0.06), new THREE.MeshStandardMaterial({ color: 0x9146ff, emissive: 0x9146ff, emissiveIntensity: 1.5 }));
  lip.position.set(0, STAGE.height, STAGE.maxZ);
  group.add(lip);
  // The stage is not a wall: it is raised ground (see groundAt) that you can jump onto.

  // Curtains
  const curtainMat = mat(0x5c1622, 0.9);
  for (const side of [-1, 1]) {
    const curtain = new THREE.Mesh(new THREE.BoxGeometry(1.2, ROOM.height - 1, 0.2), curtainMat);
    curtain.position.set(side * 9.4, STAGE.height + (ROOM.height - 1) / 2, -13.4);
    group.add(curtain);
  }

  // Big screen frame + surface. The surface shows a placeholder: the actual stream
  // is the official Twitch player in a DOM layer aligned over it.
  const frame = new THREE.Mesh(new THREE.BoxGeometry(SCREEN.width + 0.4, SCREEN.height + 0.4, 0.2), mat(0x111111, 0.4, 0.3));
  frame.position.set(0, SCREEN.centerY, SCREEN.z - 0.12);
  group.add(frame);
  const screenPlaceholder = new THREE.MeshBasicMaterial({ map: labelTexture(['Twitch 3D', 'Open a channel to put its stream on this screen.']) });
  const screenHole = new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0, blending: THREE.NoBlending, fog: false, toneMapped: false });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.width, SCREEN.height), screenPlaceholder);
  screenMesh.position.set(0, SCREEN.centerY, SCREEN.z);
  group.add(screenMesh);
  const hw = SCREEN.width / 2, hh = SCREEN.height / 2;
  const screenCorners = [
    new THREE.Vector3(-hw, SCREEN.centerY + hh, SCREEN.z),
    new THREE.Vector3(hw, SCREEN.centerY + hh, SCREEN.z),
    new THREE.Vector3(hw, SCREEN.centerY - hh, SCREEN.z),
    new THREE.Vector3(-hw, SCREEN.centerY - hh, SCREEN.z),
  ];

  // Stage speakers (props; they also cover the screen when you stand behind them)
  const speakers: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const spk = new THREE.Mesh(new THREE.BoxGeometry(1, 1.6, 0.8), mat(0x161616, 0.5));
    spk.position.set(side * 5.3, STAGE.height + 0.8, -9.9);
    const cone = new THREE.Mesh(new THREE.CircleGeometry(0.32, 24), mat(0x333333, 0.3, 0.4));
    cone.position.set(0, -0.3, 0.41);
    spk.add(cone);
    group.add(spk);
    speakers.push(spk);
    colliders.push({ minX: side * 5.3 - 0.5, maxX: side * 5.3 + 0.5, minZ: -10.3, maxZ: -9.5 });
  }

  // Chat display: same wall as the screen, to its right, turned toward the middle of the room.
  const chatGroup = new THREE.Group();
  chatGroup.position.set(CHAT_DISPLAY.x, SCREEN.centerY, CHAT_DISPLAY.z);
  chatGroup.rotation.y = CHAT_DISPLAY.yaw;
  const chatFrame = new THREE.Mesh(new THREE.BoxGeometry(CHAT_DISPLAY.width + 0.3, CHAT_DISPLAY.height + 0.3, 0.16), mat(0x111111, 0.4, 0.3));
  chatFrame.position.z = -0.1;
  const chatWall = new THREE.Mesh(new THREE.PlaneGeometry(CHAT_DISPLAY.width, CHAT_DISPLAY.height), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  chatGroup.add(chatFrame, chatWall);
  group.add(chatGroup);
  // The chat display's frame is solid: you can walk right up to it but not through it.
  {
    const c = Math.cos(CHAT_DISPLAY.yaw), sn = Math.sin(CHAT_DISPLAY.yaw);
    for (let k = -2; k <= 2; k++) {
      const lx = (k / 2) * (CHAT_DISPLAY.width / 2);
      const x = CHAT_DISPLAY.x + lx * c, z = CHAT_DISPLAY.z - lx * sn - 0.15;
      colliders.push({ minX: x - 0.55, maxX: x + 0.55, minZ: z - 0.2, maxZ: z + 0.1 });
    }
  }

  // Seats: the audience's front-centre spots (filled in from the Stadium, see main.ts).
  const seats: THREE.Vector3[] = [];

  // Lighting: warm, low, cosy.
  group.add(new THREE.HemisphereLight(0xffe2c4, 0x3a2418, 1.6));
  group.add(new THREE.AmbientLight(0xffe6cc, 0.35));
  // Everything that hangs from the ceiling gets a cable whose length follows the ceiling
  // height (it rises when the stadium grows), so no light floats in mid-air.
  const metal = mat(0x2a2a2e, 0.45, 0.7);
  const cableMat = mat(0x111111, 0.6);
  const cableGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 6);
  cableGeo.translate(0, 0.5, 0); // grows upward from its bottom end
  const addCable = (x: number, y: number, z: number) => {
    const c = new THREE.Mesh(cableGeo, cableMat);
    c.position.set(x, y, z);
    group.add(c);
    hangers.push(c);
  };

  // A lighting truss over the front rows carrying the stage key light and stage cans.
  const TRUSS = { y: 8.2, z: -4.5, half: 8 };
  for (const dy of [0, 0.4]) for (const dz of [-0.2, 0.2]) {
    const chord = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, TRUSS.half * 2, 8), metal);
    chord.rotation.z = Math.PI / 2;
    chord.position.set(0, TRUSS.y + dy, TRUSS.z + dz);
    group.add(chord);
  }
  for (let x = -TRUSS.half; x <= TRUSS.half + 1e-6; x += 0.8) {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.4, 0.4), metal);
    strut.position.set(x, TRUSS.y + 0.2, TRUSS.z);
    group.add(strut);
  }
  for (const x of [-TRUSS.half + 0.4, 0, TRUSS.half - 0.4]) addCable(x, TRUSS.y + 0.4, TRUSS.z);
  const key = new THREE.SpotLight(0xffd6a0, 260, 30, Math.PI / 4, 0.5, 1.2);
  key.position.set(0, TRUSS.y - 0.35, TRUSS.z + 0.1);
  key.target.position.set(0, 1, -11);
  group.add(key, key.target);
  for (const x of [-6, -3, 0, 3, 6]) {
    const can = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.45, 14), metal);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.15, 14), new THREE.MeshBasicMaterial({ color: x === 0 ? 0xfff0d0 : 0xffc98a }));
    lens.position.y = -0.226;
    lens.rotation.x = Math.PI / 2;
    const yoke = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.02, 6, 16, Math.PI), metal);
    yoke.rotation.z = Math.PI;
    can.add(body, lens, yoke);
    can.position.set(x, TRUSS.y - 0.3, TRUSS.z);
    can.lookAt(x * 0.6, 1, -11.5); // aim each can at the stage
    can.rotateX(-Math.PI / 2); // the lens (local -y) faces the target
    group.add(can);
  }

  // Pendant lamps over the seats: cable, shade and a warm bulb.
  const shadeGeo = new THREE.ConeGeometry(0.42, 0.34, 20, 1, true);
  const shadeMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe2b0 });
  for (const x of [-6, 0, 6]) {
    for (const z of [-2, 6]) {
      const y = 7.4;
      const shade = new THREE.Mesh(shadeGeo, shadeMat);
      shade.position.set(x, y, z);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), bulbMat);
      bulb.position.set(x, y - 0.12, z);
      group.add(shade, bulb);
      addCable(x, y + 0.17, z);
      const p = new THREE.PointLight(0xffb070, 45, 18, 1.4);
      p.position.set(x, y - 0.25, z);
      group.add(p);
    }
  }
  const screenGlow = new THREE.PointLight(0x8a7cff, 40, 18, 1.4);
  screenGlow.position.set(0, SCREEN.centerY, -11.5);
  group.add(screenGlow);

  const hall: Hall = {
    wallX: BASE_ROOM.maxX,
    sideEndZ: BASE_ROOM.maxZ,
    group, colliders, seats, screenCorners,
    screenNormal: new THREE.Vector3(0, 0, 1), chatWall, screenMesh, screenPlaceholder, screenHole,
    speakers, resize,
    extraGround: null,
    groundAt(x, z) {
      if (x >= STAGE.minX && x <= STAGE.maxX && z >= STAGE.minZ && z <= STAGE.maxZ) return STAGE.height;
      const e = hall.extraGround ? hall.extraGround(x, z) : null;
      if (e != null) return e;
      if (Math.abs(x) > hall.wallX - 0.3 || z > ROOM.maxZ - 0.3) return 99; // outside the walls
      return 0;
    },
  };
  resize({ wallX: BASE_ROOM.maxX, sideEndZ: BASE_ROOM.maxZ, maxX: BASE_ROOM.maxX, maxZ: BASE_ROOM.maxZ, height: BASE_ROOM.height, backWall: true });
  return hall;
}

/** Push a circle (player) out of axis-aligned boxes and keep it inside the room. */
export function collide(pos: THREE.Vector3, radius: number, boxes: Box2[]) {
  pos.x = Math.min(ROOM.maxX - radius, Math.max(ROOM.minX + radius, pos.x));
  pos.z = Math.min(ROOM.maxZ - radius, Math.max(ROOM.minZ + radius, pos.z));
  for (const b of boxes) {
    const cx = Math.max(b.minX, Math.min(pos.x, b.maxX));
    const cz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= radius * radius) continue;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      pos.x = cx + (dx / d) * radius;
      pos.z = cz + (dz / d) * radius;
    } else {
      // Centre inside box: push out along the shallowest axis.
      const opts = [
        { a: 'x', v: b.minX - radius, d: pos.x - b.minX },
        { a: 'x', v: b.maxX + radius, d: b.maxX - pos.x },
        { a: 'z', v: b.minZ - radius, d: pos.z - b.minZ },
        { a: 'z', v: b.maxZ + radius, d: b.maxZ - pos.z },
      ].sort((p, q) => p.d - q.d)[0];
      (pos as any)[opts.a] = opts.v;
    }
  }
}

/** Your eye position standing in your spot (your own avatar hides when you're this close). */
export function seatViewpoint(seat: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(seat.x, seat.y + EYE, seat.z);
}
