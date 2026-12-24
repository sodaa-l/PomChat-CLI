#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.resolve(here, '..', 'dist', 'cli.js');

if (!fs.existsSync(cliEntry)) {
  process.stderr.write(
    `pomchat-cli is not built yet (missing ${cliEntry}).\n` +
    'Run "npm install && npm run build" in the pomchat-cli package directory first.\n',
  );
  process.exit(1);
}

await import(pathToFileURL(cliEntry).href);
