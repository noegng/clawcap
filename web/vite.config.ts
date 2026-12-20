import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    // deployments/ and scripts/lib/ live one level up.
    fs: { allow: ['..'] },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
});
