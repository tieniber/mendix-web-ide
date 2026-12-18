# Web IDE backlog

Items from the desktop review of 2026-12-09 that were not built then. Numbers are the review's own.
Built in that round: Changes by day defaults to the working tree (1), the Explorer filter finds unnamed
documents (2), stalled flags (3), phone parity in the Flags and Problems tabs (4), deep links and restored
tabs (5), ⌘G quick open (6), and the collapsible bottom panel (10).

## Workflow

- **7. Undo on the diagrams.** Edits queue in the Changes tab and can be undone one by one there, but ⌘Z does nothing. Map ⌘Z / ⌘⇧Z to the last queued op of the active document.
- **8. A keyboard shortcut overlay.** F, Shift+F, R/N, Alt+←/→, ⌘S, ⌘⇧C, ⌘G, Esc exist but are only in tooltips and the README. `?` should show them.
- **9. A full flag view on the desktop.** (Done 2026-12-09: Review the change opens the flag's commit with its note, fix, verdict and On screen.) A flag in the Flags tab is a one-line row that expands in place. The phone has a page per flag: what was asked, the fix, On screen (before/after screenshots), what changed (the commit's documents inline) and a Looks good / Not quite verdict. The desktop should have the same, as a document tab or a wide dialog.

## Layout and polish

- **11. The document bar wraps.** At 1440 px a page's bar puts Flag and Reload on a second row. The `mprcontents/…mxunit` path takes room; move it to a tooltip on the qualified name.
- **12. No problems badge in Preview.** The ⚠ count shows on a page's Diagram bar but not its Preview bar.
- **13. Ten top-bar buttons of equal weight.** Check and Run sit beside Phone and Running app. Group model actions (Check, Run) apart from tools (Changes by day, Running app, Phone), or put the tools in a menu.

## Underneath

- **14. No automated tests.** `public/app.js` is over 3,000 lines with no tests; only a project-side end-to-end check of the in-app feedback touches the IDE. A Playwright smoke test (open each kind of document, ⌘G, flag something and delete it, open Changes by day, reload and see the tabs come back) would catch regressions early.
- **15. Four polling timers.** The desktop polls every 2, 4, 6 and 30 s (agent, flags + model stamp, runtime log, stale page), and the phone every 5 s. One server-sent `/api/events` stream would cut the load and make updates immediate.
- **16. Still on the README's "Not yet" list,** and the gaps most likely to send someone back to Studio Pro: editing nanoflow activities, error handlers, page parameters and variables, editing layouts, the navigation menu.

## Phone and desktop: review differences still open

From the phone-vs-desktop review of 2026-12-09. Built then: one review model (To review → Looks good / Not quite, server-side), the phone's status words and Inbox groups in the desktop Flags tab, and a flag's Review the change showing its commit, all documents (items 1–4). Day commits on the desktop now open as single-commit reviews (half of 6).

- **5. Two "befores" for uncommitted work.** The phone's *not committed* is against HEAD; the desktop day view's working tree is against the start of the day. Both are right for their view, but say so where they meet.
- **6. No day view on the phone.** The phone reviews one commit at a time; a day with ‹ › (as the desktop has) is missing.
- **8. Each side lacks the other's best view.** Flows: the phone's Steps diff has no desktop counterpart. Objects: the desktop's Properties table is only a tap-for-detail on the phone. Pages: the phone's widget property list under Preview is missing on the desktop.
- **9. View names.** Phone: Picture / Steps / Text / Preview with Before / Changes / After. Desktop: Diagram / Properties / MDL / Preview side by side. Pick one set (Text = MDL, Picture = Diagram).
- **12. Fixes spread over several commits.** Both sides review the one commit with the `Flag:` trailer; earlier commits for the same flag are not shown as part of it.
