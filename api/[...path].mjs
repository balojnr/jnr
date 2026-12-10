let cachedApp = null;

async function getApiApp() {
  if (!cachedApp) {
    const mod = await import('./_serverApp.mjs');
    cachedApp = mod.createApiApp();
  }
  return cachedApp;
}

export default async function handler(req, res) {
  try {
    const app = await getApiApp();
    app(req, res);
  } catch (error) {
    console.error('Vercel API handler error:', error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : 'API initialization error.',
          code: 'SERVER_INIT_ERROR',
        })
      );
    }
  }
}
