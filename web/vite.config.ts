import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Relative asset paths: the same build works at the site root (Docker) and under a subpath (GitHub Pages).
  base: './',
  plugins: [react()],
  // @ffmpeg/ffmpeg starts its worker via new URL('./worker.js', import.meta.url); pre-bundling breaks that path.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
})
