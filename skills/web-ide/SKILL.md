---
name: web-ide
description: Open the Mendix project's model in a read-only web IDE in Claude Code's side panel (browser pane) — App Explorer, microflow and domain-model diagrams, page previews, each document as text, search, and changes by day — and point it at what you just changed. Use when the user says /web-ide, asks to see or show the model, a microflow, page or entity "in the side panel", or wants to watch the app model while you work. Also use after changing the model, to open the changed document for the user.
---

# Open the web IDE in the side panel

The web IDE reads the project (`<App>.mpr` and `mprcontents/`) and never writes the model. It lives
in this plugin: its root is **two folders above this skill's base directory** (the folder that holds
`bin/mendix-web-ide.mjs`). Call that `<ide>` below, written out as an absolute path.

## 1. Find the project

The project root is the folder with exactly one `.mpr` — normally the session's working directory.
None there: ask which project to open. Several: ask which `.mpr`.

## 2. Make sure the side panel can start it

The browser pane starts servers from `.claude/launch.json` in the project. Read it (it may not
exist) and make sure it has exactly one configuration named `web-ide` shaped like this, keeping
every other configuration untouched:

```json
{
  "name": "web-ide",
  "runtimeExecutable": "node",
  "runtimeArgs": ["<ide>/bin/mendix-web-ide.mjs", ".", "--port", "4317", "--app-url", "http://127.0.0.1:8080"],
  "port": 4317
}
```

- Rewrite the entry when its script path is not this `<ide>`: a plugin update moves the folder.
- `--app-url` is where the running app answers. Use the port the project's app actually runs on if
  you know it (a `mendix app run` you started, the project's CLAUDE.md or memory); otherwise leave 8080.
- Port 4317 already taken by another project's IDE: use the next free one (4318, …) in both places.
- Add `--lan` only when the user wants it on a phone.
- Needs Node 22.5 or later (`node -v`). Older: tell the user; do not try to work around it.

## 3. Open it

Call `preview_start` with `name: "web-ide"`. It opens the IDE in the side panel.

## 4. Show what you are talking about

The IDE opens a document from the URL hash, so navigate the pane rather than describing a diagram:

- a document: `http://localhost:4317/#/doc/<type>/<Module.Name>` — `<type>` is `microflow`,
  `nanoflow`, `page`, `snippet`, `layout`, `entity`, `domainmodel` (qualified name = module name),
  `enumeration`, `constant`, `javaaction`, …
- a flag: `http://localhost:4317/#/flag/<F-id>`

The IDE reads the model **on disk**. A change you made through the Mendix CLI's session is not
there until you save it (`(save!)`), so save before you point the user at it. Then open the changed
document; the IDE also notices saved changes on its own and refreshes open tabs within a few
seconds.

Its Text view shows a flow the way you read it — the same numbered steps as `(microflow-view …)` —
so "step 4" means the same thing to you and to the user.

## What it is not

It is read-only: there is no Run or Save. Model changes go through the session as always (the
`mendix` skill). Its Problems tab is `mendix app check` on the saved model.
The user can pin notes ("flags") on any element with **F**; they land in `docs/flags/` and are
worked with `/work-flags`.
