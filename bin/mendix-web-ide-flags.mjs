#!/usr/bin/env node
// mendix-web-ide-flags <list|show|start|ask|reply|done|wontfix> …  — the flag helper the /work-flags skill uses.
globalThis.__MXIDE_FLAGS_CLI = true;
try {
  await import('../flags.mjs');
} catch (e) {
  if (!e?.usage) throw e;
  console.error(e.stack);
  process.exit(2);
}
