import 'dotenv/config';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApiApp } from './server/createApiApp.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DEFAULT_CANONICAL_ORIGIN = 'https://klasvault.vercel.app';

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resolveRequestOrigin(req: Request): string {
  const rawHost =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
    req.headers.host ||
    '';
  const host = rawHost.split(',')[0]?.trim().toLowerCase() || '';
  if (!host || host.startsWith('localhost') || host.startsWith('127.0.0.1')) {
    return DEFAULT_CANONICAL_ORIGIN;
  }
  const protoHeader =
    typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'] : '';
  const proto = protoHeader.split(',')[0]?.trim().toLowerCase() === 'http' ? 'http' : 'https';
  return `${proto}://${host}`;
}

function applyRuntimeVerificationTags(html: string): string {
  const raw = (
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION ||
    process.env.VITE_GOOGLE_SITE_VERIFICATION ||
    ''
  ).trim();
  if (!raw) return html;
  const tokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  const toInsert = tokens
    .filter((token) => !html.includes(`content="${escapeHtmlAttr(token)}"`))
    .map(
      (token) =>
        `    <meta name="google-site-verification" content="${escapeHtmlAttr(token)}" />`
    );
  if (toInsert.length === 0) return html;
  return html.replace('</head>', `${toInsert.join('\n')}\n  </head>`);
}

function rewriteOriginReferences(text: string, targetOrigin: string): string {
  if (!targetOrigin || targetOrigin === DEFAULT_CANONICAL_ORIGIN) {
    return text;
  }
  return text.split(DEFAULT_CANONICAL_ORIGIN).join(targetOrigin);
}

async function startServer() {
  const app = createApiApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
      plugins: [
        {
          name: 'disable-hmr-client-ws',
          enforce: 'post',
          transform(code: string, id: string) {
            if (id.endsWith('vite/dist/client/client.mjs') || id.includes('@vite/client')) {
              return {
                code: code
                  .replace(
                    'transport.connect(createHMRHandler(handleMessage));',
                    '/* Vite HMR WebSocket disabled */'
                  )
                  .replace(
                    'else throw new SendBeforeConnectError("send was called before connect");',
                    'else return;'
                  ),
                map: null,
              };
            }
            return undefined;
          },
        },
      ],
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      const assetsDir = path.join(distDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        app.use(
          '/assets',
          express.static(assetsDir, {
            maxAge: '365d',
            immutable: true,
          })
        );
      }

      const indexHtmlPath = path.join(distDir, 'index.html');
      const robotsTxtPath = path.join(distDir, 'robots.txt');
      const sitemapXmlPath = path.join(distDir, 'sitemap.xml');

      const cachedIndexHtml = fs.existsSync(indexHtmlPath)
        ? fs.readFileSync(indexHtmlPath, 'utf8')
        : '';
      const cachedRobotsTxt = fs.existsSync(robotsTxtPath)
        ? fs.readFileSync(robotsTxtPath, 'utf8')
        : 'User-agent: *\nAllow: /\n\nSitemap: https://klasvault.vercel.app/sitemap.xml\n';
      const cachedSitemapXml = fs.existsSync(sitemapXmlPath)
        ? fs.readFileSync(sitemapXmlPath, 'utf8')
        : '';

      app.get('/robots.txt', (req: Request, res: Response) => {
        const origin = resolveRequestOrigin(req);
        res.setHeader('Cache-Control', 'no-cache');
        res.type('text/plain; charset=utf-8');
        res.send(rewriteOriginReferences(cachedRobotsTxt, origin));
      });

      app.get('/sitemap.xml', (req: Request, res: Response) => {
        const origin = resolveRequestOrigin(req);
        res.setHeader('Cache-Control', 'no-cache');
        res.type('application/xml; charset=utf-8');
        if (cachedSitemapXml) {
          res.send(rewriteOriginReferences(cachedSitemapXml, origin));
          return;
        }
        res.send(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${origin}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`
        );
      });

      app.get(['/sw.js', '/manifest.json'], (_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        next();
      });

      app.use(express.static(distDir, { index: false, maxAge: '5m' }));

      app.get('*', (req: Request, res: Response) => {
        const origin = resolveRequestOrigin(req);
        res.setHeader('Cache-Control', 'no-cache');
        if (cachedIndexHtml) {
          const html = applyRuntimeVerificationTags(
            rewriteOriginReferences(cachedIndexHtml, origin)
          );
          res.type('text/html; charset=utf-8').send(html);
          return;
        }
        res.sendFile(indexHtmlPath);
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KlasVault server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start KlasVault server:', err);
  process.exit(1);
});
