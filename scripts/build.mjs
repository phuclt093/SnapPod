import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const root = process.cwd();

// 1. Tạo icon PNG nếu chưa có
if (!fs.existsSync(path.join(root, 'build', 'icon.png'))) {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'gen-icons.mjs')], { stdio: 'inherit' });
}

// 2. Build Main & Preload (CommonJS cho Electron)
await esbuild.build({
  entryPoints: [
    path.join(root, 'src', 'main', 'main.ts'),
    path.join(root, 'src', 'main', 'preload.ts'),
  ],
  outdir: path.join(root, 'dist', 'main'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
});

// 3. Build Renderer scripts (Browser IIFE)
await esbuild.build({
  entryPoints: [
    path.join(root, 'src', 'renderer', 'toolbar.ts'),
    path.join(root, 'src', 'renderer', 'overlay.ts'),
    path.join(root, 'src', 'renderer', 'editor.ts'),
    path.join(root, 'src', 'renderer', 'recorder.ts'),
  ],
  outdir: path.join(root, 'dist', 'renderer'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  sourcemap: true,
});

// 4. Copy HTML & CSS sang dist/renderer
const rendSrc = path.join(root, 'src', 'renderer');
const rendOut = path.join(root, 'dist', 'renderer');
fs.mkdirSync(rendOut, { recursive: true });
for (const f of fs.readdirSync(rendSrc)) {
  if (f.endsWith('.html') || f.endsWith('.css')) {
    fs.copyFileSync(path.join(rendSrc, f), path.join(rendOut, f));
  }
}

// 5. Build unit tests
if (fs.existsSync(path.join(root, 'tests', 'core.test.ts'))) {
  await esbuild.build({
    entryPoints: [path.join(root, 'tests', 'core.test.ts')],
    outfile: path.join(root, 'dist', 'tests', 'core.test.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
  });
}

console.log('SnapPod build xong.');
