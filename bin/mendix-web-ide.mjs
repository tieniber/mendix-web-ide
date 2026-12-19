#!/usr/bin/env node
// mendix-web-ide [project-root | App.mpr] [--port 4317] [--app-url http://127.0.0.1:8080] [--lan]
// A read-only web IDE for a Mendix project. Checks Node first: the .mpr is read with node:sqlite.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`mendix-web-ide: Node ${process.versions.node} is too old; 22.5 or later is needed (node:sqlite).`);
  process.exit(2);
}
if (process.argv.includes('-h') || process.argv.includes('--help')) {
  console.log(`Usage: mendix-web-ide [project-root | App.mpr] [--port 4317] [--app-url http://127.0.0.1:8080] [--lan]

Opens a read-only web IDE on the Mendix project in the given folder (default: the current one).
  --port      where it listens (default 4317); one server per project
  --app-url   the running app, for "open in app" and flag screenshots (default http://127.0.0.1:8080)
  --project   the project, when not given first (a folder or an .mpr)
  --lan       also listen on the local network, so a paired phone can use /m/
An option it does not know is an error, not ignored.

Environment:
  MXIDE_PROJECT       the project, when none is given
  MXIDE_APP_URL       the running app, when --app-url is not given
  MXIDE_MENDIX        the Mendix CLI to use (default: mendix on PATH); off leaves it out
  MXIDE_RUNTIME_LOG   the running app's log, for its errors in the Problems tab
  MXIDE_CAPTURE_USER  the demo user who is signed in for a flag's pictures
  PW_DIR              a folder with node_modules/playwright, for those pictures

Flags from a terminal: mendix-web-ide-flags (list, show, start, ask, reply, done, wontfix, archive).`);
  process.exit(0);
}
try {
  await (await import('../server.mjs')).main();
} catch (e) {
  if (!e?.usage) throw e;
  console.error(e.stack);
  process.exit(2);
}
