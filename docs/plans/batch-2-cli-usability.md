# Batch 2: usability beside the Mendix CLI (done)

What a developer working through the Mendix CLI runs into. Two PRs: the server side (1, 2, 4), then
the pages (3, 5).

## 1. Say when the session holds unsaved work

The IDE shows the model on disk, so a change the agent has not saved is invisible and the IDE
looks wrong. **Open question first:** can the IDE learn, without opening the project a second
time, that a session holds unsaved changes? Look for a lock or session file under
`.mendix-cache/`, and at what `mendix script run --dry-run` reports while a session is open.

- It can: a banner on the document bar, "The agent's session has unsaved changes; this is the
  model as last saved", cleared when the stamp moves.
- It cannot: the Text view's source line says "as last saved" with the save time, and the
  `/web-ide` skill keeps telling the agent to save before pointing the user at a document.

## 2. Stop caching failures

| Cache | Today | Change |
|---|---|---|
| CLI probe (`mendix.mjs` `probed`) | kept for the life of the process, also when it failed | keep a success; try a failure again after 30 s |
| `app check` result (`problems()`) | kept until the model changes, also when the check failed | keep a failure for 30 s only, and offer "Check again" in the Problems tab |
| views (`mendix.mjs` `views`) | a `null` is kept until the model changes | do not keep `null` |

Check: start the IDE with `MXIDE_MENDIX` pointing nowhere, fix it by symlink, and the Text view
and Problems recover without a restart.

## 3. Layout at side-panel width (about 500 px)

- Tab strip: scroll sideways, with the active tab kept in view, so no tab is a bare icon.
- Text view: scroll long lines sideways instead of clipping them.
- Phone preview: the alert that overlaps the first field label on `Administration.Account_Edit`.
  Find which rule in `preview.js` positions it before changing anything.

Check each at 500 px and 1,280 px in the browser pane.

## 4. Playwright lookup

`capture.mjs` scans every folder in `~/Projects`. Use `PW_DIR`, then the project's `tests/e2e`,
then the project root, and nothing else. When none has it, the note on the flag names `PW_DIR`.

## 5. Help and README

- `--help` lists `MXIDE_MENDIX` and `MXIDE_RUNTIME_LOG`, and says an unknown option is an error.
- README: a quick start of about fifteen lines on top (install, open, flag, work flags), the
  rest below it as reference. No content is removed.

## As done

1. **It cannot.** The CLI leaves no session or lock file in the project (`.mendix-cache/cli/` holds
   only a read cache) and has no command that reports a session. So the Text view's source line
   says "The model as last saved, <time>", and the README's quick start says the same.
2. As planned; "Check again" shows in the Problems tab when there is no check.
3. At 500 px nothing fitted: the three columns need 580 px before the document gets any. Below
   820 px the document now has the whole width, the App Explorer and Properties slide over it
   from buttons in the top bar, and the top bar wraps. The tab strip keeps the active tab in view.
   The Text view already scrolled sideways once it had room. The alert in the phone preview was a
   Label widget drawn as an inline `span`: with an alert's padding it lay over the next field. It
   is an inline block now. Not confirmed against the running app's own markup.
4. As planned, plus the IDE's own folder as the last place looked.
5. As planned.
