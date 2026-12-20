import * as THREE from 'three';
import './style.css';
import { inject as injectAnalytics } from '@vercel/analytics';

// Vercel Web Analytics: page views only, no cookies. Only reports on the Vercel deployment
// (in local dev it runs in debug mode and sends nothing).
injectAnalytics();
import { parseChannel } from '../shared/channel';
import { HALL_SEATS, type ChannelInfo, type ChatState, type Participant, type RoomEvent } from '../shared/types';
import { ChatStore } from './chat/store';
import { TwitchRoomSource, type RoomSource } from './chat/source';
import { DemoSource, DEMO_PARTICIPANTS, DEMO_SELF } from './demo';
import { buildHall, CHAT_DISPLAY, EYE, SCREEN, START, seatViewpoint } from './scene/hall';
import { WalkControls, isTyping } from './scene/controls';
import { Crowd } from './scene/avatars';
import { Stadium, STADIUM } from './scene/stadium';
import { Decor } from './scene/decor';
import { ChatWall } from './scene/chatWall';
import { CSS3DObject, CSS3DRenderer } from 'three/examples/jsm/renderers/CSS3DRenderer.js';
import { StreamPlayer, PLAYER_W, PLAYER_H } from './player';
import { falloffGain } from './audio';

// ------------------------------------------------------------------ DOM
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  canvas: $<HTMLCanvasElement>('three'),
  stage: $('stage-area'),
  playerLayer: $('player-layer'),
  playerMount: $('player-mount'),
  banner: $('banner'),
  playGuide: $('play-guide'),
  playTarget: $('play-target'),
  pgStep1: $('pg-step1'),
  pgStep2: $('pg-step2'),
  pgStep2Text: $('pg-step2-text'),
  toast: $('toast'),
  hud: $('hud'),
  hotkeys: $('hotkeys'),
  channelForm: $<HTMLFormElement>('channel-form'),
  channelInput: $<HTMLInputElement>('channel-input'),
  modeBadge: $('mode-badge'),
  authArea: $('auth-area'),
  liveBadge: $('live-badge'),
  chatState: $('chat-state'),
  chatSend: $<HTMLFormElement>('chat-send'),
  chatInput: $<HTMLInputElement>('chat-input'),
};

// ------------------------------------------------------------------ state
interface ServerConfig { configured: boolean; chatSend: boolean; user: { id: string; login: string; displayName: string } | null; eventsubUrl?: string }
let config: ServerConfig = { configured: false, chatSend: false, user: null };
const params = new URLSearchParams(location.search);
const state = {
  demo: params.get('demo') === '1',
  channel: null as string | null,
  info: null as ChannelInfo | null,
  live: null as boolean | null,
  viewerCount: null as number | null,
  chatState: 'idle' as ChatState,
  participants: [] as Participant[],
  joined: false,
  roomToken: 0,
  falloff: false,
  ambientCrowd: true,
  showKeys: true,
};
const store = new ChatStore(60);
let source: RoomSource | null = null;

// ------------------------------------------------------------------ 3D setup
let renderer: THREE.WebGLRenderer | null = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas: el.canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
} catch {
  renderer = null; // No WebGL: the player still shows on its screen via CSS3D.
}
const scene = new THREE.Scene();
// A faint purple haze rather than black: far parts of a big arena fade into it and read
// as distant, instead of vanishing into darkness.
const HAZE = 0x1c1626;
scene.background = new THREE.Color(HAZE);
scene.fog = new THREE.Fog(HAZE, 30, 90);
const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 120);
scene.add(camera);
const hall = buildHall();
scene.add(hall.group);
// The audience: one fictional figure per Twitch viewer, on the floor and up the stands.
const stadium = new Stadium();
scene.add(stadium.group);
// The hall's seats (for people who join, and chatters) are the front-centre audience spots.
for (let i = 0; i < HALL_SEATS; i++) {
  const sp = stadium.spot(i);
  hall.seats.push(new THREE.Vector3(sp.x, sp.h, sp.z));
}
const crowd = new Crowd(hall);
scene.add(crowd.group);
crowd.onOccupied = (spots) => stadium.setOccupied(spots);
crowd.audience = {
  count: () => (state.ambientCrowd ? stadium.count : 0),
  headOf: (i) => stadium.headOf(i),
  highlight: (i, on) => stadium.highlight(i, on),
};
const wall = new ChatWall(hall.chatWall);
hall.extraGround = (x, z) => stadium.groundAt(x, z);
// Posters, exit doors, marquee and the memorabilia corner.
const decor = new Decor(hall.colliders);
scene.add(decor.group);
stadium.onResize = (shape) => {
  hall.resize(shape);
  decor.layout({
    wallX: shape.wallX,
    height: Math.max(shape.height, 9),
    sideEndZ: shape.sideEndZ,
    // Exit at the top of the stadium's centre aisle, or in the middle of the back wall.
    backDoor: stadium.door(),
  });
  const depth = Math.max(28, shape.maxZ + 14);
  scene.fog = new THREE.Fog(HAZE, 25 + depth * 0.3, 70 + depth * 2.2);
  camera.far = Math.max(120, depth * 3);
  camera.updateProjectionMatrix();
};
stadium.setCount(0); // builds the arena walls and lays out the room
const controls = new WalkControls(camera, el.stage, hall.colliders, (x, z) => hall.groundAt(x, z));
const screenCenter = new THREE.Vector3(0, SCREEN.centerY, SCREEN.z);
controls.teleport(START, new THREE.Vector3(0, EYE + 0.6, SCREEN.z)); // start facing the stage
const player = new StreamPlayer(el.playerMount);

// The official player lives in the DOM, positioned in 3D exactly on the stage screen.
// It sits BELOW the click-through WebGL canvas, which draws the screen as a transparent
// hole: the player shows through it, and things in front (speakers, people) cover it.
const cssRenderer = new CSS3DRenderer();
cssRenderer.domElement.id = 'css3d';
cssRenderer.domElement.style.pointerEvents = 'none';
el.stage.insertBefore(cssRenderer.domElement, el.canvas);
const cssScene = new THREE.Scene();
el.playerLayer.style.width = `${PLAYER_W}px`;
el.playerLayer.style.height = `${PLAYER_H}px`;
const screenObject = new CSS3DObject(el.playerLayer);
screenObject.position.set(0, SCREEN.centerY, SCREEN.z + 0.01);
screenObject.scale.setScalar(SCREEN.width / PLAYER_W);
cssScene.add(screenObject);
// Render once now so the player layer is moved into the CSS3D layer before any iframe
// loads in it (moving an iframe reloads it). Left outside, the empty z-indexed CSS3D
// layer would sit over it, Chrome would report it occluded and Twitch would refuse play().
cssRenderer.render(cssScene, camera);

// ------------------------------------------------------------------ helpers
function setBanner(text: string, kind: 'bad' | 'warn' | 'info' = 'bad', action?: { label: string; href?: string; onClick?: () => void }) {
  el.banner.hidden = !text;
  el.banner.className = kind === 'bad' ? '' : kind;
  el.banner.textContent = text;
  if (action) {
    const a = document.createElement(action.href ? 'a' : 'button');
    a.textContent = action.label;
    if (action.href) (a as HTMLAnchorElement).href = action.href;
    if (action.onClick) a.addEventListener('click', action.onClick);
    el.banner.appendChild(a);
  }
}

function setBadge(node: HTMLElement, text: string, cls: string) {
  node.textContent = text;
  node.className = `badge ${cls}`;
}

function roomUrl(): string {
  const u = new URL(location.origin + location.pathname);
  if (state.demo) u.searchParams.set('demo', '1');
  else if (state.channel) u.searchParams.set('channel', state.channel);
  return u.toString();
}

function loginHref() {
  return `/auth/login?return=${encodeURIComponent(location.pathname + location.search)}`;
}

function selfId(): string | null {
  return state.demo ? DEMO_SELF.userId : config.user?.id ?? null;
}

// ------------------------------------------------------------------ top bar, HUD and hotkey list
let demoGame = '';

function renderInfo() {
  decor.setNames(state.info?.displayName ?? (state.demo ? 'Demo Hall' : state.channel ?? ''), state.info?.gameName ?? demoGame);
  const room = !!(state.channel || state.demo);
  if (document.activeElement !== el.channelInput) {
    el.channelInput.value = state.demo ? 'Demo hall (simulated)' : state.info?.displayName ?? state.channel ?? '';
  }
  if (state.demo) setBadge(el.liveBadge, 'Demo', 'demo');
  else if (state.live === true) setBadge(el.liveBadge, 'Live', 'live');
  else if (state.live === false) setBadge(el.liveBadge, 'Offline', 'offline');
  else setBadge(el.liveBadge, '', '');
  el.hud.hidden = !room;
  syncCrowd();
  // The audience numbers live on the scoreboards in the hall, not in the page UI.
  const c = crowd.counts();
  decor.setAudience({
    viewers: state.viewerCount,
    mode: state.demo ? 'demo' : state.live === true ? 'live' : state.live === false ? 'offline' : 'unknown',
    joined: c.participants,
    chatting: c.echoes,
    crowdShown: state.ambientCrowd,
    capped: state.viewerCount != null && state.viewerCount > STADIUM.maxFigures ? STADIUM.maxFigures : null,
  });
  renderHotkeys();
}

/** Figures when Twitch gives no viewer count (no server credentials): a modest crowd. */
const DEFAULT_CROWD = 150;

/** One figure per viewer, front rows first; named avatars stand in some of those spots. */
function syncCrowd() {
  const n = state.viewerCount ?? DEFAULT_CROWD;
  crowd.filledSpots = state.ambientCrowd ? n : 0;
  stadium.setCount(n);
  stadium.setVisible(state.ambientCrowd);
}

const canJoin = () => !!(state.channel || state.demo) && (state.demo || (!!config.user && state.chatState !== 'not_configured'));
const canChat = () => state.demo || !!(config.chatSend && config.user && state.channel);

/** What P (play/pause) would do now, or why it can't. */
function playLabel(): string {
  if (state.demo) return 'Play/pause (no stream in demo)';
  if (!state.channel || el.playerLayer.hidden) return 'Play/pause (open a channel)';
  if (player.stopped) return state.live === false ? 'Play (channel is offline)' : 'Play stream';
  if (!player.ready) return 'Stream loading…';
  return player.isPlaying() ? 'Pause stream' : 'Play stream (then click ▶ on the screen)';
}
function muteLabel(): string {
  if (state.demo || !state.channel || player.stopped || !player.ready) return 'Mute/unmute';
  return player.getMuted() ? 'Unmute stream' : 'Mute stream';
}

let lastKeysHtml = '';
function renderHotkeys() {
  const room = !!(state.channel || state.demo);
  el.hotkeys.hidden = !room;
  if (!room) return;
  const onOff = (v: boolean) => `<span class="${v ? 'on' : 'off'}">${v ? 'on' : 'off'}</span>`;
  const row = (k: string, label: string) => `<div class="k"><kbd>${k}</kbd><span>${label}</span></div>`;
  let h: string;
  if (!state.showKeys) h = row('H', 'Show hotkeys');
  else {
    h = '<h4>Move</h4>'
      + row('Click', controls.locked ? 'Looking (Esc frees the cursor)' : 'Click the hall to look around')
      + row('WASD', 'Walk · ← → turn')
      + row('Shift', 'Run')
      + row('Space', 'Jump')
      + row('T', 'Theatre view') + row('R', 'Screen view (fills the view)')
      + '<h4>Hall</h4>'
      + row('P', playLabel())
      + row('M', muteLabel())
      + (canJoin() ? row('J', state.joined ? 'Leave the hall' : 'Join the hall (appear in the crowd)') : '')
      + (state.joined ? row('G', 'Go to my spot') : '')
      + (canChat() ? row('Enter', state.demo ? 'Chat (simulated)' : 'Send a chat message') : '')
      + (state.demo ? '' : row('V', `Volume falloff ${onOff(state.falloff)}`))
      + row('C', `Crowd ${onOff(state.ambientCrowd)}`)
      + row('L', 'Copy room link')
      + (state.demo ? '<h4>Demo</h4>' + row('1–6', 'Chat line · participant · delete · clear user · clear · drop') + row('7 / 8', 'Viewers ×10 / ÷10') : '')
      + row('H', 'Hide hotkeys');
  }
  if (h !== lastKeysHtml) { el.hotkeys.innerHTML = h; lastKeysHtml = h; }
}

let toastTimer = 0;
function toast(text: string) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.toast.hidden = true), 1600);
}

function renderChatState(s: ChatState, detail?: string) {
  state.chatState = s;
  const cls = s === 'connected' ? 'ok' : s === 'connecting' || s === 'reconnecting' ? 'warn' : 'bad';
  setBadge(el.chatState, `chat: ${s.replace('_', ' ')}`, cls);
  el.chatState.title = detail ?? '';
  wall.setHeader(state.demo ? 'DEMO CHAT (simulated)' : state.channel ? `#${state.channel} chat` : 'Chat', s);
  if (s === 'auth_required') setBanner('Sign in with Twitch to load live chat (the player works without it).', 'info', config.configured ? { label: 'Sign in', href: loginHref() } : undefined);
  else if (s === 'not_configured') setBanner('Chat unavailable: the server has no Twitch credentials (see README). The player still works.', 'warn');
  else if (s === 'reconnecting') setBanner(`Chat disconnected. ${detail ?? 'Reconnecting…'}`, 'warn');
  else if (s === 'disconnected') setBanner('Chat disconnected.', 'bad', { label: 'Reconnect', onClick: () => state.channel && openRoom(state.channel) });
  else if (s === 'error') setBanner(`Chat error: ${detail ?? 'unknown'}`, 'bad');
  else if (s === 'connected') setBanner('');
  renderInfo();
}

// Chat lives in the 3D view only: the chat display beside the screen and the bubbles.
store.on((c) => {
  if (c.kind === 'add') crowd.showMessage(c.message);
  else if (c.kind === 'remove') crowd.removeMessages(c.ids, c.userId, c.all);
  else crowd.clearAll();
  wall.set(store.messages);
  renderInfo();
});

// ------------------------------------------------------------------ room events
function handleEvent(token: number, e: RoomEvent) {
  if (token !== state.roomToken) return; // stale event from a previous channel
  switch (e.type) {
    case 'status': renderChatState(e.state, e.detail); break;
    case 'chat': store.add(e.message); break;
    case 'delete': store.delete(e.messageId); break;
    case 'clear_user': store.clearUser(e.userId); break;
    case 'clear': store.clearAll(); break;
    case 'presence':
      state.participants = e.participants;
      state.joined = !!selfId() && e.participants.some((p) => p.userId === selfId());
      crowd.setParticipants(e.participants, selfId());
      renderInfo();
      break;
    case 'stream':
      if (!state.demo) state.live = e.live;
      state.viewerCount = e.viewerCount;
      if ('boxArt' in e) decor.setImages({ boxArt: e.boxArt });
      if ('gameName' in e && state.info) state.info.gameName = e.gameName ?? null;
      if ('gameName' in e && !state.info) demoGame = e.gameName ?? '';
      renderInfo();
      break;
  }
}

// ------------------------------------------------------------------ open / switch rooms
function teardown() {
  state.roomToken++;
  needsClick = false;
  el.playGuide.hidden = el.playTarget.hidden = true;
  document.body.classList.remove('guiding');
  source?.stop();
  source = null;
  player.destroy();
  store.reset();
  crowd.setParticipants([], null);
  state.participants = [];
  state.joined = false;
  state.info = null;
  state.live = null;
  state.viewerCount = null;
  demoGame = '';
  decor.setImages({ boxArt: null, banner: null, profile: null });
  el.playerLayer.hidden = true;
  setBanner('');
}

async function openRoom(login: string | null) {
  teardown();
  const token = state.roomToken;
  state.channel = login;
  document.body.classList.toggle('has-room', !!(login || state.demo));
  history.replaceState(null, '', roomUrl());
  if (state.demo) {
    setBadge(el.modeBadge, 'Demo mode: simulated', 'demo');
    el.playerLayer.hidden = false;
    player.mountPlaceholder(['DEMO STAGE', 'Simulated hall: no Twitch stream, no real chat.', 'In real mode the official Twitch player appears here.']);
    const demo = new DemoSource();
    source = demo;
    (window as any).__t3d.demo = demo;
    demo.start((e) => handleEvent(token, e));
    renderInfo();
    return;
  }
  setBadge(el.modeBadge, '', '');
  if (!login) { renderInfo(); return; }
  renderInfo();

  // Validate the channel (needs server credentials). Without them we still show the player.
  if (config.configured) {
    try {
      const r = await fetch(`/api/channel/${encodeURIComponent(login)}`);
      if (token !== state.roomToken) return;
      const j = await r.json();
      if (r.status === 404) {
        setBanner(j.message ?? 'Channel not found.', 'bad');
        renderChatState('error', 'Channel not found');
        return;
      }
      if (r.ok) {
        state.info = j;
        state.live = j.live;
        state.viewerCount = j.viewerCount;
        decor.setImages({ boxArt: j.boxArt, banner: j.offlineImage, profile: j.profileImage });
      } else setBanner(`Could not validate channel: ${j.message ?? r.status}`, 'warn');
    } catch {
      if (token !== state.roomToken) return;
      setBanner('Room server unreachable; showing the player only.', 'warn');
    }
  }
  renderInfo();
  el.playerLayer.hidden = false;
  void player.mount(login, {
    onReady: () => checkAutoplay(token),
    onOnline: () => { if (token === state.roomToken) { state.live = true; renderInfo(); } },
    onOffline: () => { if (token === state.roomToken) { state.live = false; renderInfo(); } },
    onError: (msg) => setBanner(msg, 'bad'),
  });
  source = new TwitchRoomSource(login, { configured: config.configured, signedIn: !!config.user, eventsubUrl: config.eventsubUrl });
  source.start((e) => handleEvent(token, e));
}

// ------------------------------------------------------------------ UI wiring
el.channelInput.addEventListener('focus', () => el.channelInput.select());
// Clicking anywhere on the search pill (not the button) puts the cursor in it.
el.channelForm.addEventListener('mousedown', (e) => {
  if ((e.target as HTMLElement).closest('input')) return;
  // Keep focus (and the typed text) in the box; the button still submits on click.
  e.preventDefault();
  if ((e.target as HTMLElement).closest('button')) return;
  el.channelInput.focus();
});
// Leaving the box shows the current channel again, unless focus moved to the search button.
el.channelInput.addEventListener('blur', (e) => { if (!el.channelForm.contains(e.relatedTarget as Node | null)) renderInfo(); });
el.channelForm.addEventListener('submit', (e) => {
  e.preventDefault();
  // Read the typed name before blurring: blur re-renders the box with the current channel.
  const typed = el.channelInput.value;
  const login = parseChannel(typed);
  el.channelInput.blur();
  if (!login) {
    setBanner('Enter a Twitch channel name (letters, numbers, underscores) or a twitch.tv URL.', 'bad');
    document.body.classList.add('has-room');
    return;
  }
  state.demo = false;
  void openRoom(login);
});

async function copyLink() {
  const url = roomUrl();
  try { await navigator.clipboard.writeText(url); toast('Room link copied'); }
  catch { prompt('Room link:', url); }
}

async function toggleJoin() {
  if (!canJoin()) {
    if (!state.demo && !config.user) toast('Sign in with Twitch to join the hall');
    return;
  }
  if (state.demo) {
    const joining = !state.joined;
    (source as DemoSource).setSelfJoined(joining);
    if (joining) setTimeout(goToSeat, 50);
    return;
  }
  if (!(source instanceof TwitchRoomSource)) return;
  const joining = !state.joined;
  const r = joining ? await source.join() : await source.leave();
  if (!r.ok) setBanner(r.message ?? 'Could not join the hall', 'bad');
  else if (joining) setTimeout(goToSeat, 300);
}

function mySeat(): number | null {
  const p = state.participants.find((x) => x.userId === selfId());
  return p ? p.seat : null;
}
function goToSeat() {
  const s = mySeat() ?? (state.demo ? DEMO_SELF.seat : null);
  if (s == null) return;
  controls.teleport(seatViewpoint(hall.seats[s]), screenCenter);
}

/** Square-on, with the stage screen filling the view: clicking it starts the stream. */
function screenView() {
  const r = el.stage.getBoundingClientRect();
  const aspect = r.width / Math.max(1, r.height);
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const dH = (SCREEN.height * 1.04) / (2 * Math.tan(vfov / 2));
  const dW = (SCREEN.width * 1.04) / (2 * Math.tan(vfov / 2) * aspect);
  camera.position.set(0, SCREEN.centerY, SCREEN.z + Math.max(dH, dW, 1.5));
  controls.setHeight(SCREEN.centerY);
  controls.yaw = 0;
  controls.pitch = 0;
}

/** A square-on viewpoint that fits the whole stage screen and the chat display beside it. */
function theatreView() {
  const r = el.stage.getBoundingClientRect();
  const aspect = r.width / Math.max(1, r.height - 32);
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  // Horizontal span: screen's left edge to the angled chat display's right edge.
  const left = -SCREEN.width / 2 - 0.4;
  const right = CHAT_DISPLAY.x + (CHAT_DISPLAY.width / 2 + 0.15) * Math.cos(CHAT_DISPLAY.yaw) + 0.3;
  const dH = SCREEN.height / (2 * Math.tan(vfov / 2) * 0.78);
  const dW = (right - left) / (2 * Math.tan(vfov / 2) * aspect * 0.6);
  const d = Math.max(dH, dW, 4.2);
  const z = Math.min(SCREEN.z + d, 13);
  // Raised to the screen centre and facing straight ahead, so the screen has no keystone;
  // walking glides back to eye level.
  camera.position.set((left + right) / 2, SCREEN.centerY, z);
  controls.setHeight(SCREEN.centerY);
  controls.yaw = 0;
  controls.pitch = 0;
}

// ------------------------------------------------------------------ stream control
// Twitch's embed only starts playback from a real click on the player while it is in
// 3D perspective: it refuses autoplay and scripted play()/pause() unless the player is
// flat and fully uncovered (and pauses autoplayed video once it stops being so). A
// stream started by your click keeps playing in 3D. So the app gets you to that one
// click, never fakes it: P frees the cursor and frames the screen; you click ▶.
// Pause unloads the player; M (mute) works directly.
const CLICK_PROMPT = 'Twitch needs one click to start: click ▶ on the stage screen.';
let promptTimer = 0;

function clearStreamBanner() {
  if (el.banner.textContent?.startsWith(CLICK_PROMPT.slice(0, 20)) || /Press P /.test(el.banner.textContent ?? '')) setBanner('');
}

function promptClick(frame: boolean) {
  if (frame) {
    controls.release(); // the cursor must be free to click the player
    screenView();
  }
  needsClick = true;
  updatePlayGuide();
}

// ---- The play guide: walks you through starting the stream, one step at a time.
let needsClick = false;
const ndc = new THREE.Vector3();

function updatePlayGuide() {
  // Stop guiding once it plays, or when there's nothing to play.
  if (needsClick && (state.demo || !state.channel || player.stopped || state.live === false || el.playerLayer.hidden)) needsClick = false;
  if (needsClick && player.ready && player.isPlaying()) {
    needsClick = false;
    toast('▶ Playing! Click the hall to look around again');
  }
  el.playGuide.hidden = !needsClick;
  document.body.classList.toggle('guiding', needsClick);
  if (!needsClick) { el.playTarget.hidden = true; return; }
  const locked = controls.locked;
  // Where the player's ▶ is (the middle of the screen), if it's in view.
  ndc.copy(screenCenter).project(camera);
  const inView = el.playerLayer.style.visibility !== 'hidden' && ndc.z < 1 && Math.abs(ndc.x) < 0.9 && Math.abs(ndc.y) < 0.9;
  el.pgStep1.className = locked ? 'active' : 'done';
  el.pgStep2.className = locked ? '' : 'active';
  el.pgStep2Text.innerHTML = inView || locked
    ? 'Click the <b>▶</b> in the middle of the big screen'
    : 'Press <kbd>R</kbd> to face the screen, then click the <b>▶</b>';
  el.playTarget.hidden = locked || !inView;
  if (!el.playTarget.hidden) {
    const r = el.stage.getBoundingClientRect();
    el.playTarget.style.left = `${((ndc.x + 1) / 2) * r.width}px`;
    el.playTarget.style.top = `${((1 - ndc.y) / 2) * r.height}px`;
  }
}

/** A few seconds after the player is ready, if nothing is playing, say how to start it. */
function checkAutoplay(token: number) {
  clearTimeout(promptTimer);
  promptTimer = window.setTimeout(() => {
    if (token !== state.roomToken || player.stopped || player.isPlaying() || state.live === false) return;
    promptClick(false);
  }, 3000);
}

/** P: play (load + prompt for the click) or pause (unload the player). */
function playPause() {
  if (state.demo || !state.channel || el.playerLayer.hidden) { toast(playLabel()); return; }
  if (player.stopped) {
    void player.restart();
    toast(state.live === false ? 'Channel is offline' : 'Loading stream…');
    if (state.live !== false) promptClick(true);
  } else if (player.ready && player.isPlaying()) {
    clearTimeout(promptTimer);
    player.stop(['Stream paused', 'Press P to play']);
    clearStreamBanner();
    needsClick = false;
    updatePlayGuide();
    toast('Stream paused');
  } else {
    promptClick(true);
  }
  renderHotkeys();
}

function toggleMute() {
  if (state.demo || !state.channel || player.stopped || !player.ready) { toast('Nothing playing to mute'); return; }
  const m = !player.getMuted();
  player.setMuted(m);
  toast(m ? 'Stream muted' : 'Stream unmuted');
  renderHotkeys();
}

function toggleAmbientCrowd() {
  state.ambientCrowd = !state.ambientCrowd;
  stadium.setVisible(state.ambientCrowd);
  toast(`Crowd ${state.ambientCrowd ? 'on' : 'off'}`);
  renderInfo();
}

let falloffBase: number | null = null;
function toggleFalloff() {
  if (!state.falloff) {
    falloffBase = player.getVolume();
    if (falloffBase == null) { toast('Volume falloff needs the Twitch player to be loaded'); return; }
    state.falloff = true;
  } else {
    state.falloff = false;
    if (falloffBase != null) player.setVolume(falloffBase); // restore the user's volume
    falloffBase = null;
  }
  toast(`Volume falloff ${state.falloff ? 'on' : 'off'}`);
  renderHotkeys();
}

function openChat() {
  if (!canChat()) {
    if (!state.demo && !config.user) toast('Sign in with Twitch to chat');
    else if (!state.demo) toast('Sending chat is turned off on this server (ENABLE_CHAT_SEND)');
    return;
  }
  controls.release();
  el.chatInput.placeholder = state.demo ? 'Say something (simulated, as You (demo))' : `Send to #${state.channel} as ${config.user?.displayName}`;
  el.chatSend.hidden = false;
  el.chatInput.focus();
}
function closeChat() {
  el.chatSend.hidden = true;
  el.chatInput.value = '';
  el.chatInput.blur();
}
el.chatInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeChat(); } });
el.chatInput.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== el.chatInput) el.chatSend.hidden = true; }, 0));
el.chatSend.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = el.chatInput.value.trim();
  closeChat();
  if (!text) return;
  if (state.demo) { (source as DemoSource).say(text); return; }
  const r = await fetch('/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: state.channel, text }) });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    setBanner(`Message not sent: ${j.message ?? r.status}`, 'bad');
  }
});

function demoAction(n: number) {
  if (!state.demo) return;
  const demo = source as DemoSource;
  if (n === 1) demo.chat(5 + Math.floor(Math.random() * 9));
  if (n === 2) demo.chat(Math.floor(Math.random() * DEMO_PARTICIPANTS.length), 'hello from my seat!');
  if (n === 3) demo.deleteLatest();
  if (n === 4) demo.clearUserLatest();
  if (n === 5) demo.clearChat();
  if (n === 6) demo.simulateDrop();
  if (n === 7) demo.scaleViewers(10);
  if (n === 8) demo.scaleViewers(0.1);
}

// One click does two things: when you click the player to start it, focus comes back to
// the hall (so the hotkeys work) and, where the browser allows it straight after that
// click, the mouse is captured for looking around. Later clicks on the player (after
// Esc, to use its controls) are left alone.
window.addEventListener('blur', () => {
  const active = document.activeElement;
  if (!(active instanceof HTMLIFrameElement) || !el.playerMount.contains(active)) return;
  const wasPlaying = player.ready && player.isPlaying();
  if (wasPlaying || player.stopped) return;
  window.setTimeout(() => {
    el.canvas.focus();
    controls.lock(el.stage);
  }, 350);
});

// ------------------------------------------------------------------ global hotkeys
window.addEventListener('keydown', (e) => {
  if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const room = !!(state.channel || state.demo);
  if (!room) return;
  let handled = true;
  switch (e.code) {
    case 'KeyP': playPause(); break;
    case 'KeyM': toggleMute(); break;
    case 'KeyT': theatreView(); break;
    case 'KeyR': screenView(); break;
    case 'KeyJ': void toggleJoin(); break;
    case 'KeyG': goToSeat(); break;
    case 'KeyV': if (!state.demo) toggleFalloff(); break;
    case 'KeyC': toggleAmbientCrowd(); break;
    case 'KeyL': void copyLink(); break;
    case 'KeyH': state.showKeys = !state.showKeys; renderHotkeys(); break;
    case 'Enter': case 'NumpadEnter': openChat(); break;
    default:
      if (/^Digit[1-8]$/.test(e.code) && state.demo) demoAction(Number(e.code.slice(5)));
      else handled = false;
  }
  if (handled) e.preventDefault();
});

function renderAuth() {
  el.authArea.replaceChildren();
  if (state.demo) {
    el.authArea.append(Object.assign(document.createElement('a'), { className: 'btn', href: '/', textContent: 'Leave demo' }));
    return;
  }
  if (!config.configured) {
    el.authArea.append(Object.assign(document.createElement('span'), { className: 'muted', textContent: 'Twitch sign-in not configured' }));
    return;
  }
  if (config.user) {
    const name = Object.assign(document.createElement('span'), { textContent: `Signed in as ${config.user.displayName}` });
    const out = Object.assign(document.createElement('button'), { textContent: 'Sign out', type: 'button' });
    out.addEventListener('click', async () => {
      await fetch('/auth/logout', { method: 'POST' });
      location.reload();
    });
    el.authArea.append(name, out);
  } else {
    el.authArea.append(Object.assign(document.createElement('a'), { className: 'btn primary', href: loginHref(), textContent: 'Sign in with Twitch' }));
  }
}

// ------------------------------------------------------------------ frame loop
const proj = new THREE.Vector3();
/**
 * CSS 3D transforms misbehave for elements crossing behind the camera, so the
 * player is hidden (visibility only: it keeps playing, audio included) whenever any
 * corner of the screen is behind you. Whenever the screen is in front, it shows.
 */
function updatePlayerVisibility() {
  camera.updateMatrixWorld();
  const behind = hall.screenCorners.some((c) => proj.copy(c).applyMatrix4(camera.matrixWorldInverse).z > -0.05);
  const v = behind ? 'hidden' : 'visible';
  if (el.playerLayer.style.visibility !== v) el.playerLayer.style.visibility = v;
  // Cut the screen out of the 3D render only while the player is there to show through.
  const mat = !el.playerLayer.hidden && !behind ? hall.screenHole : hall.screenPlaceholder;
  if (hall.screenMesh.material !== mat) hall.screenMesh.material = mat;
}

controls.onLockChange = () => {
  renderHotkeys();
  updatePlayGuide();
};

let lastFalloff = 0;
function updateFalloff(t: number) {
  if (!state.falloff || falloffBase == null || t - lastFalloff < 250) return;
  lastFalloff = t;
  const v = falloffBase * falloffGain(camera.position.distanceTo(screenCenter));
  const cur = player.getVolume();
  if (cur != null && Math.abs(cur - v) > 0.02) player.setVolume(v);
}

function resize() {
  const r = el.stage.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  renderer?.setSize(r.width, r.height, false);
  cssRenderer.setSize(r.width, r.height);
  camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(el.stage);

let last = performance.now();
let lastHud = 0;
function frame(t: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  controls.update(dt);
  crowd.update(t, camera);
  stadium.update(t);
  decor.update(dt);
  wall.render();
  updatePlayerVisibility(); // before rendering, so the screen hole matches this frame
  renderer?.render(scene, camera);
  cssRenderer.render(cssScene, camera);
  if (t - lastHud > 250) {
    lastHud = t;
    renderHotkeys();
    if (player.ready && player.isPlaying()) clearStreamBanner();
  } // stream state changes on its own
  if (needsClick) updatePlayGuide(); // follows the camera, so the ring stays on the ▶
  updateFalloff(t);
}

// ------------------------------------------------------------------ boot
(window as any).__t3d = { store, crowd, stadium, hall, state, camera, controls, openRoom, theatreView, screenView, player };

async function boot() {
  try {
    const r = await fetch('/api/config', { signal: AbortSignal.timeout(4000) });
    if (r.ok) config = await r.json();
  } catch { /* server offline: demo + player-only still work */ }
  const authErr = params.get('auth_error');
  if (!renderer) setBanner('WebGL is unavailable, so the hall cannot be drawn. The player still shows on its screen.', 'warn');
  renderAuth();
  wall.setHeader('Chat', 'idle');
  let login = state.demo ? null : parseChannel(params.get('channel') ?? '');
  // No channel given: open the top live stream that isn't age-restricted, so a shared
  // link to the site always lands on something playing.
  if (!state.demo && !params.get('channel') && config.configured) {
    try {
      const r = await fetch('/api/top', { signal: AbortSignal.timeout(6000) });
      if (r.ok) login = parseChannel((await r.json()).login ?? '');
    } catch { /* fall back to the landing screen */ }
  }
  await openRoom(login);
  if (authErr) setBanner(`Twitch sign-in was cancelled or failed (${authErr}).`, 'warn');
  if (!state.demo && params.get('channel') && !login) setBanner('That room link has an invalid channel name.', 'bad');
  resize();
  screenView(); // start with the screen filling the view: the first click starts the stream
  requestAnimationFrame(frame);
}
void boot();
