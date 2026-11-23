#!/usr/bin/env node
import { launch } from './launcher.mjs';

const code = await launch({
  distUrl: new URL('../dist/main.js', import.meta.url).href,
  writeErr: (text) => process.stderr.write(text),
});
if (code !== 0) process.exit(code);
