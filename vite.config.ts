import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages のサブパス (https://<user>.github.io/<repo>/) でも動くよう相対パスにする
  base: './',
})
