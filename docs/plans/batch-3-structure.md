# Batch 3: structure

Larger work, one PR per step, each leaving behaviour as it was unless the step says otherwise.

## Step 1: split the server, make it startable from a test, add CI (done)

`server.mjs` held about twelve concerns in 1,100 lines and listened as soon as it was imported.

| Module | Holds |
|---|---|
| `server.mjs` | the router, `createServer()` and `start()`; nothing runs on import |
| `server/http.mjs` | `send`, `readBody`, `bad`, the cross-site check |
| `server/git.mjs` | running git, a file at a revision, day and commit diffs, recent commits, the commit that names a flag, which files a review may show |
| `server/describe.mjs` | a document as text, the consistency check, a flag's snapshot |
| `server/runtime-log.mjs` | errors from the running app's log |
| `server/widgets.mjs` | widget names per page, tap routes to a page, resolving a click in the running app |
| `server/shots.mjs` | before and after pictures, and the timer that takes them |
| `server/feedback.mjs` | the in-app feedback endpoints' logic and their CORS rule |
| `server/ask.mjs` | "Ask about this" |
| `server/access.mjs` | who can access a document or entity |
| `server/assets.mjs` | the preview's theme assets, the UI stamp |
| `server/pairing.mjs` | phone sessions, pairing codes, what counts as this machine |

- `bin/mendix-web-ide.mjs` calls `start()`; `node server.mjs` still works.
- `project.mjs` still resolves the project when it is imported. Every module reads its constants
  at the top level, and a test sets `MXIDE_PROJECT` before importing, so changing that buys little.
- Tests start the server on a free port over the fixture project (now a git repository) and
  cover: the tree, a unit, search, flags (create, update, delete), the cross-site check, pairing
  (a wrong code, the lock after five), and a commit diff.
- CI: `.github/workflows/test.yml` runs the tests on Node 22 and 24.

Taking a picture (`server/shots.mjs` starting `capture.mjs`) was checked by hand as far as the
sign-in page; a whole capture needs the project's app running, and no test covers it.

## Step 1b: move the shared code out of `public/` (done)

- `shared/` holds `text.js`, `steps.js`, `canon.js`, `pagetree.js` and a new `widgets.js`: what a
  widget is, its text and kind, and a data type's name, taken out of `public/diagrams.js` (which
  still exports them for the pages that import them from there). No file in `shared/` imports
  from `public/`, and the server imports nothing from `public/`.
- Served at `/shared/`, counted in the UI stamp, listed in `package.json` `files`.
- Found on the way and fixed: a phone that was not paired yet could load `/m/m.js` but not the
  files it imports from the folder above (`preview.js`, `diagrams.js`), which answered with a
  redirect, so the pairing form could not draw. An unpaired device may now fetch the IDE's own
  `.js` and `.css` (never `/api/`, `/appasset/` or `/resources/`). A test covers it; it was not
  tried on a real phone.

## Step 2: get synchronous work off the request path (done)

Measured first, on a 1,411-unit project, to see what actually holds up an answer:

| | before | after |
|---|---|---|
| first index (at start, before listening) | 1,430 ms | unchanged |
| index again after a change, nothing to re-read | 18 ms | 17 ms |
| tap routes to a page, first call after any model change | 772 ms | 1 ms |
| tree, search, usages | 20, 20, 2 ms | unchanged |

- **Tap routes** decoded every flow and page on the first call after each model change. The
  index now keeps each flow's shows and calls and each widget that opens something
  (`summarize` in `model.mjs`); `server/widgets.mjs` reads no document. Same routes as before on
  535 pages in three projects.
- **The app's log** was read whole on every change, and a running app changes it constantly.
  `server/runtime-log.mjs` reads once, then only what was added, and starts over when the log
  gets shorter or is replaced. Same answer as the old reader on four real logs, whole and fed
  in pieces.
- **Freshness**: the index looks again 1.5 s after every change, so a unit written after the
  `.mpr` is not missed; what the second look finds changes the stamp (`<mpr time>.<n>`), so open
  pages refresh. A `.mpr` that is missing for an instant no longer fails the request.

Not done, on purpose: indexing in slices or in a worker. Indexing again costs 17 ms, and the
1.4 s first index happens before the server listens. It would only matter for a checkout that
rewrites thousands of units at once; `loadIndex` is called synchronously from about twenty
places, so making it asynchronous is a large change for that one case. Revisit if a project of
5,000 units or more shows it.

## Step 3: one flag model for both pages (done)

- `shared/flag-state.js`: which state a flag is in for the reviewer (`flagState`, `toReview`,
  `isClosed`, `notClosed`, `stalled`, `attention`, `wantsPending`, the labels). Both pages import
  it; the two copies are gone. The phone now says "Approved" and "Stalled", as the desktop and
  the README do (it said "Reviewed" and "Stalled?").
- `shared/html.js`: one `esc`, safe inside either kind of quote. The desktop's and the
  renderers' copies did not escape `'`.
- Removed: the `agent = { running: false }` constant on both pages, which made "an agent is on
  this flag" always false, and the `editable` option of `renderPage`, which nothing turned on.

Left as they are, and why:
- `__pending` is not a leftover: the phone's before/after marks added, changed and removed
  objects with it.
- The two line diffs (`lineDiff` on the desktop, `diffLines` on the phone) give different
  things: rows paired side by side, and one folded column. Likewise the anchor label (the phone's
  leaves the element's kind out) and `ago` (the phone says "yesterday" and then the date).
- `basket` and `toggleBasket`: batch 1 gives them their key (Shift+F).

## Step 4: flag lifecycle (done, one question open)

- **Writes.** Every read-change-write of a flag (`updateFlag`, the agent's `start`/`ask`/`reply`/
  `done`/`wontfix`, the pictures, delete) takes a lock for that flag: a file in
  `.web-ide/locks/`, made with "fail if it exists". A writer that finds it waits and tries again
  (up to 5 s); a lock older than 10 s was left by a process that died and is taken over. Each
  write has its own temp name. A new flag never takes an id already in use, archived ones
  included.
- **Archiving.** `mendix-web-ide-flags archive [--before <date>]` moves closed flags (approved, or
  won't fix) not touched since then (default 30 days ago) and their pictures to
  `docs/flags/archive/`; `list --archived` and `unarchive <id>` are the way back. The IDE does
  not list archived flags. Nothing is deleted and nothing is committed for the user.

Open, the user's call: **whether pictures belong in git at all.** Today every flag's pictures
(up to three each) are committed with it. Not changed here.

## Step 5: split `app.js` (done)

`public/app.js` (2,444 lines) is now a 67-line start-up file and twelve modules in `public/app/`,
cut along the sections it already had:

| module | lines | what |
|---|---|---|
| `core.js` | 45 | element lookup, the API call, `ui`, `rebuild` |
| `explorer.js` | 187 | the App Explorer and quick open |
| `documents.js` | 432 | tabs and what a tab shows: diagram, steps, structure, text, properties |
| `panels.js` | 88 | which bottom panel shows; the project's types |
| `flags.js` | 354 | the flag dialog, pins, the Flags panel |
| `compare.js` | 278 | a flag's before and after, and the verdict |
| `links.js` | 309 | goes to, used by, who can open it, usages, Ask about this |
| `problems.js` | 243 | the check, the app's log, their pins |
| `daydiff.js` | 343 | changes by day |
| `running.js`, `notify.js` | 76, 55 | links to the running app and pairing; toasts and notifications |
| `workspace.js` | 116 | the address and tabs kept across reloads; the model watch |

- The code moved as it was: a script cut the file by section and worked out each module's imports
  and exports from the names it uses. The modules import each other in circles, which is fine
  for functions called later; nothing at a module's top level uses another module's constant
  except `core.js`, which imports nothing.
- The eight values more than one module assigns (`booted`, `restoring`, `openFlagLast`, `flagSig`,
  `flagFilter`, `projectName`, `appName`, `defaultAppBase`) are fields of `ui` in `core.js`, since
  an imported binding cannot be assigned.
- `rebuild(el, html, keyOf)` in `core.js` replaces an element's content and keeps the scroll
  position, what was typed into its fields, and the focus and caret. The Flags panel uses it in
  place of its own copy.

Left for later: the modules are still tangled (`documents.js` takes from seven others). Untangling
is worth doing only where a batch 1 or 2 change makes it pay.
