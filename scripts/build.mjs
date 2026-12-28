// Bundles the three Electron entry points with esbuild.
import { build } from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
const ORT_FILES = fs.readdirSync('node_modules/onnxruntime-web/dist').filter((f) => f.startsWith('ort-wasm-simd-threaded.asyncify.'));
const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'es2022' };

await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload/index.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'dist/renderer/app.js', platform: 'browser', format: 'iife' }),
  // The see-through window that marks are drawn in.
  build({ ...common, entryPoints: ['src/overlay/preload.ts'], outfile: 'dist/overlay/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/overlay/overlay.ts'], outfile: 'dist/overlay/overlay.js', platform: 'browser', format: 'iife' }),
  // On-device speech recognition runs in a module worker.
  build({ ...common, entryPoints: ['src/renderer/voice-worker.ts'], outfile: 'dist/renderer/voice-worker.js', platform: 'browser', format: 'esm', logOverride: { 'empty-import-meta': 'silent' } }),
]);
fs.copyFileSync('src/renderer/mic-worklet.js', 'dist/renderer/mic-worklet.js');
// The WebAssembly runtime the speech models run on.
fs.mkdirSync('dist/renderer/ort', { recursive: true });
for (const file of ORT_FILES) fs.copyFileSync(`node_modules/onnxruntime-web/dist/${file}`, `dist/renderer/ort/${file}`);
fs.copyFileSync('src/renderer/index.html', 'dist/renderer/index.html');
fs.copyFileSync('src/renderer/styles.css', 'dist/renderer/styles.css');
fs.copyFileSync('src/overlay/overlay.html', 'dist/overlay/overlay.html');
fs.copyFileSync('src/overlay/overlay.css', 'dist/overlay/overlay.css');
