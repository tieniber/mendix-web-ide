#!/usr/bin/env node
// mendix-web-ide-flags <list|show|start|ask|reply|done|wontfix> …  — the flag helper the /work-flags skill uses.
globalThis.__MXIDE_FLAGS_CLI = true;
await import('../flags.mjs');
