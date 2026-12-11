/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { pl } from './src/i18n/pl.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const language = mode === 'test' ? 'en' : env.VITE_APP_LANGUAGE ?? 'en';
  if (language !== 'en' && language !== 'pl') {
    throw new Error(`Unsupported VITE_APP_LANGUAGE "${language}". Expected "en" or "pl".`);
  }
  const target = env.API_PROXY_TARGET || 'http://localhost:3001';
  return {
    resolve: {
      alias: [
        { find: '@app', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
        { find: /^three$/, replacement: fileURLToPath(new URL('./node_modules/three/build/three.module.js', import.meta.url)) },
        { find: /^three\//, replacement: fileURLToPath(new URL('./node_modules/three/', import.meta.url)) },
        { find: /^react(?=\/|$)/, replacement: fileURLToPath(new URL('./node_modules/react', import.meta.url)) },
        { find: /^@react-three\//, replacement: fileURLToPath(new URL('./node_modules/@react-three/', import.meta.url)) },
        { find: 'dompurify', replacement: fileURLToPath(new URL('./node_modules/dompurify/dist/purify.es.mjs', import.meta.url)) },
      ],
    },
    plugins: [
      react(),
      {
        name: 'admin-document-language',
        transformIndexHtml: (html) => html
          .replace('<html lang="en">', `<html lang="${language}">`)
          .replace('PrintForge — Administration</title>', `${language === 'pl' ? pl['PrintForge — Administration'] : 'PrintForge — Administration'}</title>`),
      },
    ],
    // Modules only the slicing Web Worker and the lazily loaded model readers import: bundled up front,
    // so the dev server doesn't discover them on first use and reload the page (losing the work).
    optimizeDeps: {
      include: [
        'clipper-lib', 'fflate', 'three/examples/jsm/libs/fflate.module.js', 'three/examples/jsm/loaders/3MFLoader.js',
        'three/examples/jsm/loaders/STLLoader.js', 'three/examples/jsm/loaders/FontLoader.js', 'three/examples/jsm/utils/BufferGeometryUtils.js',
      ],
    },
    server: {
      port: 5174,
      strictPort: true,
      fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../shared', import.meta.url))] },
      proxy: { '/api': target, '/models': target },
    },
    preview: { port: 4174, strictPort: true, proxy: { '/api': target, '/models': target } },
    test: { environment: 'node', env: { VITE_APP_LANGUAGE: 'en' } },
  };
});
