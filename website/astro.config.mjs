import { defineConfig } from 'astro/config';
import tailwind from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const shared = new Map(
  [
    '../brand/authrook-black.svg',
    '../brand/favicon.svg',
    ...['overview', 'users', 'account'].map((view) => '../docs/assets/studio-' + view + '.png'),
  ].map((path) => [basename(path), readFileSync(new URL(path, import.meta.url))]),
);

export default defineConfig({
  site: 'https://authrook.com',
  devToolbar: { enabled: false },
  output: 'static',
  build: { inlineStylesheets: 'never' },
  vite: {
    plugins: [
      tailwind(),
      {
        name: 'authrook-shared-artwork',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const name = req.url?.slice(1);
            if (!shared.has(name)) return next();
            res.setHeader('Content-Type', name.endsWith('png') ? 'image/png' : 'image/svg+xml');
            res.end(shared.get(name));
          });
        },
        generateBundle() {
          for (const [fileName, source] of shared)
            this.emitFile({ type: 'asset', fileName, source });
        },
      },
    ],
  },
});
