// Long-running Node server: the API (server/app.ts) plus, in production, the built site.
// Used by `npm run dev` (with Vite in front) and `npm start` on any Node host.
// On Vercel the same app runs as a function instead (api/index.ts).
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Imported after dotenv has loaded .env, because app.ts reads its config at import time.
const { app, configured, presenceKind } = await import('./app.js');

// API_PORT in dev (PORT is often set for the web dev server by tooling); PORT is honoured in production.
const PORT = Number(process.env.API_PORT ?? (process.env.NODE_ENV === 'production' ? process.env.PORT : undefined) ?? 8787);

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false }));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`[ttv_space] API on http://localhost:${PORT}  (Twitch credentials: ${configured ? 'configured' : 'NOT configured - demo / player-only'}; hall presence: ${presenceKind})`);
});
