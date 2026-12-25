import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { transformSync as esbuildTransformSync } from 'esbuild';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const configDir = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);

function unwrapCssLayers(css: string): string {
  let out = '';
  let i = 0;
  const len = css.length;

  const skipQuotedOrComment = (start: number): number => {
    const ch = css[start];
    if (ch === '"' || ch === "'") {
      let j = start + 1;
      while (j < len) {
        if (css[j] === '\\') {
          j += 2;
          continue;
        }
        if (css[j] === ch) return j + 1;
        j++;
      }
      return len;
    }
    if (ch === '/' && css[start + 1] === '*') {
      const end = css.indexOf('*/', start + 2);
      return end === -1 ? len : end + 2;
    }
    return start + 1;
  };

  while (i < len) {
    if (
      css.startsWith('@layer', i) &&
      (i === 0 || /[\s{};]/.test(css[i - 1])) &&
      /[\s{]/.test(css[i + 6] || '')
    ) {
      let j = i + 6;
      while (j < len && css[j] !== '{' && css[j] !== ';') {
        j = skipQuotedOrComment(j);
      }
      if (j >= len) {
        out += css.slice(i);
        break;
      }
      if (css[j] === ';') {
        i = j + 1;
        continue;
      }
      // Find matching closing brace for this @layer block
      let depth = 1;
      const bodyStart = j + 1;
      j = bodyStart;
      while (j < len && depth > 0) {
        const ch = css[j];
        if (ch === '"' || ch === "'" || (ch === '/' && css[j + 1] === '*')) {
          j = skipQuotedOrComment(j);
          continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        j++;
      }
      const bodyEnd = depth === 0 ? j - 1 : j;
      out += unwrapCssLayers(css.slice(bodyStart, bodyEnd));
      i = j;
      continue;
    }

    const next = skipQuotedOrComment(i);
    out += css.slice(i, next);
    i = next;
  }

  return out;
}

function lowerCssForMobileBrowsers(css: string, fileName: string): string {
  const unlayered = unwrapCssLayers(css);
  try {
    const lightningcss = nodeRequire('lightningcss') as {
      transform: (opts: {
        filename: string;
        code: Uint8Array;
        minify?: boolean;
        targets?: Record<string, number>;
      }) => { code: Uint8Array };
    };
    const result = lightningcss.transform({
      filename: fileName,
      code: Buffer.from(unlayered, 'utf8'),
      minify: true,
      targets: {
        chrome: 80 << 16,
        safari: 13 << 16,
        firefox: 78 << 16,
        android: 80 << 16,
      },
    });
    return Buffer.from(result.code).toString('utf8');
  } catch {
    const result = esbuildTransformSync(unlayered, {
      loader: 'css',
      minify: true,
      target: ['chrome80', 'safari13', 'firefox78'],
    });
    return result.code;
  }
}

function mobileCompatCssAndHtmlPlugin(): Plugin {
  return {
    name: 'mobile-compat-css-and-html',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type === 'asset' && fileName.endsWith('.css')) {
          const source =
            typeof asset.source === 'string'
              ? asset.source
              : Buffer.from(asset.source).toString('utf8');
          asset.source = lowerCssForMobileBrowsers(source, fileName);
        }
      }
    },
    transformIndexHtml(html: string): string {
      return html.replace(
        /<link([^>]*?)\srel="stylesheet"([^>]*?)>/gi,
        (match) => match.replace(/\scrossorigin(?:="[^"]*")?/gi, '')
      );
    },
  };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export default defineConfig(() => {
  const rawVerification = (
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION ||
    process.env.VITE_GOOGLE_SITE_VERIFICATION ||
    ''
  ).trim();
  const verificationTokens = rawVerification
    ? rawVerification
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];

  return {
    base: '/',
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    build: {
      target: 'es2020',
      cssTarget: 'chrome80',
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'google-site-verification-meta',
        transformIndexHtml(html: string): string {
          if (verificationTokens.length === 0) {
            return html;
          }
          const tagsToInsert = verificationTokens
            .filter((token) => !html.includes(`content="${escapeHtmlAttr(token)}"`))
            .map(
              (token) =>
                `    <meta name="google-site-verification" content="${escapeHtmlAttr(token)}" />`
            );
          if (tagsToInsert.length === 0) {
            return html;
          }
          return html.replace('</head>', `${tagsToInsert.join('\n')}\n  </head>`);
        },
      },
      mobileCompatCssAndHtmlPlugin(),
      VitePWA({
        registerType: 'autoUpdate',
        manifestFilename: 'manifest.json',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'sw-share-target.js',
        ],
        manifest: {
          id: '/',
          name: 'KlasVault — Private Lecture Note Vault',
          short_name: 'KlasVault',
          description:
            'Offline-ready private lecture note vault, flashcards, Quant Lab, and AI study companion.',
          theme_color: '#0B1120',
          background_color: '#0B1120',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          share_target: {
            action: '/share-target',
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              title: 'title',
              text: 'text',
              files: [
                {
                  name: 'handout',
                  accept: [
                    'application/pdf',
                    '.pdf',
                    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    '.docx',
                    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                    '.pptx',
                    'text/plain',
                    '.txt',
                    'text/markdown',
                    '.md',
                    'text/csv',
                    '.csv',
                    'image/*',
                    '.png',
                    '.jpg',
                    '.jpeg',
                    '.webp',
                  ],
                },
              ],
            },
          },
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          importScripts: ['/sw-share-target.js'],
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/share-target$/,
            /^\/robots\.txt$/,
            /^\/sitemap\.xml$/,
          ],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
                cacheableResponse: { statuses: [0, 200] },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(configDir, 'dist');
          const srcAssets = path.resolve(configDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(configDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
