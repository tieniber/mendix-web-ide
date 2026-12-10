# Mendix Web IDE (prototype)

A browser IDE for an MPR v2 Mendix project, on the desktop and on a phone. It has no dependencies:
Node 22.5+ only, for `node:sqlite`. It lives in the toolkit and is pointed at a project; nothing of
any project is kept here.

```bash
bin/web-ide.sh <project-root>                       # http://127.0.0.1:4317
bin/web-ide.sh <project-root> --port 4318 --app-url http://127.0.0.1:8081 --lan
```

`bin/web-ide.sh` installs the `/work-flags` skill into the project (`.claude/skills/work-flags/`,
rendered from `work-flags.SKILL.md`; refreshed while unedited, kept once edited), then runs
`server.mjs` on it. Running `node web-ide/server.mjs` from the project folder also works; it finds
the one `.mpr` there, or takes `--project <App.mpr>` / `MXIDE_PROJECT`. One server per project: give
each its own `--port`.

### What it expects in the project

| Piece | Used for | Without it |
|---|---|---|
| `./mxcli` (or `mxcli` on PATH) | explorer, MDL, check, lint, refs | nothing works |
| `bin/exec.sh` (toolkit) | **Run**, and every edit made on a diagram | the IDE is read-only |
| `docs/flags/` | flags; created on the first one | — |
| `theme/web/demo-login.local.js` (`bin/demo-login-tiles.sh`) | signing in for the before/after pictures of a flag | no pictures |
| Playwright (`PW_DIR`, `tests/e2e`, or `/tmp/mxtk/pw`) | the same pictures | no pictures |
| an in-app feedback module (below) | flags raised from inside the running app | flags come from the IDE and the bookmarklet only |

Settings: `--app-url` or `MXIDE_APP_URL` (the running app, default `http://127.0.0.1:8080`);
`MXIDE_CAPTURE_USER` (the demo user for pictures when the tester is not one; default the first demo
user whose name has no "admin" in it).

## What it does

| Area | Source |
|---|---|
| App Explorer (filterable tree) | `./mxcli project-tree` |
| Microflow / nanoflow diagram | the unit's BSON: object positions, sizes, flows (Bezier control vectors), loops, case labels |
| Domain model diagram | entity locations, attributes (`NewType`), associations (connection points in %), cross-module associations |
| Page / snippet / layout structure view | the widget tree in the BSON, including pluggable widgets |
| Properties pane | the raw properties of whatever you click in a diagram |
| MDL editor | `./mxcli describe`. Highlighting, gutter error markers |
| **Check** (Ctrl+Shift+C) | `./mxcli check --format json`. Errors are listed and marked on their lines |
| **Run** (Ctrl+S) | saves to `mdlsource/ide/<timestamp>-<name>.mdl` and runs `./bin/exec.sh` (check → exec → mxbuild delta gate, rolled back on a new error) |
| Steps (microflows, nanoflows) | the flow as a list, top to bottom, branches indented under their condition, open flags counted per step: the phone's Steps view (`public/m/steps.js`). A click selects the activity for Properties and ⚑ Flag; a double-click shows it on the Diagram |
| Model JSON | the decoded unit as it is stored (with pending edits applied) |

### Activity outputs

As in Studio Pro, a microflow activity that produces a variable shows it underneath: its name in bold, and its type below it (`List of MyModule.Order`, `Boolean`, `Integer/Long`…). Parameters show the same way. Types come from the action itself (create, retrieve, create variable), from the project (`/api/types`: what each microflow, Java action and JavaScript action returns, attribute types for aggregates, and associations for retrieves over an association) and from the variables earlier activities produce (list operations, loops). Outputs that use the System module, which is not stored in the project, or a cast show the name only. Calls to a flow that returns nothing show no output, as in Studio Pro.

## Editing on the diagrams

Edits queue in the **Changes** tab and preview live on the diagram. Nothing is written until **Apply**, which generates MDL, checks it, and runs it through `bin/exec.sh`. **Show MDL** prints the script first. Each change can be undone individually.

| Diagram | Edit | MDL it becomes |
|---|---|---|
| Domain model | drag an entity | `alter entity … set position (x, y)` |
| | **+ Entity**, then click the canvas | `@position(x, y) create [non-]persistent entity …` |
| | **Connect** (or Alt-drag) from one entity to another | `@anchor(…) create association … from … to … type …` |
| | rename, add or delete attributes in Properties | `alter entity … add / rename / drop attribute` |
| | rename an entity in Properties | `rename entity …` (references are rewritten too) |
| | Delete key, or the button in Properties | `drop association …` / `drop entity …` |
| Microflow | drag an item from the **Toolbox** onto a flow line (or select an activity and click an item) | `alter microflow … { insert after <handle> \| insert before <handle> begin … end; }` |
| | double-click an activity, or **Edit statement** in Properties | `replace <handle> with begin … end;` |
| | Delete key, or **Delete** in Properties | `drop <handle>;` |
| | **Decision**, **Loop over list** or **While loop** from the Toolbox, with branch or body statements | `insert … begin if … then … else … end if; end;` / `loop $X in $List begin … end loop;` / `while … begin … end while;` |
| | double-click a loop: edit its body | `replace body of <loop handle> with begin … end;` |
| | double-click a decision: edit the whole block | `replace <decision handle> with begin if … end if; end;` |
| Microflow / nanoflow | drag any object | the flow's own `describe … with handles`, with the moved object's `@position` / `@merge` / `@start` rewritten, re-applied as `create or modify` |

A microflow object is found in the MDL by its stored centre. Some objects have no position in MDL: notes attached to an activity, a merge mxcli places itself, or two objects sharing one centre inside different loops. Those are reported rather than guessed. On the app it was built on that was 85 of 7,006 objects.

Activities are addressed by the **handles** `describe microflow … with handles` prints (`$Var`, a caption, or a statement pattern). Each handle is paired with its diagram object by the `@position` printed under it. That works for 5,113 of 5,117 activities in this project; the 4 exceptions are two loops whose children share relative positions. The toolbox builds the statement from a short form: variables, entities, microflows and pages autocomplete, and the statement stays editable. **Check** in the dialog validates the one edit against the stored flow. A flow out of a decision, or into a merge, is refused with the reason, because mxcli's ALTER refuses those spots. Decisions and loops are read from the describe output as whole blocks. A string literal spanning several lines, such as a multi-line note, is kept as one logical line, so its text is never re-indented or mistaken for code. mxcli replaces or drops a decision only when it has the shape an insert produces: two paths of plain activities rejoining at one merge. In this project that is about 1 decision in 5; for the rest Check passes on mxcli's reason. Inside a loop body ALTER changes plain activities only, so a decision or loop there is edited through the enclosing loop's body, and the IDE offers that route. An ELSIF arm is edited with the decision it belongs to. Activities with an error handler, and returns, are not editable here; use the MDL view. Nanoflows only support moving: this mxcli prints no handles for them.

`bin/exec.sh` refuses to write while an earlier write is still uncommitted, because its rollback snapshot would lose that write. The IDE then offers to rerun with `--commit-first`, which commits the model files only.

The IDE never writes the `.mpr` or `.mxunit` files itself. Every change goes through MDL and the project's guarded exec path. It binds to 127.0.0.1 only, because Run changes the model.

### Pages and snippets

Pages and snippets open as an editable widget structure with a toolbox. Every edit becomes one `alter page` (or `alter snippet`) block, so widgets and properties MDL does not model are kept as stored.

| Edit | MDL it becomes |
|---|---|
| drag a toolbox item above or below a widget, or into a container | `insert before/after/into <widget> { … }` |
| drag a widget | `move <widget> before/after/into <target>` |
| Properties: caption, text, label, render mode, button style, class, style | `set (Key: value) on <widget>` |
| Properties: name | `set (Name: '…') on <widget>` |
| Properties with nothing selected: page title | `set (Title: '…')` |
| double-click, or **Edit MDL…** | `replace <widget> with { … }` |
| Delete key | `drop <widget>` |

Widgets are read from `describe page`: every named widget matched a stored widget across the 93 pages and snippets of the app it was built on. Widgets that mxcli prints only as a comment, such as legacy tables and their cells (56 in the app it was built on), can be moved, deleted or restyled but not edited as MDL. Layout-grid rows and columns, and data-view footers, have no name ALTER can address: insert next to a widget inside them, or into the grid or data view around them. Input fields suggest the attributes of the entity in context. **Check** in the dialog validates the new widget together with the edits already pending. Replacing a leaf widget with its own MDL checks clean for 1,417 of 1,423 widgets. The six that fail are mxcli limits: one describe line its own parser rejects, and combo boxes in a snippet with no data container.

### Preview (design view)

Pages, snippets and layouts have a **Preview** view beside Diagram, like Studio Pro's design mode. It draws the page as the Mendix client would: inside its layout, with snippets expanded, in the DOM shapes and class names the client renders (`mx-layoutgrid` rows and columns, `mx-dataview-content`, scroll-container regions, `widget-gallery-item` …), styled by the app's own built theme (`deployment/web/theme.compiled.css` and its fonts and images, served read-only at `/appasset/`, so it works with the app stopped). Atlas design properties become their classes (from every module's `design-properties.json`, via `/api/preview-assets`).

- Data shows the way Studio Pro shows it: `[Attribute]` for an attribute, `[…]` for any other expression, one row of a list or gallery.
- Every widget shows (conditional visibility is not evaluated), and dynamic classes are not applied.
- Pluggable widgets: Gallery, Data grid 2, Combo box, Image, Switch, Badge and HTML element are drawn in their usual shape; the rest are a labelled box with their content slots inside.
- Phone / Tablet / Desktop sizes; the frame scales to fit. Click a widget to select it in Properties. Widgets from the layout cannot be selected; anything inside a snippet selects the snippet call.
- Pending edits show straight away, before they are applied.

**Before / after.** Every before/after view of a page, snippet or layout also has a **Preview**: the flag's Before / after dialog and the Changes-by-day document view on the desktop (side by side), and a commit's Review changes screen on the phone (Structure / Preview / Text, then a Before / After switch). Widgets are matched by `$ID` and compared by content (`m/canon.js`); added ones are outlined green, changed amber, removed dashed red on the before side, and the first one is scrolled into view. Each side draws its layout and snippets as they were at that revision, so a changed top bar shows too (though only the page's own widgets are outlined).

### Edit forms

Double-clicking an activity or a widget opens a form, not raw MDL; the **MDL** tab beside it shows the same edit as text, and the two stay in step.

- **Activities**: the fields of the statement (variable, entity, condition, commit and refresh flags…), and its members, arguments or message parameters as name = value rows. Names are suggested from the entity's attributes, or the called microflow's or page's parameters. 98% of this project's activity statements (3,398 of 3,480) have a form. The rest open as MDL, as before; most of those have nothing to edit (`close page`, `continue`, `raise error`).
- **Widgets**: the name, and the properties as name: value rows, with suggestions for attributes, actions, data sources and the usual enumerations. Child widgets are kept as they are. 2,421 of 2,423 widgets have a form. When only simple properties change, the edit becomes a `set (…) on <widget>` that changes the widget in place; anything else becomes a `replace`.
- **Values**: each value is either **Text**, typed as is and quoted for you, or **Expr**, written as MDL (`$Order/Total`, `'a' + $b`).

A form is offered only when the original statement or widget can be rebuilt from it exactly, so nothing the form does not show can be lost.

## Flags: changes for an agent

The bottom panel (Errors, Changes, Problems, Flags, Find, Output) starts collapsed to its tab strip; the counts on the tabs still show. Clicking a tab opens it, and clicking the open tab again (or ▾) collapses it. An error from Check or Run, or a flag opened from a link, opens it by itself; the choice is remembered. Open, it can be resized by dragging its top edge (the height is remembered) and maximized over the documents with ⤢ at the right of its tabs, or by double-clicking a tab. Opening Flags makes the panel at least half the editor's height.

Most changes are better asked for than made by hand. Select an element (an entity, an activity, a widget) and press **F**, or use **⚑ Flag** in the document bar or the Properties pane. With nothing selected, the flag is on the whole document. An entity's flag can name one of its attributes.

- A flag holds a kind (change, bug, question), your note, an anchor and the element's MDL at that moment.
  - Anchors are what ALTER addresses: entities, attributes and associations by name, widgets by name, activities by handle (and model id).
  - Each flag is one JSON file in `docs/flags/`, so flags are committed with the project.
- Flagged elements carry a pin: amber for open, red when the agent asked you something, green for done in the last week. The **Flags** tab lists them.
  - Answer a question there. Answering reopens the flag.
  - Close or reopen a flag, delete it, or click its anchor to open the element.
- **The review model is the phone's.** The Flags tab groups open flags as the phone's Inbox does, in the order you act on them: *Waiting on you*, *To review*, *Fix committed, not closed*, *Stalled*, *Agent working*, *Open*. The status words are the phone's too (Needs you, Agent working, To review, Approved).
  - A done flag waits in *To review* until you give a verdict: **✓ Looks good** (the server stamps it reviewed; the phone shows the same) or **Not quite…**, which reopens it with your note in its thread, optionally sending it straight back to the agent. Approved and won't-fix flags are under *Closed*.
  - The Flags badge and the tab title count what is waiting on you: questions, flags to review, and fixes committed but not closed.
- `/work-flags` in Claude Code works the queue (skill: `.claude/skills/work-flags/SKILL.md`).
  - It reads each flag, then asks, answers or makes the change through `bin/exec.sh` and the gates.
  - It commits one flag per commit, with a `Flag: <id>` trailer. The IDE finds the commit by that trailer and shows it on the flag.
  - Its status updates go through `node <toolkit>/web-ide/flags.mjs` (the installed skill names the full path), never hand-edited JSON.
- The IDE polls `docs/flags/` every 4 seconds, so the agent's answers and status changes appear while you work.
- **Review the change** on a flag with a fix shows what the phone shows: the commit that carries the flag's `Flag:` trailer, every document and file it touched (parent → commit, so later work does not leak in), opening on the flagged document, with the flag's note, the agent's fix and the verdict buttons on top. A done flag that no commit names (or one stalled in progress) shows the working tree against the last commit instead, with a warning that other work in progress shows too. It is the Changes by day viewer on one commit: Preview, Diagram, Properties and MDL per document, ⚑ on any change, Revert.
  - **On screen** comes first for a flag raised from the running app, as on the phone: the screen before the fix against the screen after it, wiped with a slider (or by dragging across the picture), the flagged widget boxed dashed blue and what the fix added or changed boxed green. Before is the real-browser photo taken when the flag arrived, or the tester's own screenshot; the tester's screenshot is one click away either way. With no after picture yet it says why, and **Capture now** / **Try again** takes one (`POST /api/flags/<id>/capture`); **Photograph it as it is now** takes a before for a flag not done yet.
- **Before / after** is still there for a flag with no fix yet:
  - Before is the document at the last commit before the flag was made. After is the model now.
  - The Diagram tab draws both sides, scrolled together. Added, changed and removed objects are marked, and the flagged element is outlined.
  - The MDL tab diffs the element's MDL when it was flagged against its MDL now.

## Navigation

- **Goes to.** Any qualified name inside the selected object that names a document is listed under "Goes to" in the Properties pane, for example a called microflow, a shown page, a snippet, an entity or a generalization. Click a name to open it. Cmd/Ctrl+click the object (on the diagram, or a widget in Preview) to follow its first one. With nothing selected the list covers the whole document.
- **Used by.** The Properties pane lists everything that refers to the open document, with how (show_page, action, and so on), and loads by itself. Click one to open it, marked where it mentions this document. "Find usages" (`mxcli refs`, results in the Find tab) is still offered for a selected entity, one of its attributes, or an association.
- **Search.** The box at the top (⌘⇧F) runs `mxcli search`. It covers captions, messages, documentation, and flow, page and expression bodies. Results are grouped per document, with the matching text. The first search builds mxcli's source index, which takes about 5 s.
- **Back / forward.** ‹ › in the top bar, or Alt+←/→, move through the documents you visited.
- **Go to a document (⌘G / Ctrl+G).** A box that finds any document by name: by its start (`order`), by word starts (`dsol` → `DS_OrderList`), or by several words matched against the name, folder path and kind (`sales domain`, `order page`). With nothing typed it lists the documents you opened most recently. ↑↓ and Enter open one.
- **App Explorer layout**, as in Studio Pro: an **App** folder on top (Settings, Navigation, Project Security with its user roles and demo users, System Overview), then System, then a **Marketplace Modules** folder, then your own modules, each module there with its version (from the `marketplace` mark the server puts on module nodes in `/api/tree`). Modules come in Studio Pro's own order: each module stores a `NewSortIndex` (the order you drag them into in Studio Pro), which the server sends as `sortIndex` on module nodes in `/api/tree`; ties go by name. Under App the order is Studio Pro's: Settings, Security, Navigation. The two folders exist only in the browser; the phone's Browse tab groups and orders the same way.
- **App Explorer filter.** Every word must appear in the document's qualified name or its label, so `domain` finds each module's Domain Model and `sales domain` finds the Sales module's.
- **Links and reloads.** The open tabs and each one's view (Preview, Diagram, MDL…) are kept per browser and come back after a reload or an IDE restart. The address names what is in front, `#/doc/<type>/<qualified name>`, or `#/flag/<id>` while a flag is open in the Flags tab, so a pasted link opens the IDE on that document or flag.
- **On the phone.** Every document ends with "Goes to" and "Used by" cards. A microflow step has a Go to button, and tapping a widget in a page preview opens a sheet listing what it points at. Back returns to the document you came from.

## Problems

The IDE runs `mxcli lint` over the project (about 4 s, cached until the model changes) and shows each document's own problems:

- **Doc bar:** a ⚠ count.
- **Problems tab:** the list. Click a problem to select its element.
- **Diagram pins:** amber ⚠ pins on the elements that warnings are about. Info-level problems are listed but not pinned.
- **Properties pane:** the problems on the selected element.

Lint names the element in its message: a quoted widget name on a page, the entity on the domain model, a position `(x, y)` in a microflow. Problems it can't place stay on the document.

**⚑ Flag** on a problem opens the flag dialog with the rule, message and suggestion already in the note, so a lint finding goes to the agent in one step.

### Runtime errors, build errors, failing tests

The Problems tab also lists problems from three more sources. Each one is tagged with where it came from.

- **App log.** Errors from the running app, read from `.mxcli/runtime.log`. The log is re-read when it changes.
  - Each Mendix stack frame (`at Module.Flow (ActionType : 'caption')`) becomes a problem on that microflow. The innermost frame is the failing activity, marked ✖ red. The outer frames are the calls that led there, marked ⚠.
  - The activity is found by its action type, then by the words its runtime caption shares with the activity's properties. Captions are mostly generated, not stored.
  - A data-source error also lands on the page widget it names.
  - Errors from an earlier run of the app are listed but not pinned, since they may already be fixed.
  - **Hide** puts an app-log error away until it happens again (kept per browser; **Show N hidden errors** brings them back). **⚑** flags it, with the message, count and path attached; with no document open, the errors from the current run are listed with both buttons.
- **Run mxbuild** runs `bin/verify-model.sh`. That's the same gate `exec.sh` runs: it builds a copy and writes the verification stamp when the build is clean. Its errors (up to 15) are listed on their documents.
- **Run tests** runs the microflow tests on a scratch copy of the project, with `bin/test-scratch.sh -- tests/ --local --db-type hsqldb` on free ports.
  - The live model and the running app are not touched.
  - A failing test is listed on the first microflow its test block calls.

## The running app

**Running app** (in the top bar) holds the app's address (the server's `--app-url` by default), kept in the browser. It also holds a bookmarklet, **⚑ Flag in <project>**:

- Drag the bookmarklet to the bookmarks bar.
- In the app, click it, then click any named part of the page.
- A short form sends your note to the IDE as a flag.
  - The flag sits on that widget, on the page or snippet that defines it.
  - The widget is found from Mendix's `mx-name-*` classes, innermost first, and the URL.
  - The flag records the URL, the widget path and the text shown.
- The IDE only listens on 127.0.0.1, so the bookmarklet works in a browser on this machine, but not from a phone.

**↗ In app** on a page opens it in the app at `/p/<url>`. A page with no URL can only be reached by navigating, so the button offers the app's home page instead.

### The ⚑ Feedback button inside the app

Flags can also come from inside the running app: a ⚑ button on every page, tapped by a tester on
any phone on the LAN, with no pairing. **That button is a Mendix module in the app, not part of the
toolkit yet**: a project brings its own. What the IDE expects from it:

- The app's server posts each note to `POST /api/inapp/feedback` on loopback (the runtime runs on the
  same machine as the IDE), with the tester's user name stamped server-side, their roles, the screen
  size, the URL, the widget chain (`mx-name-*`, innermost first) and the text shown.
- Optionally a screenshot (`docs/flags/<id>.jpg`), and the spot the tester was at (open tabs, scroll
  offsets, the widget's box) so the before/after pictures are taken at the same place.
- The module polls `GET /api/inapp/feedback?user=…` to show the tester their notes, the agent's
  questions, and answers they type back.

The IDE resolves the widget chain to a page and widget, the same way as the bookmarklet, and raises
a flag. If the IDE is down, a well-built module keeps the note and sends it later.

## Understanding a document

The Properties pane shows more under **Goes to** and **Used by**:

- **Who can access.**
  - Pages show who can open them; microflows and nanoflows, who can call them from the client. Each module role is listed with the user roles that carry it.
  - On a domain model, select an entity to see its access rules: roles, create and delete, default member rights, XPath, and the rights per member.
  - Snippets and layouts have no access of their own. The pane says so.
- **Enumerations** show their values and captions as a table.
- **? Ask about this** asks Claude about the document, or about the selected element.
  - It gets the element's MDL and may read the project's files (the brain, briefs, scripts) for the why.
  - It runs with only the Read, Grep and Glob tools, no MCP servers and no saved session. So it cannot run mxcli or change anything.
  - The answer comes back in the dialog, usually within about 15 s.
- **Nanoflows:** the diagram moves activities but cannot add or change them. Those edits go through the activity handles mxcli prints, and it prints none for nanoflows yet. Edit them in the MDL view, or flag the change.

## Changes by day

**Changes by day** in the top bar shows everything that changed on one day.

- **The range:** "before" is the last commit before the day began. For a past day, "after" is the last commit of that day. For today, "after" is the working tree by default (staged, unstaged and new files git does not track yet), so model work that is not staged shows too; it can be switched to staged only, or commits only, and the choice is remembered. Files the toolkit rewrites on every gate run (`.claude/loop/`, the progress report, e2e artifacts) and flag files are left out.
- **Navigation:** ‹ › step through the days, and the day's commits are listed at the top.
- **The list on the left:** model documents grouped by module, marked A (added), M (changed) or D (deleted), with how many commits touched each. Other files in the repo are listed after them. Documents that are no longer in the model sit in their own group, because their module can't be looked up any more.
- **A microflow, page, snippet or domain model:**
  - **Diagram** draws before and after side by side. Click a marked object to see its properties.
  - **Steps** (microflows and nanoflows) lists the flow as the phone's Steps view does, with the steps added, removed or changed marked (a changed step shows what it was, or which properties changed). Click a step to see it on the Diagram.
  - **Properties** lists, per added, changed or removed object, each stored property that differs: before → after. References are shown by what they point to, and flows as "from → to". Positions are left out.
- **Other documents:** a property list.
- **Other files:** a line diff.

### Reviewing a day

The day view is also where changes are reviewed:

- The day's commits are listed at the top; click one to review that commit on its own.
- **Mark seen** (R) ticks a document or file and jumps to the next unticked one; N jumps without ticking. (This is a private reading aid; approving a fix is the flag's **Looks good**.)
  - Marks are kept per exact content (git blob id), so a document that changes again comes back unticked.
  - A counter shows how many are done. Marks live in this browser (localStorage).
- **⚑ Flag** on a document, or ⚑ on any changed object in Properties, raises a flag that carries the review context: the day, the commits, the before and after revisions, and the property changes as its snapshot.
- **MDL** describes the document at both revisions and diffs the two. The old one is described from the model unpacked at that commit in `.mxtk/ide-revs/`, which is gitignored and keeps the last four revisions.
- **Revert…** applies the document's definition from before the day (`create or modify`), or drops it if it was added that day. It runs through `bin/exec.sh` like any IDE edit, and the script and gate output land in the Output panel.
  - Offered for microflows, nanoflows, pages, snippets, layouts, enumerations, constants and actions.
  - Not offered for domain models: reshaping tables is flag-for-the-agent work.
- **⚑ Follow-up** in a flag's Before / after view raises a new flag linked to the old one.

### Grouped flags

**Shift+F** adds the selected element to a group, shown with a dashed purple outline. **F** then flags the whole group as one request, and every element gets the pin. **Esc** clears the group.

### Send to agent and notifications

- **▶ Send open flags to agent** (Flags tab), or **▶ Send to agent** on one flag, runs `claude -p "/work-flags <ids>"` headless in the project.
  - It runs under the project's permission rules, with file edits accepted and the flag helper allowed for that run only. Anything else outside the allowlist is refused and shows in the log.
  - One run at a time. The log shows tool calls, text and errors as they come.
  - **Stop** interrupts the run; anything already committed stays.
  - The session id is shown, so `claude --resume <id>` picks the run up in a terminal.
  - **Earlier agent runs** under the log lists the last 15 runs (kept by the server in `.mxtk/ide-agent-runs.json`, across restarts): when, the flags each worked on (click one to open it), its result, its log and its resume id.
- **Stalled.** A flag that says in progress, with no IDE agent run on it and nothing written for 20 minutes, gets a *Stalled* chip and a banner offering **Put back to open** and **▶ Send to agent**: a terminal session may have claimed it and stopped.
- **The fix.** A done flag shows the agent's full closing message above its commit.
- **New reply.** A flag with an agent message you have not opened here gets a *New reply* chip, until you open it (kept per browser).
- **⚑ Flag the app** (Flags tab) raises a flag on the app as a whole (anchor type `project`), as the phone's New flag does with no document picked.
- **🔔 Notify me** turns on desktop notifications while the IDE tab is in the background. They fire when:
  - a flag moves to needs-info (the agent asked something);
  - a flag is done;
  - an agent run ends.
  A toast shows in the tab either way. The tab title counts the flags waiting on you, e.g. `(1) Mendix Web IDE`.

## Model watch

The IDE checks the model's write stamp every 4 seconds. When the model has changed and then stayed the same for one more check, it reloads every open tab whose unit changed, keeping the scroll position. Such a change can come from the agent, Studio Pro or git. A guarded exec that rolls back is not caught halfway, because of the extra check.

- A reloaded tab shows ↻ for a few seconds, and the Output panel names it.
- A tab with unapplied edits is left alone. It gets a banner with a Reload button instead.


## The storage format, briefly

- `App.mpr` is a SQLite index. Its `Unit` table has `UnitID`, `ContainerID` and `ContainmentName` (UUIDs stored as little-endian GUID bytes), plus `ContentsHash`, which is the base64 SHA-256 of the unit file.
- `mprcontents/ab/cd/<uuid>.mxunit` holds one BSON document per unit. Every object has `$Type` and `$ID`. Every array starts with an integer marker (1/2/3) before its items; `bson.mjs` strips it.
- Within a document, objects reference each other by `$ID` (`OriginPointer`, `ChildPointer`). Across documents they use qualified names (`Form: 'MyModule.App_Default'`).
- Microflow coordinates are object centres. Objects inside a loop are relative to the loop's top-left.
- The System module is not stored in the project. It comes with the runtime.

## On a phone

`/m/` is a phone version for reviewing and flagging, not for editing. It works with the same server and the same flags.

```bash
bin/web-ide.sh <project-root> --lan   # also listens on the LAN
```

- **Pairing.** On the desktop, press **Phone** in the header. It shows the LAN address and a 6-digit code that works once, for five minutes.
  - On the phone, open the address and type the code. The phone then keeps a cookie for 90 days. The server stores only a hash of it, in `.mxtk/ide-phone-sessions.json`, which is gitignored.
  - Five wrong codes lock pairing for ten minutes.
  - The Phone dialog lists the paired phones and can sign them all out.
- **What a phone may not do.** Without `--lan` the server answers on 127.0.0.1 only, as before. With it, every request from another machine needs the cookie. Even with the cookie, a phone cannot:
  - apply MDL, revert, check, or run mxbuild or the tests;
  - stop an agent run;
  - delete a flag.
- **Inbox.** Flags are grouped as Waiting on you (the agent asked), To review (done, with a commit), Agent working, Open, and Closed.
  - A flag opens to its thread. From there you can reply, which puts a needs-info flag back in the queue, send it to the agent, or reopen it.
  - The list polls every five seconds. A flag that turns needs-info or done raises a toast, and the tab title counts what is waiting.
- **One page per flag.** Once a flag has a fix, its page reads top to bottom in the order you check it: what was asked; **The fix** (the agent's summary and the commit); **On screen** (below); **What changed**, the commit's documents inline (the commit carrying the flag's `Flag:` trailer; other files folded); and the **Conversation**, folded. **Looks good / Not quite** sit in a bar fixed to the bottom while the flag waits for your verdict. An open or in-progress flag shows its conversation and reply box instead. A commit opened from the Changes tab still has its own Review changes page, which links to the flags it resolves.
- **Each changed document** is a card:
  - The default view: **Steps** for microflows and nanoflows, **Preview** for pages, snippets and layouts (see Preview above), **Picture** for the domain model and enumerations, **Text** for the rest.
  - **Picture** draws the change, with Before / Changes / After:
    - **Microflows and nanoflows** as their real diagram. New activities are green, changed ones amber, and removed ones are faded red ghosts drawn where they used to be. A ghost whose old place is now taken moves to a row under the flow. Pinch or −/Fit/+ to zoom; drag to pan.
    - **The domain model** as its diagram. Changed entities are boxed amber, new attributes are green, removed ones struck through in red, and a changed type reads `String → Integer`. Removed entities and associations are ghosts.
    - **Pages, snippets and layouts** as a phone-sized mock-up, with widgets coloured the same way and a banner when page-level settings changed.
    - **Enumerations** as their list of values, in order: name and caption. New values are green, removed ones struck through in red where they were, a changed caption reads `old → new`, and a value that moved is marked "moved" with its old and new position.
    - Tap any marked item for what changed: the expression, caption or setting, before and after.
  - **Steps** (flows) is the step-list diff: added steps get a green bar, removed steps are struck through, changed steps get an amber bar with the old value. **Text** (everything else) is a line diff of the MDL, or of the domain model's short text form.
  - **On screen** (flags raised from the running app): the tester's screenshot against the same address in the app after the fix, with a slider between them and the widgets the fix added or changed boxed in green (the flagged widget, dashed blue).
    - **Before** is the same spot photographed by a real browser (Playwright, as the tester if they are a demo user) the moment the flag arrives, so the two halves are like for like. The ⚑ button records where the tester was (open tabs, scroll offsets, the flagged widget's box); both pictures replay it. The tester's own html2canvas screenshot sits under "What the tester saw".
    - When the changed widgets are not on screen at that address (conditional visibility, a page reached by clicking), the after picture is still taken, unboxed, with a note, instead of nothing.
    - A phone page left open reloads itself (when nothing is half-written) once the files in `public/m/` change, so an open home-screen app does not keep old code.
    - The after picture is taken automatically within 30 seconds of a done flag's commit appearing; **Capture now** / **Capture again** does it on demand (`POST /api/flags/<id>/capture`, allowed for a paired phone).
    - `web-ide/capture.mjs` signs in as the tester if they are a demo user (else `MXIDE_CAPTURE_USER`, else a non-admin demo user) with the git-ignored `theme/web/demo-login.local.js`, opens the address at the tester's screen size, and saves `docs/flags/<id>.after.jpg`. When the flagged widget is not on the screen that address opens (a page with no address, or one the phone layout sends home), it taps its way there: first along the routes the model gives (the widgets that open the page, directly or through a nanoflow or microflow that shows it, such as the top bar's gear for Settings), then by trying the screen's own buttons a few taps deep. The note says which taps reached it. It uses whichever Playwright the machine has (`PW_DIR`, `/tmp/mxtk/pw`, the project's `tests/e2e`, `~/Projects/*`), and the app at `--app-url`.
    - An address only reaches a page, not a tab, a scroll position or a popup. If none of the changed widgets is on the page it opens, there is no after picture and the card says so; the Structure tab still shows the change as a mock-up.
  - **Looks good** marks the flag reviewed. **Not quite** reopens it with your note, optionally sending it straight back to the agent.
  - ⚑ on any step or document raises a follow-up flag carrying the review context.
- **Not committed yet.** A done flag that no commit names (or one stalled in progress) shows **What changed · not committed**: every model document and file changed or added in the working tree, against HEAD, with the same cards. It is the whole working tree, so other work in progress shows too; the banner says so (`/api/m/pending`).
- **Stalled.** A flag that says in progress, with no IDE agent run on it and nothing written for 20 minutes, is listed under *Stalled* with **Put back to open** and **Send to agent**: a terminal session may have claimed it and stopped.
- **Inside the changed widgets.** Under a page's Preview, each widget the change kept but changed lists its property differences (`pagination: virtualScrolling → buttons`), and says so when none of it shows in the picture. Tap one for before and after. The phone review draws the phone size only.
- **New flag** (+ in the Inbox header): on a document picked by name, or on the whole app (anchor type `project`). **Flag this commit** on a commit's review. (App-log errors are flagged and hidden from the desktop's Problems tab.)
- **Inbox.** Cards are newest first with a day line where a group spans days; *New reply* marks an agent message you have not opened (kept per phone).
- **Changes.** The last 40 commits that touched the model, each opening the same review. The list is cached until HEAD moves.
- **Browse.** Find a document by name.
  - A microflow or nanoflow opens as a step list. Decisions become labelled branches; a branch that ends (a return) is shown as a branch while the flow carries on. Loops indent their body.
  - Tapping a step shows what it does, where it goes, its flags, Ask, and Flag this step.
  - Anything else opens as MDL. The domain model opens in its short text form.
- **Runs** shows the agent's live log, then the earlier runs (the last 15, kept in `.mxtk/ide-agent-runs.json` across IDE restarts), each with the flags it worked, its result, its log and the `claude --resume` id.
- **Recent** lists the documents with a flag still open (or a fix to review) first, then the documents that changed lately, newest first: what is changed but not committed yet (added, changed, deleted), then the last 30 documents the model's commits touched, by day, each with its time and commit. Back from a document returns to it. (It replaced the App tab, which opened the running app and listed its log errors; `#/app` still opens if linked.)
- **Browse** opens on the project laid out like Studio Pro's App Explorer:
  - **App**: Settings, Project Security, the user roles and the demo users, then Navigation (and each navigation profile), as Studio Pro orders them.
  - **Modules**: System, then the **Marketplace Modules** folder, then your own modules. A module opens on its Domain Model, then its folders.
  - **Marketplace modules**: a folder of the modules installed from the Marketplace, each with its version. A server started before this change sends no marks; the phone then lists every module under Modules and says to restart it. The server reads `FromAppStore` / `AppStoreVersion` from each module and adds `marketplace: <version>` to its node in `/api/tree`.
  - Pages, snippets and layouts open on Preview, the domain model and enumerations on Picture, project items as their description (`SHOW PROJECT SECURITY` for project security).

Steps in a diff are aligned by what they do (kind and title). mxcli can give an object's id to a different step when it rewrites a flow, so ids are only a tie-breaker.

### From anywhere (a tunnel)

The IDE can be put behind a tunnel (ngrok or similar) so a phone on any network reaches it; it
pairs like a phone on the Wi-Fi. A request counts as "this machine" only if it comes from loopback,
is addressed to `localhost`/`127.0.0.1`, and carries no `X-Forwarded-*`/`Forwarded` header, so
everything through a tunnel needs pairing, and the desktop-only calls (exec, revert, the gates,
pairing codes, sign-out, stop, delete a flag) are refused with "Only from the desktop". The pairing
cookie is `Secure` over https. A tunnel to the app itself is the project's business: never serve
`demo-login.local.js` through it.

## Not yet

The rest of the 2026-12-09 desktop review is in [BACKLOG.md](BACKLOG.md).


Not built yet:

- editing nanoflow activities (mxcli prints no activity handles for nanoflows);
- error handlers;
- page parameters and variables;
- layout-grid rows and columns;
- editing layouts;
- an LSP-backed editor (`./mxcli lsp`);
- workflows;
- the navigation menu as a view of its own (the App Explorer lists it);
- the rest of the document types as diagrams;
- push notifications on the phone (they need HTTPS; the phone polls while it is open);
- before and after screenshots of a changed page in the review.
