import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  build: {
    // Fonts always ship as files: the shell's CSP allows font-src 'self' only, so an inlined
    // data: font (KaTeX_Size3, under the 4 KB default) was blocked and tall delimiters fell back.
    // Modelled icons ship as files too: inlined, all four looks would add 700 KB to the stylesheet.
    assetsInlineLimit: (filePath) => (/\.(woff2?|ttf|otf|eot)$|icons[\\/]modelled[\\/]/i.test(filePath) ? false : undefined),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        // Browser dev mode: if the backend was started with DUNNELENS_TOKEN, the proxy adds it.
        headers: process.env.DUNNELENS_TOKEN
          ? { Authorization: `Bearer ${process.env.DUNNELENS_TOKEN}` }
          : undefined
      }
    }
  }
});