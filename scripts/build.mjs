// Build script for pomchat-cli.
// The Remotion composition (src/remotion/Root.tsx) is bundled by @remotion/bundler at render time.
// The Node side (CLI + export worker) is bundled by esbuild into dist/.
import { build } from 'esbuild';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

rmSync(dist, { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
};

await build({
  ...common,
  entryPoints: [path.join(root, 'src/cli/index.ts')],
  outfile: path.join(dist, 'cli.js'),
});

await build({
  ...common,
  entryPoints: [path.join(root, 'src/core/worker.ts')],
  outfile: path.join(dist, 'worker.js'),
});
