import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  base: './',
  plugins: [preact()],
  build: { target: 'safari15', outDir: 'dist', chunkSizeWarningLimit: 2000 },
});
