// Types shared by the browser and the server. Everything here is plain data.

export interface ChatMessage {
  /** Twitch chat message id (EventSub `message_id`). Used for dedupe and deletion. */
  id: string;
  userId: string;
  login: string;
  displayName: string;
  color: string;
  /** Plain text only. Never rendered as HTML. */
  text: string;
  /**
   * The message split into text and Twitch emotes (from EventSub `message.fragments`),
   * so bubbles can draw emote images. Absent: just `text`.
   */
  parts?: MessagePart[];
  ts: number;
}

/** A run of plain text, or an emote: its Twitch emote id and its code (e.g. "Kappa"). */
export type MessagePart = { t: string } | { emote: string; code: string };

/** The image URL for a Twitch emote id (Twitch's public emote CDN, which allows CORS). */
export function emoteUrl(id: string): string {
  return `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0`;
}

export interface Participant {
  userId: string;
  login: string;
  displayName: string;
  seat: number;
}

export interface ChannelInfo {
  id: string;
  login: string;
  displayName: string;
  live: boolean;
  viewerCount: number | null;
  title: string | null;
  gameName: string | null;
  /** Images from Twitch's API for the hall's posters (Twitch CDN URLs, or null). */
  profileImage?: string | null;
  offlineImage?: string | null;
  boxArt?: string | null;
}

export type ChatState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'auth_required'
  | 'not_configured'
  | 'error'
  | 'disconnected';

/** Events relayed from the server to the browser over Server-Sent Events. */
export type RoomEvent =
  | { type: 'status'; state: ChatState; detail?: string }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'delete'; messageId: string }
  | { type: 'clear_user'; userId: string }
  | { type: 'clear' }
  | { type: 'presence'; participants: Participant[] }
  | { type: 'stream'; live: boolean; viewerCount: number | null; gameName?: string | null; boxArt?: string | null; title?: string | null };

export const HALL_SEATS = 48;
