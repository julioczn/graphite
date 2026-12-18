import type { UserConfig } from 'vite' with { 'resolution-mode': 'import' }
// A namespace import: this package is CommonJS, so TypeScript resolves 'vite'
// to its CJS entry, typed `any` (the config's type comes from the line above).
import * as vite from 'vite'
import vue from '@vitejs/plugin-vue'

export default vite.defineConfig({
  // `{}`: from this CommonJS file TypeScript sees the plugin's CJS entry, which wants the options.
  plugins: [vue({})],
  base: './',
  server: { port: 5199, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
} satisfies UserConfig)
