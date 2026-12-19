// Vercel entry point: the whole API (server/app.ts) as one serverless function.
// vercel.json rewrites /api/* and /auth/* here; Express sees the original path.
// Environment variables come from the Vercel project settings (no .env file).
import { app } from '../server/app.js';

export default app;
