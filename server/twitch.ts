// Minimal Twitch Helix + OAuth helpers. Runs on the server only: client secret and
// user tokens never leave this process.
import type { ChannelInfo } from '../shared/types.js';

export const HELIX = process.env.TWITCH_HELIX_URL ?? 'https://api.twitch.tv/helix';
export const OAUTH = process.env.TWITCH_OAUTH_URL ?? 'https://id.twitch.tv/oauth2';

export interface TwitchConfig {
  clientId: string;
  clientSecret: string;
  /** Fixed OAuth redirect URL, or '' to use https://<the request's host>/auth/callback. */
  redirectUri: string;
  chatSend: boolean;
}

export function loadConfig(): TwitchConfig | null {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();
  const redirectUri = process.env.TWITCH_REDIRECT_URI?.trim() || '';
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri, chatSend: process.env.ENABLE_CHAT_SEND === '1' };
}

export interface UserTokens {
  accessToken: string;
  refreshToken: string;
  scopes: string[];
}

export class TwitchError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function scopesFor(cfg: TwitchConfig): string[] {
  // user:read:chat lets the signed-in user's token receive channel.chat.* EventSub events.
  return cfg.chatSend ? ['user:read:chat', 'user:write:chat'] : ['user:read:chat'];
}

export function authorizeUrl(cfg: TwitchConfig, state: string, redirectUri: string): string {
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopesFor(cfg).join(' '),
    state,
  });
  return `${OAUTH}/authorize?${p}`;
}

async function form(url: string, body: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new TwitchError(res.status, json.message ?? `OAuth ${res.status}`);
  return json;
}

export async function exchangeCode(cfg: TwitchConfig, code: string, redirectUri: string): Promise<UserTokens> {
  const j = await form(`${OAUTH}/token`, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  return { accessToken: j.access_token, refreshToken: j.refresh_token, scopes: j.scope ?? [] };
}

export async function refreshTokens(cfg: TwitchConfig, t: UserTokens): Promise<UserTokens> {
  const j = await form(`${OAUTH}/token`, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: t.refreshToken,
  });
  return { accessToken: j.access_token, refreshToken: j.refresh_token ?? t.refreshToken, scopes: j.scope ?? t.scopes };
}

export async function revoke(cfg: TwitchConfig, token: string): Promise<void> {
  await form(`${OAUTH}/revoke`, { client_id: cfg.clientId, token }).catch(() => undefined);
}

// ---- App access token (client credentials) for public lookups like Get Users / Get Streams.
let appToken: { token: string; exp: number } | null = null;
export async function getAppToken(cfg: TwitchConfig): Promise<string> {
  if (appToken && appToken.exp > Date.now() + 60_000) return appToken.token;
  const j = await form(`${OAUTH}/token`, {
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'client_credentials',
  });
  appToken = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return appToken.token;
}

export async function helix(cfg: TwitchConfig, token: string, path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(`${HELIX}${path}`, {
    ...init,
    headers: {
      'Client-Id': cfg.clientId,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 204) return {};
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/users' && appToken?.token === token) appToken = null;
    throw new TwitchError(res.status, json.message ?? `Helix ${res.status}`);
  }
  return json;
}

export async function getUserFromToken(cfg: TwitchConfig, token: string) {
  const j = await helix(cfg, token, '/users');
  const u = j.data?.[0];
  if (!u) throw new TwitchError(401, 'No user for token');
  return { id: u.id as string, login: u.login as string, displayName: u.display_name as string };
}

export async function lookupChannel(cfg: TwitchConfig, login: string): Promise<ChannelInfo | null> {
  const token = await getAppToken(cfg);
  const users = await helix(cfg, token, `/users?login=${encodeURIComponent(login)}`);
  const u = users.data?.[0];
  if (!u) return null;
  const info: ChannelInfo = {
    id: u.id,
    login: u.login,
    displayName: u.display_name,
    live: false,
    viewerCount: null,
    title: null,
    gameName: null,
    profileImage: u.profile_image_url || null,
    offlineImage: u.offline_image_url || null,
  };
  return { ...info, ...(await streamStatus(cfg, u.id)) };
}

const boxArtCache = new Map<string, string | null>();

/** Box art for a category (Get Games), cached; sized for a poster. */
async function boxArtFor(cfg: TwitchConfig, token: string, gameId: string): Promise<string | null> {
  if (!gameId) return null;
  if (boxArtCache.has(gameId)) return boxArtCache.get(gameId)!;
  let url: string | null = null;
  try {
    const g = await helix(cfg, token, `/games?id=${encodeURIComponent(gameId)}`);
    const raw = g.data?.[0]?.box_art_url as string | undefined;
    url = raw ? raw.replace('{width}', '570').replace('{height}', '760') : null;
  } catch { url = null; }
  boxArtCache.set(gameId, url);
  return url;
}

export async function streamStatus(cfg: TwitchConfig, broadcasterId: string) {
  const token = await getAppToken(cfg);
  const streams = await helix(cfg, token, `/streams?user_id=${encodeURIComponent(broadcasterId)}`);
  const s = streams.data?.[0];
  return s
    ? { live: true, viewerCount: s.viewer_count as number, title: s.title as string, gameName: s.game_name as string, boxArt: await boxArtFor(cfg, token, s.game_id as string) }
    : { live: false, viewerCount: null, title: null, gameName: null, boxArt: null };
}

/**
 * The most-watched live channel that is safe to open for anyone: Get Streams (sorted by
 * viewers) minus streams flagged mature, then Get Channel Information to drop any channel
 * carrying content classification labels (those can put an age gate on the player).
 */
export async function topSafeStream(cfg: TwitchConfig): Promise<{ login: string; displayName: string; viewerCount: number } | null> {
  const token = await getAppToken(cfg);
  const streams = await helix(cfg, token, '/streams?type=live&first=50');
  const list = ((streams.data ?? []) as any[]).filter((s) => !s.is_mature);
  if (!list.length) return null;
  const query = list.map((s) => `broadcaster_id=${encodeURIComponent(s.user_id)}`).join('&');
  const channels = await helix(cfg, token, `/channels?${query}`);
  const labels = new Map<string, unknown[]>(
    ((channels.data ?? []) as any[]).map((c) => [c.broadcaster_id as string, (c.content_classification_labels ?? []) as unknown[]]),
  );
  const pick = list.find((s) => labels.has(s.user_id) && labels.get(s.user_id)!.length === 0);
  return pick ? { login: pick.user_login, displayName: pick.user_name, viewerCount: pick.viewer_count } : null;
}
