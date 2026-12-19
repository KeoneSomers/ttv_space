# ttv_space

**Watch a Twitch stream in 3D, and see its audience as a crowd around you.**

ttv_space puts a live Twitch channel on the big screen of a cosy 3D theatre. You walk around in first person, and every viewer the stream has becomes a figure in the stands. A stream with 50 viewers fills a few rows of a small hall. One with 50,000 grows into a towering arena. Chat pops up as speech bubbles over people in the crowd, and the stream itself plays in Twitch's **official player**, framed on the screen.

Built with Three.js, TypeScript and Vite, plus a small Node server for Twitch chat and sign-in.

## What you can do

- **Watch any live channel in 3D.** Type a channel name or twitch.tv URL into the top bar, or share a link like `/?channel=NAME`. With no channel in the link, it opens the most-watched live stream that isn't age-restricted.
- **Walk around the theatre.** Use WASD to walk, Shift to run and Space to jump, and click to look around with the mouse. You can climb the stadium stairs, jump onto the stage and walk right up to the screen. Press **R** for a full-screen view of the stream, or **T** for a theatre view.
- **See the audience to scale.** There is one figure per viewer, up to 120,000. The stadium adds tiers and the room grows as the viewer count rises, in real time. Wall lamps, ceiling lights, beams and raised theatre-style sections give you a sense of how big it really is. The crowd sways, shuffles and jumps.
- **See chat happen in the room.** Every chat message appears as a bubble over a random person in the crowd, with Twitch emotes drawn inline. The same chatter keeps the same figure. A chat display beside the stage shows the live feed, and deleted or cleared messages disappear as they do on Twitch.
- **Join the hall yourself.** Sign in with Twitch and press **J** to appear in the front rows as a named figure. Your chat messages then show over your own head, and other people in the same room see you too.
- **Hang out.** There is a lounge in front of the stage with couches, beanbags and rugs. Decor around the room comes from the channel: the current game's box art, the channel's banner and profile picture, and a marquee with the channel name. Two scoreboards show the live viewer count.
- **Play/pause and mute from anywhere** with **P** and **M**. Optional volume falloff (**V**) quietens the stream as you walk away from the screen.
- **Try it with no setup.** Demo mode (`/?demo=1`) simulates a channel, chat and viewers, with keys to grow the crowd ×10.

It never captures, restreams or re-encodes the video. The stream plays in Twitch's own embed, with its controls and ads intact. Your Twitch password is never asked for, the Twitch client secret stays on the server, and no chat is stored.

## Quick start

```bash
npm install
npm run dev          # API server on :8787 + Vite on :5173
```

Then open:

- Demo: <http://localhost:5173/?demo=1>
- Real room: <http://localhost:5173/?channel=CHANNEL> (the player works even without credentials; chat needs the setup below; mature-audience channels: see below)

Other commands:

```bash
npm test             # unit + end-to-end tests (no credentials or network needed)
npm run typecheck
npm run build        # production bundle in dist/
npm start            # production: server serves dist/ and the API on one port
```

## Twitch setup (real chat, sign-in, live status)

1. Go to <https://dev.twitch.tv/console/apps> and click **Register Your Application**.
   - **Name:** anything unique
   - **OAuth Redirect URLs:** `http://localhost:5173/auth/callback` for dev. Add your HTTPS production URL later, e.g. `https://your.domain/auth/callback`.
   - **Category:** Website Integration
   - **Client type:** Confidential
2. Copy `.env.example` to `.env` and fill in `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. Set `TWITCH_REDIRECT_URI` to exactly one of the registered redirect URLs.
3. Restart `npm run dev`. The top bar now shows **Sign in with Twitch**.

### Scopes and APIs used

| Purpose | API | Auth |
|---|---|---|
| Validate a channel, live state, viewer count | Helix `Get Users`, `Get Streams` | App access token (client credentials, server-side) |
| Read chat | EventSub WebSocket: `channel.chat.message`, `channel.chat.message_delete`, `channel.chat.clear_user_messages`, `channel.chat.clear` | Signed-in user's token with **`user:read:chat`** |
| Send chat (optional) | Helix `Send Chat Message` as the signed-in user | **`user:write:chat`**, only requested when `ENABLE_CHAT_SEND=1` |

Each browser tab opens its own EventSub WebSocket straight to Twitch. Opening one needs no token. When Twitch welcomes the socket, the tab sends its session ID to the server (`POST /api/eventsub/subscribe`). The server then creates the four chat subscriptions with the signed-in user's token, so the token never reaches the page. When the tab closes or switches channel, its socket closes and Twitch drops its subscriptions. Twitch allows only a few WebSocket connections per user, so the cleanup matters.

The server is stateless, which is what lets it run as a Vercel function:
- **Sessions** live in an encrypted, httpOnly cookie (AES-256-GCM). Page scripts can't read it, and it can't be forged.
- **The viewer count** is polled from the server every 60 s.
- **Hall presence** is kept in Upstash Redis when configured, or in memory otherwise.
- **Chat** never passes through the server at all.

**Get Chatters is not used.** It needs broadcaster or moderator rights and returns a delayed list of chat connections, not video viewers. The app never tries to identify lurkers.

### Embed domains (parent) and HTTPS

The official player is loaded from `https://player.twitch.tv/js/embed/v1.js` with `parent` set to the page's hostname at runtime. Twitch requires that:

- the page is served over **HTTPS**, except `localhost`, which works for development;
- every domain that hosts the page is passed as `parent`. If you serve the app from several hostnames, each one is handled automatically because the value comes from `location.hostname`. Twitch rejects IP-address hosts, so use a real domain;
- the player is at least **400×300**. The app enforces this in every layout.

## How it works

### The player lives on the theatre screen

The Twitch player is the real embed iframe in the DOM. Three.js `CSS3DRenderer` places it in 3D exactly on the stage screen, so it keeps its perspective as you walk around. There is no flat view and no floating or docked player.

- The iframe is always laid out at **1280×720**, above Twitch's 400×300 minimum. How big it looks depends on how close you stand: press **T** (Theatre view) for a square-on view.
- The 3D scene is drawn in a click-through WebGL canvas **above** the player, with the screen rendered as a transparent hole. So the player shows exactly where the screen is visible, and anything in front of the screen (speakers, people, speech bubbles) correctly covers it, as in a real theatre. Clicks pass through the canvas, so the visible part of the player stays clickable.
- When the screen is behind you, the player is set to `visibility: hidden` (CSS 3D transforms break for elements behind the camera). It keeps playing, audio included, and reappears when you turn back.
- It is never captured, proxied, restreamed or painted onto a WebGL texture, and its controls and ads are never hidden.

### Screen layout

- **Top bar**: the site name on the left, your Twitch sign-in on the right, and a **channel search bar** in the middle. It shows "Watching", the current channel and its live/offline state. Click it, type another channel or twitch.tv URL, and press Enter or the magnifying-glass button to switch rooms.
- **Everything else is in the hall.** Top left: the chat connection state. Bottom left: the hotkey list, which shows each toggle's current state. Press **H** to hide it. The viewer count is on the scoreboards in the room.
- Chat appears only in the 3D world: on the chat display beside the screen and as speech bubbles.

### Hotkeys

All hotkeys work from anywhere in the hall: you don't need to point at anything. They are ignored while you type in a text field.

| Key | Does |
|---|---|
| Click the hall | Mouse-look (no button held). **Esc** gives the cursor back |
| **WASD** / arrows | Walk and strafe; **←/→** turn |
| **Shift** | Run |
| **Space** | Jump, about 1.2 m: enough to get onto the stage |
| **T** | Theatre view: square-on, framing the screen and the chat display |
| **R** | Screen view: square-on, the screen filling the view (where you start) |
| **P** | Play/pause the stream (see below) |
| **M** | Mute/unmute the stream |
| **J** | Join or leave the hall (signed-in users; always in demo) |
| **G** | Go to my spot in the crowd (once joined) |
| **Enter** | Chat box (when sending is enabled, or in demo). Enter sends, Esc cancels |
| **V** | Volume falloff on/off |
| **C** | Fictional crowd on/off |
| **L** | Copy the room link |
| **H** | Show/hide the hotkey list |
| **1–6** (demo) | New chat line, participant speaks, delete latest, clear latest user, clear chat, drop connection |
| **7 / 8** (demo) | Simulated viewers ×10 / ÷10, to watch the stadium grow and shrink |

Walking bobs the view gently, and landing from a jump dips it. The floor has heights: you walk up steps of up to 0.5 m (the stadium tiers), the 1 m stage needs a jump, and you drop off edges. On the stage you can walk right up to the screen and the chat display. Speakers and the chat display's frame are solid. You can walk through the crowd.

**Visiting with no channel.** If the link names no channel (just the site's address), the server picks the most-watched live stream that isn't age-restricted. It takes the top 50 from Get Streams and drops any marked mature. It then drops any channel whose Get Channel Information has content classification labels, because those can put an age gate on the player. It opens that room, so a shared link to the site always lands on something playing. The pick is cached for two minutes. Without server credentials you get the landing screen as before.

**The room.** There are three exits, which are always closed: one at the top of the stadium's centre aisle (or the middle of the back wall when there's no stadium) and one on each side wall. The stands are walled in from floor to ceiling, at the back and at both ends, so you can't see or walk under or behind them. The lights hang from the ceiling on cables: a lighting truss over the front rows carries the stage lights, and pendant lamps hang over the seats and the side floors.

**A sense of scale.** However big the arena grows, the same landmarks repeat at fixed real-world spacing, so you can judge its size: pilasters every ~9 m along the walls, wall lamps with soft light pools on every 6 m level, a glowing cornice where the walls meet the ceiling, faint bands marking each wall level, ceiling beams every 12 m with a 7 m grid of downlights, step lights up both sides of the aisle, and a glowing band on every fifth tier. Far parts fade into a faint purple haze instead of black. These are instanced, so a huge arena only adds a handful of draw calls.

**Decor from the channel.** The posters use the channel's own images from Twitch's API:
- the current category's box art beside the screen, with a NOW PLAYING plate (Get Games);
- the channel's offline banner on the left wall;
- the profile picture above the right exit (Get Users).

They load straight from Twitch's image CDN, which allows this. The box art updates when the category changes, at the 60-second poll. A marquee over the screen shows the channel name. Demo mode, or no server credentials, shows placeholder art. There is a neon chat-bubble sign and a memorabilia corner: two fictional arcade cabinets, a trophy, beanbags and plants, and a glass case with a small original robot mascot. These are original designs, not Twitch's logo.

**You start in Screen view, so your first click starts the stream.** The camera opens square-on with the screen filling the view, so your first click lands on the player's ▶. Straight after that click, the hall takes keyboard focus back, so the hotkeys work at once. It also captures the mouse for looking around, where the browser allows that straight after a click in the player. If it doesn't, click the hall once more. Later clicks on the player (after Esc, to use its controls) are left alone.

**Starting the stream takes one click on ▶.** While the player is on the 3D screen, Twitch's embed starts playing only when you click the player itself. It refuses autoplay and scripted play/pause unless the player is flat and fully uncovered, and it pauses autoplayed video as soon as that stops being true. A stream started by your click keeps playing as you walk around. The app never fakes that click, so:
- when a room opens and nothing is playing, a **step-by-step guide** appears at the bottom of the view. Step 1 is "press Esc to get your mouse cursor back", ticked off automatically once the cursor is free. Step 2 is "click the ▶ on the big screen", and a pulsing "Click ▶ here" ring sits right over the player's ▶. If you've turned away, it tells you to press R to face the screen. The guide replaces the hotkey list while it is up, takes no clicks itself, and disappears with a "Playing!" message as soon as the stream starts;
- **P** when nothing is playing frees the cursor and moves you to Theatre view, so you can click ▶ straight away;
- **P** while playing pauses by unloading the player, and **P** again reloads it and asks for the click. For a live stream, that resumes at live;
- **M** mutes and unmutes directly, which Twitch allows.

To use the player's other buttons (quality, settings, the mature-content gate), press **Esc** and click the player. Clicking the player gives it keyboard focus, so its own shortcuts work there; click the hall to walk again.

### Crowd (capped at 48 seats)

| Avatar | Meaning |
|---|---|
| Coloured, named | **Participants**: signed-in users who pressed **J** (join the hall) in this room. They stand in the front-centre spots of the crowd (the server assigns one of 48). Their Twitch messages are matched by **Twitch user ID** and show as bubbles over them. A joined tab sends a heartbeat every 20 s, and a spot expires 45 s after the last one, so closing the tab leaves the hall. Other people see joins within about 8 s, which is how often the list is polled. Presence is kept in Upstash Redis when configured (needed on Vercel), or in the server's memory otherwise. |
| A lit-up figure in the audience | **Chatters**: Twitch chatters who have *not* joined the hall. Each message appears as a bubble ("name: message", with Twitch **emotes** drawn inline, as they are on the stage chat display) over a figure picked at random from anyone in the audience, which lights up cyan while it shows (8 s). A chatter keeps the same figure while no one else holds it. When every figure is taken, a random one is used. Distant bubbles are drawn larger, so they stay readable anywhere in a huge arena. Emotes come from EventSub's message fragments: the server passes on only an emote's id and code. The browser loads the image from Twitch's public emote CDN, which allows cross-origin use. |
| Muted colours, unnamed | **Fictional crowd**: one figure per Twitch-reported viewer, so you can see how many people are watching. The arcs start on the hall floor about 4 m from the stage, leaving an open **hangout space** in front of it: rugs, beanbags, couches, poufs, coffee tables, plants and floor lamps on either side of the aisle. The arcs fill the rest of the semicircle. They carry on up a procedural **stadium**, each row raised above the one in front so the back rows can still see. Like a real theatre, the tiers come in sections of five rows. Each section ends in a walkway landing, and the next starts 0.9 m higher behind a lit parapet. Stairs in the centre aisle climb each landing, in steps you can walk up. It fills front to back and grows (more tiers, a taller hall) or shrinks as the count changes. The server polls the count every 60 s; demo mode drifts it every few seconds. Each figure has a slightly random position, size and turn, so there are no grid lines. They sway, and about a third of them jump now and then. The motion runs in the vertex shader, so the whole crowd is one instanced draw call, capped at 120,000 figures. Joined people stand in the front-row spots in place of a figure and count toward the total. Without a viewer count (no server credentials), 150 figures are shown. Turn the fictional crowd off with **C**. |

The viewer count is on two **scoreboards** on the front wall, one on each side of the stage: "LIVE VIEWERS" and the number ("DEMO VIEWERS" in demo, "OFFLINE" when offline). The page UI only shows the chat connection state.

### Chat

- The 3D chat display (right of the stage screen, angled toward the middle of the room) shows a bounded live feed (last 60 messages) as **plain text** drawn with canvas `fillText`, never HTML, with emotes drawn inline as images.
- Message deletion, clearing a user's messages and clearing the channel are applied to the chat display and the bubbles.
- Messages are deduplicated by EventSub message ID and Twitch message ID in the browser. A delete that arrives before its message still blocks that message.
- Reconnection uses exponential backoff with jitter:
  - The browser's EventSub socket handles keepalive timeouts and `session_reconnect` migration (no resubscribe needed).
  - After a drop, it does a full resubscribe through the server.
- No chat is stored. Chat goes straight from Twitch to the browser, which keeps only the in-memory buffer.

### Audio

- The stream's real audio stays in the official player.
- **Volume falloff** (opt-in, **V**) lowers the Twitch player's own volume as you walk away from the screen, using the player's documented `setVolume`. This is not positional stream audio: the app never extracts or reroutes the iframe's audio. Turning it off restores your volume.

## Mature-audience channels

Channels marked for mature audiences show Twitch's own gate inside the player. Twitch decides whether to let you through, based on **your twitch.tv login in that browser**. That login is a twitch.tv cookie, which the embedded player only sees if the browser lets the iframe use third-party cookies.

- **ttv_space's "Sign in with Twitch" cannot unlock the player.** It is OAuth for chat and hall presence, and Twitch offers no way to pass a login into an embed.
- **The app will never ask for your Twitch username or password.** Entering them anywhere except twitch.tv is unsafe and against Twitch's rules.

If the gate won't let you through:

1. Open the app in a normal browser (Chrome, Edge or Firefox), not an embedded preview pane.
2. Sign in at <https://www.twitch.tv> in a normal tab in the same browser.
3. Allow third-party cookies for twitch.tv:
   - **Chrome / Edge:** Settings → Privacy → Third-party cookies → *Sites allowed to use third-party cookies* → add `[*.]twitch.tv`.
   - **Firefox:** Enhanced Tracking Protection → set exceptions for your app's site.
4. Reload the room and use the gate's own button inside the player.

Some regions also require Twitch age verification for mature content. That has to be completed on twitch.tv.

## Configuration (`.env`)

| Variable | Default | Notes |
|---|---|---|
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | none | Required for real chat, sign-in and channel validation |
| `TWITCH_REDIRECT_URI` | `<this site>/auth/callback` | Optional. If unset, it is built from the address the site was visited on. Whatever it ends up as must be registered in the Twitch console |
| `API_PORT` | `8787` | API port in dev. In production, `PORT` is used if `API_PORT` is unset |
| `ENABLE_CHAT_SEND` | `0` | `1` adds the `user:write:chat` scope and a send box |
| `SESSION_SECRET` | derived from the client secret | Optional. The key for the encrypted session cookie. Changing it signs everyone out |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL`, `KV_REST_API_TOKEN`) | none | Optional. Shared store for "join the hall". Needed on Vercel; without it, presence is per server instance |



## Hosting

### Vercel (recommended)

The whole app runs on Vercel, including chat, sign-in, viewer counts and "join the hall". The site is built by Vite, and the API runs as one serverless function (`api/index.ts`), routed by `vercel.json`.

1. **Import the repo.** On vercel.com: **Add New → Project**, pick `ttv_space`, and keep the defaults. Don't deploy yet; open **Environment Variables** first.
2. **Add the Twitch keys.** Use the same values as your local `.env`:
   - `TWITCH_CLIENT_ID`
   - `TWITCH_CLIENT_SECRET`
3. **Deploy.** Note the address Vercel gives you, e.g. `https://ttv-space.vercel.app`.
4. **Register the sign-in URL with Twitch.** In the [Twitch developer console](https://dev.twitch.tv/console/apps), open your app and add `https://YOUR-VERCEL-ADDRESS/auth/callback` as an OAuth Redirect URL, next to the localhost one. Twitch only sends sign-ins back to registered URLs.
5. **Add the hall-presence store** (for "join the hall"). In the Vercel project: **Storage → Create Database → Upstash for Redis** (free tier), and connect it to the project. This adds its environment variables for you. Then **redeploy** (Deployments → ⋯ → Redeploy) so the function picks them up.

That's it. Visiting the bare address opens the top safe live stream. Sign-in, chat bubbles, live viewer counts and joining the hall all work. Every visitor signs in with their own Twitch account.

Notes:
- Don't set `TWITCH_REDIRECT_URI` on Vercel. Left unset, it follows whatever address the site is visited on, so it works for preview deploys too, as long as that address is registered with Twitch. If you add a custom domain, register `https://your-domain/auth/callback` as well.
- Each viewer's browser polls the API: the viewer count every 60 s, and the hall list every 8 s (20 s heartbeats while joined). That's comfortably inside Vercel's free tier for sharing with friends. For big audiences, keep an eye on function invocations in Vercel's usage page.
- Never commit `.env`; it is git-ignored. Secrets go in Vercel's Environment Variables.

### Any Node host

Railway, Render, Fly.io or your own server also work:
1. Build command `npm install && npm run build`; start command `npm start`. One process serves the site and the API on `PORT`.
2. Set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`, and register `https://your-domain/auth/callback` with Twitch.
3. Presence stays in memory, which is fine for a single instance. Add the Upstash variables if you run more than one.

## Tests

`npm test` runs:

- `tests/channel.test.ts`: channel/URL parsing and backoff.
- `tests/store.test.ts`: dedupe, bounded buffer, delete, clear-user, clear, delete-before-message, and reset on channel switch.
- `tests/eventsub.test.ts`: the EventSub client against a local WebSocket server. Covers welcome → subscribe, duplicate delivery, `session_reconnect` migration, drop → backoff → resubscribe, auth failure, and keepalive timeout.
- `tests/server.e2e.test.ts`: the **real server** against a mock Twitch (OAuth + Helix + EventSub). Covers the sign-in code flow (no tokens reach the browser), channel validation, the encrypted session cookie (not forgeable, no tokens inside readable form), the 4 chat subscriptions created for a browser-held EventSub socket with the correct condition and session ID, chat/delete/clear-user/clear mapped with duplicates dropped, resubscribe after a dropped socket, and hall join / heartbeat / list / leave.

In the browser, `window.__t3d` exposes `store`, `crowd`, `state` and (in demo mode) `demo` for manual checks.

## Out of scope for v1

Multi-hall navigation, accounts beyond Twitch opt-in, payments, custom room builders, and real-time movement sync between participants (participants stand in fixed spots).
