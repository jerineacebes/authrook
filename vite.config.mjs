import {defineConfig} from 'vite';

// Resolve the two CSS logo URLs. Only Rust’s explicit asset list is served.
export default defineConfig({
  root: 'src/admin/dashboard',
  publicDir: '../../../brand',
  build: {
    outDir: '../../../.studio-build',
    copyPublicDir: false,
    emptyOutDir: true,
    rolldownOptions: {
      onLog(level,log,defaultHandler) {
        if (log.code !== 'MODULE_LEVEL_DIRECTIVE') defaultHandler(level,log);
      },
      input: 'src/admin/dashboard/main.tsx',
      output: {entryFileNames: 'studio.mjs', assetFileNames: asset => asset.names.includes('geist.woff2') ? 'geist.woff2' : 'studio.[ext]'}
    }
  }
});
