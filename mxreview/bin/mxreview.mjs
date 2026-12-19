#!/usr/bin/env node
// The mxreview command (src/cli.mjs). Also the entry of the single executable (scripts/build-exe.mjs).
import { main } from '../src/cli.mjs';

main(process.argv.slice(2)).catch((e) => { console.error(`mxreview: ${e.message}`); process.exitCode = 1; });
