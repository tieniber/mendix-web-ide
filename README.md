# Mendix Web IDE

A **read-only** browser IDE for a Mendix project (MPR v2): the App Explorer, microflow and
domain-model diagrams, page previews in the app's own theme, each document as text, search, usages, consistency problems and
what changed day by day, on the desktop and on a phone. It never writes the model. It has no npm
dependencies: Node 22.5+ only, for `node:sqlite`.

It is built to sit beside an agent: open it in Claude Code's side panel while Claude changes the
model, and pin notes (**flags**) on any element for the agent to act on.

This repository also holds **[MxReview](mxreview/README.md)**, in `mxreview/`: a visual review of the
model changes between any two versions, as a GitHub Action, a command, or a Studio Pro extension.
It has its own dependencies, tests and releases; the IDE needs none of them.

The two draw and compare documents with the same code, in `shared/`: plain ES modules with no build
step and no dependencies, which the IDE serves as they are and MxReview bundles. The review screen
itself (a document's card, its views, the sheets and their styles) is in `shared/review/`: the phone
IDE and MxReview both show it. Both read the app with `core/`, which only runs on a server: the model on
disk or at any version in git, what changed, and the flags. The app may be in a folder of a larger
repository. After a change in either folder, run `npm run build` in `mxreview/` and the tests of both.

## Quick start

1. In Claude Code, in the project's folder: `/plugin marketplace add tieniber/mendix-web-ide`, then
   `/plugin install mendix-web-ide@mendix-web-ide`.
2. `/web-ide` opens the IDE in the side panel. Without Claude Code:
   `npx github:tieniber/mendix-web-ide .` and open http://127.0.0.1:4317.
3. Open a document from the App Explorer (☰ in a narrow window), or press ⌘G and type its name.
4. Select an element and press **F** to pin a note on it for the agent: a flag.
5. `/work-flags` has the agent work the flags. Its answers and changes show in the Flags tab.
6. On a flag marked *To review*, **Review the change**, then **✓ Looks good** or **Not quite**.

The IDE shows the model **as last saved**: a change the agent has made but not saved yet does
not show until it saves. The Mendix CLI and Playwright are optional; what each adds is in the
table under *What it expects in the project*. Everything below is reference.

## Run it

In a Claude Code session, install the plugin once, then ask for it:

```text
/plugin marketplace add tieniber/mendix-web-ide
/plugin install mendix-web-ide@mendix-web-ide
/web-ide
```

`/web-ide` adds a `web-ide` entry to the project's `.claude/launch.json` and opens the IDE in the
side panel. `/work-flags` works the flags you pinned. `/add-feedback` adds a ⚑ Feedback button to
the app itself, so testers can raise flags from the running app (below).

Anywhere else, from the project folder:

```bash
npx github:tieniber/mendix-web-ide .                       # http://127.0.0.1:4317
npx github:tieniber/mendix-web-ide . --port 4318 --app-url http://127.0.0.1:8081 --lan
```

It finds the one `.mpr` in the folder (or takes an `.mpr`, `--project <App.mpr>` or
`MXIDE_PROJECT`). One server per project: give each its own `--port`.

### What it reads and writes

| | |
|---|---|
| Reads | `<App>.mpr` and `mprcontents/` directly, for everything it draws, lists, searches and compares; git for history; the Mendix CLI, when installed, for the agent's notation and the consistency check (dry runs only) |
| Writes | never the model. Flags in `docs/flags/`; its own state (phone pairings, flag pictures, the feedback token) in `.web-ide/`, which ignores itself in git |

### What it expects in the project

| Piece | Used for | Without it |
|---|---|---|
| the Mendix CLI (`mendix` on PATH) | the agent's own notation and step numbers in the Text view; the consistency check behind Problems | the IDE's own text; no Problems from a check. Everything else works |
| git | Changes by day, before/after, flag commits | no history views |
| `docs/flags/` | flags; created on the first one | — |
| demo users enabled (project security) | signing in for the before/after pictures of a flag | no pictures |
| Playwright (looked for in `PW_DIR`, the project's `tests/e2e`, the project folder, the IDE's folder, in that order) | the same pictures | no pictures |
| the `DevFeedback` module (`/add-feedback`, below) | flags raised from inside the running app | flags come from the IDE and the bookmarklet only |

Settings: `--app-url` or `MXIDE_APP_URL` (the running app, default `http://127.0.0.1:8080`);
`MXIDE_CAPTURE_USER` (the demo user for pictures when the tester is not one; default the first demo
user whose name has no "admin" in it); `MXIDE_MENDIX` (the Mendix CLI to run, default `mendix`;
`off` to never run it); `MXIDE_RUNTIME_LOG` (the app's log, default
`.mendix-cache/cli/run/runtime.log`, then `deployment/log/runtime.log`).

### Beside the Mendix CLI

The agent changes the model with the Mendix CLI (the `mendix` skill and its MCP tools). The IDE
shows what is **on disk**:

- A change the agent made in its session shows up once it is saved (`(save!)`). Until then the IDE
  shows the model as it was.
- While a session or Studio Pro has the project open, the CLI refuses a second normal open. The IDE
  therefore only ever runs it as a dry run (`mendix script run --dry-run`) and as
  `mendix app check --read-only-cache`, and never saves.
- The tree, usages, search, diagrams, previews and every before/after are read from the model files
  themselves, so they work with no CLI at all, and for any git revision.
- Modules shipped as a package (`modules/*.mxmodule`) and the System module are not in
  `mprcontents/`, so the explorer does not list them.

## What it does

| Area | Source |
|---|---|
| App Explorer (filterable tree) | the `.mpr` index and each unit's name, read by the server (`core/live.mjs`) |
| Microflow / nanoflow diagram | the unit's BSON: object positions, sizes, flows (Bezier control vectors), loops, case labels |
| Domain model diagram | entity locations, attributes (`NewType`), associations (connection points in %), cross-module associations |
| Page / snippet / layout structure view | the widget tree in the BSON, including pluggable widgets |
| Properties pane | what you click: an entity's attributes, an activity as the agent reads it (its step, numbered), a widget's outline, and every stored property |
| Text | the document as text, read-only: the Mendix CLI's notation (the numbered steps the agent reads and writes) when the CLI is installed, else the IDE's own outline of the unit. Before/after diffs always use the IDE's own, which it can make for any revision |
| Steps (microflows, nanoflows) | the flow as a list, top to bottom, branches indented under their condition, open flags counted per step: the phone's Steps view (`shared/steps.js`). A click selects the activity for Properties and ⚑ Flag; a double-click shows it on the Diagram |
| Model JSON | the decoded unit as it is stored |

### Activity outputs

As in Studio Pro, a microflow activity that produces a variable shows it underneath: its name in bold, and its type below it (`List of MyModule.Order`, `Boolean`, `Integer/Long`…). Parameters show the same way. Types come from the action itself (create, retrieve, create variable), from the project (`/api/types`: what each microflow, Java action and JavaScript action returns, attribute types for aggregates, and associations for retrieves over an association) and from the variables earlier activities produce (list operations, loops). Outputs that use the System module, which is not stored in the project, or a cast show the name only. Calls to a flow that returns nothing show no output, as in Studio Pro.

### Preview (design view)

Pages, snippets and layouts have a **Preview** view beside Diagram, like Studio Pro's design mode. It draws the page as the Mendix client would: inside its layout, with snippets expanded, in the DOM shapes and class names the client renders (`mx-layoutgrid` rows and columns, `mx-dataview-content`, scroll-container regions, `widget-gallery-item` …), styled by the app's own built theme (`deployment/web/theme.compiled.css` and its fonts and images, served read-only at `/appasset/`, so it works with the app stopped). Atlas design properties become their classes (from every module's `design-properties.json`, via `/api/preview-assets`).

- Data shows the way Studio Pro shows it: `[Attribute]` for an attribute, `[…]` for any other expression, one row of a list or gallery.
- Every widget shows (conditional visibility is not evaluated), and dynamic classes are not applied.
- Pluggable widgets: Gallery, Data grid 2, Combo box, Image, Switch, Badge and HTML element are drawn in their usual shape; the rest are a labelled box with their content slots inside.
- Phone / Tablet / Desktop sizes; the frame scales to fit. Click a widget to select it in Properties. Widgets from the layout cannot be selected; anything inside a snippet selects the snippet call.

**Before / after.** Every before/after view of a page, snippet or layout also has a **Preview**: the flag's Before / after dialog and the Changes-by-day document view on the desktop (side by side), and a commit's Review changes screen on the phone (Structure / Preview / Text, then a Before / After switch). Widgets are matched by `$ID` and compared by content (`shared/canon.js`); added ones are outlined green, changed amber, removed dashed red on the before side, and the first one is scrolled into view. Each side draws its layout and snippets as they were at that revision, so a changed top bar shows too (though only the page's own widgets are outlined).

## Flags: changes for an agent

The bottom panel (Problems, Flags, Find, Output) starts collapsed to its tab strip; the counts on the tabs still show. Clicking a tab opens it, and clicking the open tab again (or ▾) collapses it. A flag opened from a link opens it by itself; the choice is remembered. Open, it can be resized by dragging its top edge (the height is remembered) and maximized over the documents with ⤢ at the right of its tabs, or by double-clicking a tab. Opening Flags makes the panel at least half the editor's height.

Most changes are better asked for than made by hand. Select an element (an entity, an activity, a widget) and press **F**, or use **⚑ Flag** in the document bar or the Properties pane. With nothing selected, the flag is on the whole document. An entity's flag can name one of its attributes.

- A flag holds a kind (change, bug, question), your note, an anchor and the element as text at that moment.
  - Anchors are what the agent can find again: entities, attributes and associations by name, widgets by name, activities by model id, with the Mendix CLI's step number when the IDE knew it.
  - Each flag is one JSON file in `docs/flags/`, so flags are committed with the project.
  - A flag's pictures (the tester's screenshot, and the before and after the IDE photographs) are **not** in git: they are kept in `.web-ide/pictures/` on the machine that took them. A flag made by an older version has its pictures beside it in `docs/flags/`; they still show, and `git rm docs/flags/*.png docs/flags/*.jpg` takes them out of the project if you want that.
- Flagged elements carry a pin: amber for open, red when the agent asked you something, green for done in the last week. The **Flags** tab lists them.
  - Answer a question there. Answering reopens the flag.
  - Close or reopen a flag, delete it, or click its anchor to open the element.
- **The review model is the phone's.** The Flags tab groups open flags as the phone's Inbox does, in the order you act on them: *Waiting on you*, *To review*, *Fix committed, not closed*, *Stalled*, *Agent working*, *Open*. The status words are the phone's too (Needs you, Agent working, To review, Approved).
  - A done flag waits in *To review* until you give a verdict: **✓ Looks good** (the server stamps it reviewed; the phone shows the same) or **Not quite…**, which reopens it with your note in its thread for the agent's next pass. Approved and won't-fix flags are under *Closed*.
  - The Flags badge and the tab title count what is waiting on you: questions, flags to review, and fixes committed but not closed.
- `/work-flags` in Claude Code works the queue (this plugin's `skills/work-flags/SKILL.md`).
  - It reads each flag, then asks, answers or makes the change the way the project's CLAUDE.md says changes are made.
  - It commits one flag per commit, with a `Flag: <id>` trailer. The IDE finds the commit by that trailer and shows it on the flag.
  - Its status updates go through `mendix-web-ide-flags` (`bin/mendix-web-ide-flags.mjs`), never hand-edited JSON.
- The IDE and the agent can write the same flag at the same moment: each write takes a lock for that flag (in `.web-ide/locks/`, never in git), so neither drops the other's change.
- **Archiving.** `mendix-web-ide-flags archive` moves closed flags (approved, or won't fix) not touched for 30 days, with any pictures an older flag has beside it, to `docs/flags/archive/`, which the IDE does not list. `archive --before <date>` picks another cut-off, `list --archived` shows what is there, and `unarchive <id>` brings one back. Nothing is deleted, and you commit the move yourself.
- The IDE polls `docs/flags/` every 4 seconds, so the agent's answers and status changes appear while you work.
- **Review the change** on a flag with a fix shows what the phone shows: the commit that carries the flag's `Flag:` trailer, every document and file it touched (parent → commit, so later work does not leak in), opening on the flagged document, with the flag's note, the agent's fix and the verdict buttons on top. A done flag that no commit names (or one stalled in progress) shows the working tree against the last commit instead, with a warning that other work in progress shows too. It is the Changes by day viewer on one commit: Preview, Diagram, Properties and MDL per document, ⚑ on any change.
  - **On screen** comes first for a flag raised from the running app, as on the phone: the screen before the fix against the screen after it, wiped with a slider (or by dragging across the picture), the flagged widget boxed dashed blue and what the fix added or changed boxed green. Before is the real-browser photo taken when the flag arrived, or the tester's own screenshot; the tester's screenshot is one click away either way. With no after picture yet it says why, and **Capture now** / **Try again** takes one (`POST /api/flags/<id>/capture`); **Photograph it as it is now** takes a before for a flag not done yet.
- **Before / after** is still there for a flag with no fix yet:
  - Before is the document at the last commit before the flag was made. After is the model now.
  - The Diagram tab draws both sides, scrolled together. Added, changed and removed objects are marked, and the flagged element is outlined.
  - The Text tab diffs the element as it was when flagged against how it is now.

## Navigation

- **Goes to.** Any qualified name inside the selected object that names a document is listed under "Goes to" in the Properties pane, for example a called microflow, a shown page, a snippet, an entity or a generalization. Click a name to open it. Cmd/Ctrl+click the object (on the diagram, or a widget in Preview) to follow its first one. With nothing selected the list covers the whole document.
- **Used by.** The Properties pane lists everything that refers to the open document, with how (show_page, action, and so on), and loads by itself. Click one to open it, marked where it mentions this document. "Find usages" (results in the Find tab) is still offered for a selected entity, one of its attributes, or an association.
- **Search.** The box at the top (⌘⇧F) searches the model files. It covers captions, messages, documentation, and flow, page and expression bodies. Results are grouped per document, with the matching text.
- **Back / forward.** ‹ › in the top bar, or Alt+←/→, move through the documents you visited.
- **Go to a document (⌘G / Ctrl+G).** A box that finds any document by name: by its start (`order`), by word starts (`dsol` → `DS_OrderList`), or by several words matched against the name, folder path and kind (`sales domain`, `order page`). With nothing typed it lists the documents you opened most recently. ↑↓ and Enter open one.
- **App Explorer layout**, as in Studio Pro: an **App** folder on top (Settings, Navigation, Project Security with its user roles and demo users, System Overview), then System, then a **Marketplace Modules** folder, then your own modules, each module there with its version (from the `marketplace` mark the server puts on module nodes in `/api/tree`). Modules come in Studio Pro's own order: each module stores a `NewSortIndex` (the order you drag them into in Studio Pro), which the server sends as `sortIndex` on module nodes in `/api/tree`; ties go by name. Under App the order is Studio Pro's: Settings, Security, Navigation. The two folders exist only in the browser; the phone's Browse tab groups and orders the same way.
- **App Explorer filter.** Every word must appear in the document's qualified name or its label, so `domain` finds each module's Domain Model and `sales domain` finds the Sales module's.
- **Links and reloads.** The open tabs and each one's view (Preview, Diagram, Text…) are kept per browser and come back after a reload or an IDE restart. The address names what is in front, `#/doc/<type>/<qualified name>`, or `#/flag/<id>` while a flag is open in the Flags tab, so a pasted link opens the IDE on that document or flag.
- **On the phone.** Every document ends with "Goes to" and "Used by" cards. A microflow step has a Go to button, and tapping a widget in a page preview opens a sheet listing what it points at. Back returns to the document you came from.

## Problems

With the Mendix CLI installed, the IDE runs `mendix app check` over the project (about 6 s, read-only, cached until the model changes): the errors, warnings and deprecations Studio Pro would show. It shows each document's own problems:

- **Doc bar:** a ⚠ count.
- **Problems tab:** the list. Click a problem to select its element.
- **Diagram pins:** amber ⚠ pins on the elements that warnings are about. Info-level problems are listed but not pinned.
- **Properties pane:** the problems on the selected element.

The check names the element by id, so a problem lands on its activity, entity or widget. Problems it can't place stay on the document. Without the CLI the tab says there is no check; the app log's errors are still listed.

**⚑ Flag** on a problem opens the flag dialog with the code, message and advice already in the note, so a finding goes to the agent in one step.

### Runtime errors

The Problems tab also lists errors from the running app, tagged *app log*.

- **App log.** Errors from the running app, read from `.mendix-cache/cli/run/runtime.log` (what `mendix app run` writes) or `deployment/log/runtime.log`; `MXIDE_RUNTIME_LOG` names another. The log is re-read when it changes.
  - Each Mendix stack frame (`at Module.Flow (ActionType : 'caption')`) becomes a problem on that microflow. The innermost frame is the failing activity, marked ✖ red. The outer frames are the calls that led there, marked ⚠.
  - The activity is found by its action type, then by the words its runtime caption shares with the activity's properties. Captions are mostly generated, not stored.
  - A data-source error also lands on the page widget it names.
  - Errors from an earlier run of the app are listed but not pinned, since they may already be fixed.
  - **Hide** puts an app-log error away until it happens again (kept per browser; **Show N hidden errors** brings them back). **⚑** flags it, with the message, count and path attached; with no document open, the errors from the current run are listed with both buttons.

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
any phone on the LAN, with no pairing. **That button is a small Mendix module in the app
(`DevFeedback`), not part of the IDE.** The plugin's `/add-feedback` skill adds it to any web app:
it describes what to build and where it goes, and `feedback/` holds the two JavaScript action
bodies and the screenshot library it copies in. The module is off wherever its `IdeUrl` constant is
empty, so only local runs have it.

The app's **server** talks to the IDE, on loopback; the tester's browser never does. If the IDE is
down, the module keeps the note in the app's database and sends it later.

#### In-app feedback API

What the module is built against. JSON in and out; only the `/api/inapp/` routes answer other
origins (CORS), and only local or LAN ones.

**The feedback token.** By default these routes answer anything that can reach the IDE: the app's server, but also another page open in the same browser, or another machine when the IDE runs with `--lan`. `mendix-web-ide-flags feedback-token` makes a token (kept in `.web-ide/feedback-token`) and prints it; from then on every `/api/inapp/` request must send it in an `X-Ide-Token` header or is answered 403. Put it in the module's `IdeToken` constant for local runs. The bookmarklet carries it, so drag it to the bookmarks bar again after making one. `feedback-token off` goes back to no token.

| Request | Body / query | Answer |
|---|---|---|
| `POST /api/inapp/feedback` | the note (below), up to 12 MB | `{"id":"F-…"}`, or 400 `{"error":"…"}` |
| `GET /api/inapp/feedback/status?ids=F-…,F-…` | up to 50 flag ids | an array, one per id: `{id, status, kind, note, created, updated, reviewed, where, thread, resolution}`, or `{id, gone:true}` for a deleted flag |
| `POST /api/inapp/feedback/<id>/reply` | `{"text":"…"}` | that flag's status object; a flag waiting on the tester (`needs-info`) goes back to `open` |

The note:

| Field | | |
|---|---|---|
| `kind` | `bug` \| `change` \| `question` | anything else is `change` |
| `note` | string, required | the tester's words |
| `user` | string | the signed-in user, **stamped by the app's server**; the before/after pictures sign in as this user when it is a demo user |
| `names` | string[] | the tapped widget's `mx-name-*` chain, innermost first; empty for a whole page |
| `text` | string | the text the widget showed |
| `href`, `title` | string | the browser's address and page title |
| `roles` | string | the user's role names, comma-separated |
| `screen` | `"<w>x<h>@<dpr>"` | the viewport, so the pictures are taken at the same size |
| `view` | `{scroll:[{sel,top}], tabs:[name], rect:{x,y,w,h}}` | where the tester was: scroll offsets, open tab pages, the widget's box |
| `screenshot` | `data:image/jpeg;base64,…` | optional; saved next to the flag |

The IDE resolves `names` (and the page in `href`) to the page or snippet that defines the widget,
raises a flag on it with `context.from = "app"`, and starts the *before* picture at once.

## Understanding a document

The Properties pane shows more under **Goes to** and **Used by**:

- **Who can access.**
  - Pages show who can open them; microflows and nanoflows, who can call them from the client. Each module role is listed with the user roles that carry it.
  - On a domain model, select an entity to see its access rules: roles, create and delete, default member rights, XPath, and the rights per member.
  - Snippets and layouts have no access of their own. The pane says so.
- **Enumerations** show their values and captions as a table.
- **? Ask about this** asks Claude about the document, or about the selected element.
  - It gets the element as text and may read the project's files for the why.
  - It runs with only the Read, Grep and Glob tools, no MCP servers and no saved session. So it cannot run the Mendix CLI or change anything.
  - The answer comes back in the dialog, usually within about 15 s.

## Changes by day

**Changes by day** in the top bar shows everything that changed on one day.

- **The range:** "before" is the last commit before the day began. For a past day, "after" is the last commit of that day. For today, "after" is the working tree by default (staged, unstaged and new files git does not track yet), so model work that is not staged shows too; it can be switched to staged only, or commits only, and the choice is remembered. Flag files, e2e artifacts and machine state some toolchains rewrite on every run (`.claude/loop/`, a progress report) are left out.
- **Navigation:** ‹ › step through the days, and the day's commits are listed at the top.
- **The list on the left:** model documents grouped by module, marked A (added), M (changed) or D (deleted), with how many commits touched each. Other files in the repo are listed after them. Documents that are no longer in the model sit in their own group, because their module can't be looked up any more.
- **A microflow, page, snippet or domain model:**
  - **Diagram** draws before and after side by side. Click a marked object to see its properties.
  - **Steps** (microflows and nanoflows) lists the flow as the phone's Steps view does, with the steps added, removed or changed marked (a changed step shows what it was, or which properties changed). Click a step to see it on the Diagram.
  - **Properties** lists, per added, changed or removed object, each stored property that differs: before → after. References are shown by what they point to, and flows as "from → to". Positions are left out.
- **Other documents:** a property list.
- **Other files:** a line diff.
- **Saved again with no change:** a Mendix upgrade, Studio Pro or a script may rewrite a document's file (field order, internal ids) without changing it. Those documents are named in one line at the end of the list, not listed as changes, here and on the phone.

### Comparing two versions

**Compare versions…** in Changes by day compares any two branches, tags or commits, with the same list and views. Leave *After* empty for the files on disk, committed or not. **From where they split** (on by default) compares as a pull request does: what landed on *Before* since the two parted is left out.

### A document's history

**History** on an open document lists every commit that changed it, newest first, with an uncommitted change on top (the newest 200). Each shows what it changed against the version before, or against any version picked in *Compare with*. **Whole commit** opens everything that commit changed.

### Reviewing a day

The day view is also where changes are reviewed:

- The day's commits are listed at the top; click one to review that commit on its own.
- **Mark seen** (R) ticks a document or file and jumps to the next unticked one; N jumps without ticking. (This is a private reading aid; approving a fix is the flag's **Looks good**.)
  - Marks are kept per exact content (git blob id), so a document that changes again comes back unticked.
  - A counter shows how many are done. Marks live in this browser (localStorage).
- **⚑ Flag** on a document, or ⚑ on any changed object in Properties, raises a flag that carries the review context: the day, the commits, the before and after revisions, and the property changes as its snapshot.
- **Text** shows the document as text at both revisions and diffs the two, read straight from git: nothing is unpacked.
- **⚑ Follow-up** in a flag's Before / after view raises a new flag linked to the old one.

### Grouped flags

**Shift+F** adds the selected element to a group, shown with a dashed purple outline. **F** then flags the whole group as one request, and every element gets the pin. **Esc** clears the group.

### Flag states and notifications

- **Stalled.** A flag that says in progress with nothing written for 20 minutes gets a *Stalled* chip and a banner offering **Put back to open**: a session may have claimed it and stopped.
- **The fix.** A done flag shows the agent's full closing message above its commit.
- **New reply.** A flag with an agent message you have not opened here gets a *New reply* chip, until you open it (kept per browser).
- **⚑ Flag the app** (Flags tab) raises a flag on the app as a whole (anchor type `project`), as the phone's New flag does with no document picked.
- **🔔 Notify me** turns on desktop notifications while the IDE tab is in the background. They fire when:
  - a flag moves to needs-info (the agent asked something);
  - a flag is done.
  A toast shows in the tab either way. The tab title counts the flags waiting on you, e.g. `(1) Mendix Web IDE`.

## Model watch

The IDE checks the model's write stamp every 4 seconds. When the model has changed and then stayed the same for one more check, it reloads every open tab whose unit changed, keeping the scroll position. Such a change can come from the agent, Studio Pro or git. A guarded exec that rolls back is not caught halfway, because of the extra check.

- A reloaded tab shows ↻ for a few seconds, and the Output panel names it.
- A tab whose document is gone from the model gets a banner saying so.


## The storage format, briefly

- `App.mpr` is a SQLite index. Its `Unit` table has `UnitID`, `ContainerID` and `ContainmentName` (UUIDs stored as little-endian GUID bytes), plus `ContentsHash`, which is the base64 SHA-256 of the unit file.
- `mprcontents/ab/cd/<uuid>.mxunit` holds one BSON document per unit. Every object has `$Type` and `$ID`. Every array starts with an integer marker (1/2/3) before its items; `core/bson.mjs` strips it.
- Within a document, objects reference each other by `$ID` (`OriginPointer`, `ChildPointer`). Across documents they use qualified names (`Form: 'MyModule.App_Default'`).
- Microflow coordinates are object centres. Objects inside a loop are relative to the loop's top-left.
- The System module is not stored in the project. It comes with the runtime.

## On a phone

`/m/` is a phone version for reviewing and flagging, not for editing. It works with the same server and the same flags.

```bash
npx github:tieniber/mendix-web-ide . --lan   # also listens on the LAN
```

- **Pairing.** On the desktop, press **Phone** in the header. It shows the LAN address and a 6-digit code that works once, for five minutes.
  - On the phone, open the address and type the code. The phone then keeps a cookie for 90 days. The server stores only a hash of it, in `.web-ide/phone-sessions.json`, which git ignores.
  - Five wrong codes lock pairing for ten minutes.
  - The Phone dialog lists the paired phones and can sign them all out.
- **What a phone may not do.** Without `--lan` the server answers on 127.0.0.1 only, as before. With it, every request from another machine needs the cookie. Even with the cookie, a phone cannot:
  - hand out pairing codes or sign phones out;
  - delete a flag.
- **Inbox.** Flags are grouped as Waiting on you (the agent asked), To review (done, with a commit), Agent working, Open, and Closed.
  - A flag opens to its thread. From there you can reply, which puts a needs-info flag back in the queue, or reopen it.
  - The list polls every five seconds. A flag that turns needs-info or done raises a toast, and the tab title counts what is waiting.
- **One page per flag.** Once a flag has a fix, its page reads top to bottom in the order you check it: what was asked; **The fix** (the agent's summary and the commit); **On screen** (below); **What changed**, the commit's documents inline (the commit carrying the flag's `Flag:` trailer; other files folded); and the **Conversation**, folded. **Looks good / Not quite** sit in a bar fixed to the bottom while the flag waits for your verdict. An open or in-progress flag shows its conversation and reply box instead. A commit opened from the Changes tab still has its own Review changes page, which links to the flags it resolves.
- **Each changed document** is a card:
  - The default view: **Steps** for microflows and nanoflows, **Preview** for pages, snippets and layouts (see Preview above), **Picture** for the domain model and enumerations, **Overview** for security, navigation and settings, **Text** for the rest.
  - **Picture** draws the change, with Before / Changes / After:
    - **Microflows and nanoflows** as their real diagram. New activities are green, changed ones amber, and removed ones are faded red ghosts drawn where they used to be. A ghost whose old place is now taken moves to a row under the flow. Pinch or −/Fit/+ to zoom; drag to pan.
    - **The domain model** as its diagram. Changed entities are boxed amber, new attributes are green, removed ones struck through in red, and a changed type reads `String → Integer`. Removed entities and associations are ghosts.
    - **Pages, snippets and layouts** as a phone-sized mock-up, with widgets coloured the same way and a banner when page-level settings changed.
    - **Enumerations** as their list of values, in order: name and caption. New values are green, removed ones struck through in red where they were, a changed caption reads `old → new`, and a value that moved is marked "moved" with its old and new position.
    - Tap any marked item for what changed: the expression, caption or setting, before and after.
  - **Steps** (flows) is the step-list diff: added steps get a green bar, removed steps are struck through, changed steps get an amber bar with the old value. Runs of unchanged steps are folded (**Collapse unchanged steps** turns that off). **Text** (everything else) is a line diff of the document's text, with every stored property that changed under it.
  - **On screen** (flags raised from the running app): the tester's screenshot against the same address in the app after the fix, with a slider between them and the widgets the fix added or changed boxed in green (the flagged widget, dashed blue).
    - **Before** is the same spot photographed by a real browser (Playwright, as the tester if they are a demo user) the moment the flag arrives, so the two halves are like for like. The ⚑ button records where the tester was (open tabs, scroll offsets, the flagged widget's box); both pictures replay it. The tester's own html2canvas screenshot sits under "What the tester saw".
    - When the changed widgets are not on screen at that address (conditional visibility, a page reached by clicking), the after picture is still taken, unboxed, with a note, instead of nothing.
    - A phone page left open reloads itself (when nothing is half-written) once the files in `public/m/` or `shared/` change, so an open home-screen app does not keep old code.
    - The after picture is taken automatically within 30 seconds of a done flag's commit appearing; **Capture now** / **Capture again** does it on demand (`POST /api/flags/<id>/capture`, allowed for a paired phone).
    - `capture.mjs` signs in as the tester if they are a demo user (else `MXIDE_CAPTURE_USER`, else a non-admin demo user) with that demo user's password from the model, opens the address at the tester's screen size, and saves `docs/flags/<id>.after.jpg`. When the flagged widget is not on the screen that address opens (a page with no address, or one the phone layout sends home), it taps its way there: first along the routes the model gives (the widgets that open the page, directly or through a nanoflow or microflow that shows it, such as the top bar's gear for Settings), then by trying the screen's own buttons a few taps deep. The note says which taps reached it. It uses whichever Playwright the machine has (`PW_DIR`, the project's `tests/e2e`, `~/Projects/*`), and the app at `--app-url`.
    - An address only reaches a page, not a tab, a scroll position or a popup. If none of the changed widgets is on the page it opens, there is no after picture and the card says so; the Structure tab still shows the change as a mock-up.
  - **Looks good** marks the flag reviewed. **Not quite** reopens it with your note.
  - ⚑ on any step or document raises a follow-up flag carrying the review context.
- **Not committed yet.** A done flag that no commit names (or one stalled in progress) shows **What changed · not committed**: every model document and file changed or added in the working tree, against HEAD, with the same cards. It is the whole working tree, so other work in progress shows too; the banner says so (`/api/m/pending`).
- **Stalled.** A flag that says in progress with nothing written for 20 minutes is listed under *Stalled* with **Put back to open**: a session may have claimed it and stopped.
- **Inside the changed widgets.** Under a page's Preview, each widget the change kept but changed lists its property differences (`pagination: virtualScrolling → buttons`), and says so when none of it shows in the picture. Tap one for before and after. The phone review draws the phone size only.
- **New flag** (+ in the Inbox header): on a document picked by name, or on the whole app (anchor type `project`). **Flag this commit** on a commit's review. (App-log errors are flagged and hidden from the desktop's Problems tab.)
- **Inbox.** Cards are newest first with a day line where a group spans days; *New reply* marks an agent message you have not opened (kept per phone).
- **Changes.** The last 40 commits that touched the model, each opening the same review. The list is cached until HEAD moves.
- **Browse.** Find a document by name.
  - A microflow or nanoflow opens as a step list. Decisions become labelled branches; a branch that ends (a return) is shown as a branch while the flow carries on. Loops indent their body.
  - Tapping a step shows what it does, where it goes, its flags, Ask, and Flag this step.
  - Anything else opens as text.
- **Recent** lists the documents with a flag still open (or a fix to review) first, then the documents that changed lately, newest first: what is changed but not committed yet (added, changed, deleted), then the last 30 documents the model's commits touched, by day, each with its time and commit. Back from a document returns to it. (It replaced the App tab, which opened the running app and listed its log errors; `#/app` still opens if linked.)
- **Browse** opens on the project laid out like Studio Pro's App Explorer:
  - **App**: Settings, Project Security, the user roles and the demo users, then Navigation (and each navigation profile), as Studio Pro orders them.
  - **Modules**: System, then the **Marketplace Modules** folder, then your own modules. A module opens on its Domain Model, then its folders.
  - **Marketplace modules**: a folder of the modules installed from the Marketplace, each with its version. A server started before this change sends no marks; the phone then lists every module under Modules and says to restart it. The server reads `FromAppStore` / `AppStoreVersion` from each module and adds `marketplace: <version>` to its node in `/api/tree`.
  - Pages, snippets and layouts open on Preview, the domain model and enumerations on Picture, project items as text.

Steps in a diff are aligned by what they do (kind and title). A tool can give an object's id to a different step when it rewrites a flow, so ids are only a tie-breaker.

### From anywhere (a tunnel)

The IDE can be put behind a tunnel (ngrok or similar) so a phone on any network reaches it; it
pairs like a phone on the Wi-Fi. A request counts as "this machine" only if it comes from loopback,
is addressed to `localhost`/`127.0.0.1`, and carries no `X-Forwarded-*`/`Forwarded` header, so
everything through a tunnel needs pairing, and the desktop-only calls (pairing codes, sign-out,
delete a flag) are refused with "Only from the desktop". The pairing
cookie is `Secure` over https. A tunnel to the app itself is the project's business: an app with demo
users enabled should not be reachable from outside.

## Not yet

The rest of the 2026-12-09 desktop review is in [BACKLOG.md](BACKLOG.md).

Not built yet:

- error handlers;
- page parameters and variables;
- layout-grid rows and columns;
- workflows;
- the navigation menu as a view of its own (the App Explorer lists it);
- the rest of the document types as diagrams;
- push notifications on the phone (they need HTTPS; the phone polls while it is open).

## License

Apache License 2.0: see [LICENSE](LICENSE).
