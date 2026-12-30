import type { IncomingMessage, ServerResponse } from 'node:http';

type ExpressHandler = (req: IncomingMessage, res: ServerResponse) => unknown;

let cachedHandler: ExpressHandler | null = null;
let initError: string | null = null;

async function getHandler(): Promise<ExpressHandler | null> {
  if (cachedHandler) return cachedHandler;
  if (initError) return null;
  try {
    const mod = await import('../src/serverApp.js');
    cachedHandler = mod.createApp() as ExpressHandler;
    return cachedHandler;
  } catch (err) {
    initError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error('Failed to initialize Express app on Vercel:', err);
    return null;
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getHandler();
  if (!app) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: initError || 'Server failed to initialize.',
      })
    );
    return;
  }

  try {
    return app(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: err instanceof Error ? err.message : 'Unexpected server error.',
      })
    );
  }
}
