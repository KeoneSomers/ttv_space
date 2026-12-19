import * as THREE from 'three';
import { collide, EYE, type Box2 } from './hall';

/** Highest ledge you can simply walk up (stadium tiers are lower; the stage is higher). */
const STEP = 0.5;

/**
 * First-person controls.
 *  - Click the hall to focus it: the mouse then turns the view directly (no button
 *    held). Esc gives the cursor back, e.g. to use the Twitch player or the UI.
 *  - WASD / arrow up-down walk, A/D strafe, arrow left/right turn, Shift runs,
 *    Space jumps. These work whenever you are not typing in a text field.
 *  - The floor has heights (the stage, stadium tiers): you walk up small steps, need a
 *    jump for the stage, and fall off edges. Walking bobs the view; landing dips it.
 * Other hotkeys (stream, toggles) are handled by the app, not here.
 */
export class WalkControls {
  yaw = 0;
  pitch = 0;
  locked = false;
  private keys = new Set<string>();
  speed = 4.2;
  turnSpeed = 1.8;
  radius = 0.35;
  /** Jump take-off speed (m/s) and gravity (m/s²): about 1.2 m of clearance. */
  jumpSpeed = 5.6;
  gravity = 13;
  private vy = 0;
  private airborne = false;
  /**
   * free: walking on the ground. seated: below eye level in a seat.
   * view: a raised viewpoint (theatre view). Moving from seated/view glides to the ground.
   */
  private mode: 'free' | 'seated' | 'view' = 'free';
  private gliding = false;
  /** Eye height without the bob (the bob is a cosmetic offset on top). */
  private baseY = EYE;
  private bob = 0;
  private bobPhase = 0;
  private bobAmp = 0;
  private landDip = 0;
  /** The camera height this class last wrote; any other value means someone moved it. */
  private written = EYE;
  onLockChange: (locked: boolean) => void = () => {};

  constructor(
    private camera: THREE.PerspectiveCamera,
    lockTarget: HTMLElement,
    private colliders: Box2[],
    private ground: (x: number, z: number) => number = () => 0,
  ) {
    lockTarget.addEventListener('click', (e) => {
      // Only clicks on the hall itself (the WebGL canvas is click-through, so they land
      // on the stage container). Clicks on UI or inside the player never start look mode.
      if (e.target !== lockTarget || this.locked) return;
      this.lock(lockTarget);
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === lockTarget;
      this.onLockChange(this.locked);
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - e.movementY * 0.0022));
    });
    window.addEventListener('keydown', (e) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) this.jump();
        return;
      }
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    // Focus moving into the Twitch iframe (or another window) must not leave keys "stuck".
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** Capture the mouse for looking around (needs a recent click or key press). */
  lock(target: HTMLElement) {
    (document.activeElement as HTMLElement | null)?.blur?.();
    try {
      const r = target.requestPointerLock?.() as unknown;
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {});
    } catch { /* not allowed right now */ }
  }

  release() {
    if (this.locked) document.exitPointerLock();
  }

  private groundEye() {
    return this.ground(this.camera.position.x, this.camera.position.z) + EYE;
  }

  get seated(): boolean {
    return this.mode === 'seated' && !this.airborne;
  }

  jump() {
    if (this.airborne) return;
    // From a seat or a raised viewpoint you first stand on the ground, then jump.
    if (this.mode !== 'free' || this.gliding) {
      this.baseY = this.groundEye();
      this.mode = 'free';
      this.gliding = false;
    }
    this.vy = this.jumpSpeed;
    this.airborne = true;
    this.sync();
  }

  /** Stand up in place (from a seat or a raised viewpoint). */
  stand() {
    collide(this.camera.position, this.radius, this.colliders);
    this.baseY = this.groundEye();
    this.mode = 'free';
    this.gliding = false;
    this.sync();
  }

  private modeFor(y: number): 'free' | 'seated' | 'view' {
    const g = this.groundEye();
    return y < g - 0.2 ? 'seated' : y > g + 0.2 ? 'view' : 'free';
  }

  /** Place the camera and aim it at a world point. */
  teleport(pos: THREE.Vector3, lookAt: THREE.Vector3) {
    this.camera.position.copy(pos);
    this.baseY = pos.y;
    this.bob = this.vy = this.landDip = 0;
    this.airborne = false;
    this.gliding = false;
    this.mode = this.modeFor(pos.y);
    this.written = pos.y;
    const d = lookAt.clone().sub(pos);
    this.yaw = Math.atan2(-d.x, -d.z);
    this.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    this.applyRotation();
  }

  /** Set a viewpoint height directly (e.g. theatre view). */
  setHeight(y: number) {
    this.camera.position.y = y;
    this.baseY = y;
    this.bob = this.vy = 0;
    this.airborne = false;
    this.gliding = false;
    this.mode = this.modeFor(y);
    this.written = y;
  }

  private applyRotation() {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  update(dt: number) {
    const k = this.keys;
    const pos = this.camera.position;
    // Someone else may have moved the camera vertically; adopt it as a viewpoint.
    if (Math.abs(pos.y - this.written) > 1e-4) this.setHeight(pos.y);
    this.yaw += ((k.has('ArrowLeft') ? 1 : 0) - (k.has('ArrowRight') ? 1 : 0)) * this.turnSpeed * dt;
    this.applyRotation();
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const s = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const moving = !!(f || s);
    const running = k.has('ShiftLeft') || k.has('ShiftRight');

    if (moving) {
      if (this.mode !== 'free') {
        // Leaving a seat or a raised viewpoint: glide to standing on the ground.
        this.mode = 'free';
        this.gliding = true;
      }
      const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const move = fwd.multiplyScalar(f).add(right.multiplyScalar(s)).normalize()
        .multiplyScalar(this.speed * dt * (running ? 1.7 : 1));
      // Sub-step so fast movement can't tunnel through thin seat rows or ledges.
      const steps = Math.ceil(move.length() / 0.12);
      const step = move.divideScalar(steps);
      const prev = new THREE.Vector3();
      for (let i = 0; i < steps; i++) {
        prev.copy(pos);
        pos.add(step);
        collide(pos, this.radius, this.colliders);
        // A ledge higher than a step blocks you unless your feet are already above it.
        const feet = (this.gliding ? Math.min(this.baseY, this.groundEyeAt(prev)) : this.baseY) - EYE;
        if (this.ground(pos.x, pos.z) > feet + STEP) pos.copy(prev);
      }
    }

    const target = this.groundEye();
    if (this.airborne) {
      this.baseY += this.vy * dt;
      this.vy -= this.gravity * dt;
      if (this.baseY <= target && this.vy < 0) {
        this.landDip = Math.min(0.14, -this.vy * 0.02);
        this.baseY = target;
        this.vy = 0;
        this.airborne = false;
      }
    } else if (this.mode === 'free') {
      if (this.gliding) {
        this.baseY += (target - this.baseY) * Math.min(1, dt * 6);
        if (Math.abs(this.baseY - target) < 0.01) { this.baseY = target; this.gliding = false; }
      } else if (this.baseY > target + 0.6) {
        this.airborne = true; // walked off an edge: fall
        this.vy = 0;
      } else {
        // Small steps up or down are smoothed rather than snapped.
        this.baseY += (target - this.baseY) * Math.min(1, dt * 14);
      }
    }

    // Head bob: a gentle step rhythm while walking on the ground, faster when running.
    const walkingOnGround = moving && !this.airborne && !this.gliding && this.mode === 'free';
    this.bobAmp += ((walkingOnGround ? (running ? 0.055 : 0.035) : 0) - this.bobAmp) * Math.min(1, dt * 8);
    if (walkingOnGround) this.bobPhase += dt * (running ? 13 : 9);
    this.landDip += (0 - this.landDip) * Math.min(1, dt * 10);
    this.bob = -Math.abs(Math.sin(this.bobPhase)) * this.bobAmp - this.landDip;
    this.sync();
  }

  private groundEyeAt(p: THREE.Vector3) {
    return this.ground(p.x, p.z) + EYE;
  }

  private sync() {
    this.camera.position.y = this.baseY + this.bob;
    this.written = this.camera.position.y;
  }
}

export function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
