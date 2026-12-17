// Copies MediaPipe's WebAssembly runtime out of node_modules into public/ so it
// is served from the SAME origin and the SAME version as the JS package we
// installed (no CDN, no version drift). Runs automatically via `postinstall`
// and `prebuild` in package.json.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const dest = resolve(root, 'public/mediapipe-wasm');

if (!existsSync(src)) {
  console.warn('[copy-mediapipe-wasm] source not found, skipping:', src);
  process.exit(0);
}
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log('[copy-mediapipe-wasm] copied', src, '->', dest);
