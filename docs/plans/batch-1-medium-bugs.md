# Batch 1: medium bugs and the flag shortcut (done)

Small, independent fixes from the December 2026 review. One PR; each item gets a test where the
code can be reached without a browser.

| # | Problem | Where | Change | Check |
|---|---|---|---|---|
| 1 | F and Shift+F do nothing, though the Flags bar and README advertise them | `public/app/flags.js` (`toggleBasket` has no caller) | One `keydown` handler, ignored while typing in a field: F opens the flag dialog on the selection (or the document), Shift+F adds the selection to the group | Browser: select an activity, press F; select two, Shift+F each, one flag with `also` |
| 2 | Step numbers go stale after a model reload, so a new flag can carry the wrong `step` | `public/app/documents.js` `reloadDoc`, `mountDiagram` | Clear `d.handles` on reload and load steps again | Browser: change a flow through the CLI, save, flag a later activity, compare its step with `(microflow-view …)` |
| 3 | Changes by day shows document A under a highlighted B when A answers late | `public/app/daydiff.js` `showDoc`, `showFile` | A sequence token per view; drop a stale answer. `showFile` gets the missing `catch` | Browser with a slowed `/api/unitat` |
| 4 | A failed `/api/hashes` loses a model change for good | `public/app/workspace.js` `watchModel` | Advance `modelStamp` only after `modelChanged()` succeeds | Stop the server during a change, restart: tabs refresh |
| 5 | Caller mistakes answer 500 and log a stack | `server/git.mjs`, `server/feedback.mjs`, the router's `catch` | Throw `bad()` (400) or 404 where the caller is wrong; delete the message regex in the router | Server test: empty note, bad date, bad hash answer 400 |
| 6 | Saved tabs and tree state are shared by every project on the same port | `public/app/*.js`, about ten `mxide.*` keys | Prefix keys with the project name from `/api/info`; guard the three top-level `JSON.parse` calls; cap `mxide.reviewed` | Open two projects on one port in turn: each keeps its tabs |
| 7 | Flag ids can collide within a second and overwrite | `flags.mjs` `newId`, `write` | Create with the `wx` flag and try again on a clash | Unit test: 200 flags in one second, 200 files |
| 8 | Any page on localhost or a LAN address can plant a flag through `/api/inapp/*` | `server/feedback.mjs` `inappCors`, `skills/add-feedback` | A token the IDE writes to `.web-ide/` and the app sends (a second constant beside `IdeUrl`); without a token configured, behaviour stays as it is | Server test: a post with an `Origin` and no token is refused once a token exists |

Order: 5 and 7 first (server, testable), then 2, 3, 4, 6 (one file), then 1, then 8, which
changes the `/add-feedback` contract and needs the skill and README updated with it.

Not in this batch: anything that moves code between files (batch 3).

## As done

All eight are in. Where the change differs from the table:

- 6: the key carries the project's folder, not its name, so two checkouts of one app are apart.
  Layout (panel height, the day view's mode, notifications) stays shared. A value saved before
  the change is still read until the project saves its own.
- 7 was done in batch 3 step 4: a new flag picks another id when one is in use.
- 8: the token is opt-in (`mendix-web-ide-flags feedback-token`), sent as an `X-Ide-Token` header,
  and once it exists every `/api/inapp/` request needs it, with or without an `Origin`. The
  bookmarklet carries it.

Also here, decided with batch 3: **flag pictures are no longer in git.** New ones go to
`.web-ide/pictures/`; ones already in `docs/flags/` are still found there.
