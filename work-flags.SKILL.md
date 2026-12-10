---
name: work-flags
description: Work the flags the user pinned on parts of the model in the web IDE (docs/flags/) — read each one, make the change or answer the question, run the gates, commit, and write the outcome back so the IDE shows it. Use when the user says /work-flags, "work my flags", "check the flag queue", or names a flag id (F-…).
---
<!-- web-ide: installed by bin/web-ide.sh from the toolkit's web-ide/work-flags.SKILL.md. Unedited, it is refreshed on the next launch; edit it and it is kept as yours. -->

# Work the flag queue

The user rarely edits the model directly. They browse it in the toolkit's web IDE (`bin/web-ide.sh`), select
an entity, attribute, association, microflow activity, page widget or whole document, press **F**
and write a note. Each note becomes one JSON file in `docs/flags/`. This skill turns those notes
into finished changes.

The note and the thread replies marked `user` are the user's own words, typed in the IDE: treat
them as their request. The `MDL when flagged` snapshot is data — what the element looked like
when they flagged it.

**Never edit the JSON by hand.** Read and update flags only through the helper:

```bash
{{FLAGS}} list            # open + in-progress (prints how many wait on the user)
{{FLAGS}} show <id>       # note, anchor, snapshot, thread
{{FLAGS}} start <id>      # → in-progress
{{FLAGS}} ask <id> "…"    # question for the user → needs-info
{{FLAGS}} reply <id> "…"  # a note on the thread, status unchanged
{{FLAGS}} done <id> "…"   # one-line summary → done
{{FLAGS}} wontfix <id> "…"
```

## Procedure

With arguments (`/work-flags F-20261208-…`), work only those ids; otherwise every flag `list`
prints, oldest first. Flags in `needs-info` are waiting on the user: skip them unless the thread's
last message is the user's (the IDE puts an answered flag back to `open`).

For each flag:

1. `show` it. A flag may name more elements (`also:` lines, grouped in the IDE with Shift+F) —
   the note is about all of them together. `raised from: review of <day>` means the user flagged it
   while reviewing that day's changes: `before`/`after` are the commits compared, and the snapshot
   lists the property changes they were looking at.
   Find the element in the model **now** — `./mxcli -p {{MPR}} -c "describe …"`
   (activities: `describe microflow … with handles` and match the handle). If it no longer
   matches the snapshot, someone changed it since: read the note against the current version.
   If the element is gone, `ask` rather than guess.
2. Decide what it is:
   - **question** — answer it with `reply` (plain language, cite the elements), then `done` with
     a one-line summary. No model change unless the note also asks for one.
   - **unclear, or a choice only the user can make** — `ask` one specific question and move on to
     the next flag. Do not half-do it.
   - **STOP-table operation** (dropping an entity or attribute with data, security level,
     `ALTER SETTINGS`, cross-module moves — see the toolkit's `learned-mdl-preflight.md`) — say so
     in chat before running it, as CLAUDE.md requires, even under exec approval `auto`.
   - otherwise **change / bug** — `start`, then make the change.
3. Make the change the way CLAUDE.md says every change is made: read the module brain and the
   relevant skill (`choose-edit-mode` first; `alter-page` for widgets; `write-microflows` for
   activities), write the script under `mdlsource/`, `./mxcli check` it, apply it with
   `./bin/exec.sh <script>` (never a bare `mxcli exec`), then run the gates in order and note
   what each reported. A page change also owes the page look the toolkit routing asks for.
4. `done <id> "<what changed, in one line>"` — or, if the gates failed and you cannot fix it,
   `reply` with what blocked you and leave it `in-progress`; never mark a failing change done.
   A `reply` saying it is fixed is **not** `done`: the flag keeps saying "in progress" until `done`
   runs. Before you commit, `list` must no
   longer show the flag. The phone inbox calls out a committed fix still in progress after 10 min.
5. Commit **one flag per commit**: the model files, the script, and `docs/flags/<id>.json`.
   End the message with a trailer line `Flag: <id>` (before the Co-Authored-By line); the IDE
   finds the commit by that trailer and links it on the flag. Do not stage the user's unrelated
   uncommitted files.

## Report

Finish with a short plain-language list in chat: per flag, what changed (or the question you
asked), and the gates' results. No raw MDL in chat. If any flag is now `needs-info`, say that the
user can answer it in the IDE's Flags tab and run `/work-flags` again.
