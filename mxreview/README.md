# MxReview

A visual review of the Mendix model changes in a pull request: microflows and nanoflows as diagrams
and step lists, domain models as diagrams, pages as a structure view and a themed preview, and a
property or text diff for everything else. It runs as a GitHub Action and produces **one
self-contained HTML file** that opens offline, on a desktop or a phone.

It draws and compares documents with the same code as the [web IDE](../README.md) (`../shared/`), with
everything the page needs captured at build time instead of served.

**Status: early.** Mendix 10 and up, MPR v2 (an `mprcontents/` folder) only. GitHub only.

## Use it in a Mendix app repository

Copy [`examples/mxreview.yml`](examples/mxreview.yml) to `.github/workflows/mxreview.yml`. On every
pull request it:

1. fetches the merge base and the PR head without the repository's history, and of their files only
   the ones it reads: the model, the theme, and what the PR changes (no checkout, no Studio Pro, no
   mxbuild). A checkout with `fetch-depth: 0` earlier in the job is used as it is instead;
2. writes `mxreview.html` and uploads it as a workflow artifact (private to people who can see the repository);
3. posts one summary comment on the PR, updated on every push, with a link to the artifact.

A reviewer downloads the artifact, unzips it and opens `mxreview.html`.

| Input | Default | |
|---|---|---|
| `base`, `head` | the PR's base and head commits | any two revisions |
| `mpr` | the one `.mpr` in the repository | when there are several |
| `theme` | `true` | compile the app's theme SCSS (Dart Sass) for page previews |
| `comment` | `true` | the PR summary comment |
| `max-size-mb` | `50` | most data the page carries before compression; past it, the least important documents are listed without contents |
| `retention-days` | `14` | how long the artifact is kept |
| `token` | the workflow's token | fetches the two commits (`contents: read`) |

## Run it on your machine

Compare any two versions of an app (branches, tags, commits, or your uncommitted work) without
pushing anything. MxReview needs [git](https://git-scm.com/downloads) on the PATH, and either:

- **the executable**: download `mxreview` for your system from the
  [releases](https://github.com/tieniber/mendix-web-ide/releases) named MxReview (Windows x64, macOS Apple silicon and Intel, Linux x64 and arm64),
  unpack it, and put it on your PATH or double-click it. It brings its own Node.js. It is not
  code-signed yet: Windows SmartScreen asks once ("More info", "Run anyway"), and on macOS remove
  the download mark first: `xattr -d com.apple.quarantine mxreview`.
- **Node.js 22.13+** and a checkout of this repository: in `mxreview/`, `npm ci`, then `node bin/mxreview.mjs` (or
  `npm link` once, for an `mxreview` command).

```bash
cd path/to/YourApp-main      # the app's folder: the one with the .mpr

mxreview                     # pick the two versions in your browser
mxreview main feature/x      # review main...feature/x (as its pull request would show it)
mxreview main                # main...the current commit
mxreview main --uncommitted  # main...your files on disk, committed or not
mxreview --uncommitted       # what changed since the last commit
mxreview main --out r.html   # one HTML file, to share or keep (--open opens it)
mxreview pick                # pick in the terminal instead
```

Double-clicked, the executable opens the picker, which asks for the app's folder first.

Every page, the saved file included, is light or dark as your computer is set; `?theme=light` or
`?theme=dark` on the address picks one. Page previews keep the app's own theme.

With no versions named, MxReview opens a **version picker** in the browser: the app's branches
(local and remote, newest first), tags, and the commits of each, with a filter that also takes a
pasted commit id. On the right, **Uncommitted changes** is the app as Studio Pro last saved it:
changed files, new files git does not track yet, and deleted files all count, staged or not.
Before you compare, it says how many model and other files changed, where the two versions split,
and warns about a Mendix version change or an MPR v1 app. **Fetch remote** brings the remote
branches up to date; **Change app** opens another app (it remembers the ones you opened and finds
the apps in `Documents/Mendix`).

The review then opens in the same window. Its documents load as you open them, so a local review
has no size limit. **Save as file** writes the single HTML file, as `--out` does; on an
uncommitted review, **Refresh** reads the files again after you save in Studio Pro.

The page is served by MxReview itself on 127.0.0.1, under a random address that only this run
knows, and only to requests for that host and port. It reads the repository and changes nothing in
it, except when you ask: Fetch updates the remote-tracking branches, and **Flag this** adds a note to it. MxReview stops a minute after its last page
closes, or with Ctrl+C.

### Flagging what you see

In a review opened on your machine, **⚑ Flag this document** on an open card, or **⚑ Flag this** on a step,
entity or widget you click, leaves a note on it: a change, a bug or a question. It becomes a flag in the
app's `docs/flags/`, the same kind the [web IDE](../README.md) raises: the IDE lists it with a pin on the
element, and an agent picks it up with `/work-flags`. The flag file is written to the files on disk, whichever
versions you compare; commit it or leave it as you like. A saved HTML file and the one made in CI stay read-only.

## A document's history

```bash
mxreview history Core.ACT_Order_Save   # every version of one document, on a timeline
mxreview history Core                  # a module's name: its domain model
mxreview history Core.Order_Edit --at release/2.1   # up to a branch, tag or commit
```

Every commit that changed the document is a stop on a **scrubber**, oldest to newest; your
uncommitted changes, if any, are the last stop. Drag it, click a stop, use the arrow keys, or
**Play** through them. Each stop shows the commit (message, author, date) and what it changed in
the document, in the same views as a review: compared with the version before it, or with any
version you pick under **Compared with**. The tab you choose stays as you move along.

In MPR v2 each document is one file named by its id, so the history carries through renames and
moves to another module. A document deleted since is found too, with its history up to the
deletion. Commits that only re-saved it (the same content, stored differently) are hidden; a box
shows them. `<document>` can also be the path of its `.mxunit` file or its id. `--max <n>` keeps
the newest n versions (default 200).

### In Studio Pro

The Studio Pro extension puts **Show history (MxReview)** on a document's right-click menu, and
**Review uncommitted changes** in the Extensions menu, each opening in a Studio Pro tab. It brings
mxreview with it and runs it on the Node.js that comes with Studio Pro (10.24 or later), so there is
nothing else to install (it runs `mxreview serve`, which a tool like this can use too: it prints a
JSON line with its address and takes `POST open/history` and `open/review`). To install it, see
[studio-pro/README.md](studio-pro/README.md).

## What it shows

| Document | Views |
|---|---|
| Microflow, nanoflow, rule | Picture (the diagram: added green, changed amber, removed as red ghosts), Steps (the flow as a list, diffed) |
| Domain model | Picture (entities, attributes, associations, drawn like Studio Pro's domain model editor), Text |
| Page, snippet, layout, page template, building block | Preview (themed, Web / Tablet / Mobile, changed widgets outlined, with a list of property changes inside them), Structure (the widget tree at the same widths), Text |
| Enumeration | Picture (values in order), Text |
| Project settings, navigation, project and module security | Overview (tables and trees of what changed), Text |
| Anything else | Text |
| Other files | Line diff |

**Text** is the same readable text the web IDE shows, made from the model alone: a flow as its steps, a page as its widgets, the rest as an outline. It leaves out details, so a changed document also lists every stored property that differs. Passwords (the app's users, its configured databases) are never in a review, not even in a saved file: it only knows that one changed.

Every picture offers **Before / Changes / After**; the Steps list does too. Each card has a **Seen** box, kept in the browser per exact content: a document that changes again comes back unticked.

## How it works

`src/gen/review.mjs` reads the `.mpr` unit index and the `.mxunit` blobs at both sides with
`git cat-file` (or, for uncommitted changes, from disk: `../core/source.mjs`), works out the changed
documents, and answers every question the UI asks (units at each side, the layouts and snippets a
page draws, design properties, the compiled theme) under the same `/api/...` URLs the web IDE's
server answers. For a file, `src/gen/static.mjs` captures all the answers into a block inside the
page; locally, `src/server.mjs` answers them as they are asked. `src/ui/review.js` is the review UI,
`src/ui/picker.js` the version picker; `dist/` holds both prebuilt (`npm run build`).

Reading the app and its history is in `../core/`, the web IDE's too. The diagrams, page previews, flow steps and comparisons are in `../shared/`, and the review screen's
cards, views, sheets and styles in `../shared/review/`. The web IDE uses them too (its phone version
shows the same review), and `npm test` here drives both pages in a browser:
run `npm run build` here after a change there, and both test suites.

**What counts as changed.** A document whose file changed but whose content did not (fields
stored in another order, new internal ids, empty fields a newer version writes) is left out of the
list and named in a collapsed "re-saved" line. When the Mendix version differs between the two
sides, a change the upgrade made is grouped under "Converted by Mendix x → y": three or more
documents of one kind with exactly the same changed fields, one of them new, or a document of a type
the old version did not have. A document with any change beyond that shared pattern stays in the
list. `--show-resaved` turns both off.

**Fetching.** `src/ci/fetch.sh` finds the merge base from the two commits' history without trees or
files (`--filter=tree:0`, deepened 200, 2000, then all commits until git can name it), then fetches the
merge base and the head at depth 1 with `--filter=blob:none`, and in one request the files the
generator reads. The generator never runs `git archive`: in such a partial clone it would fetch every
file of the tree. On Sous (2,500 documents) a review fetched 17–45 MB in about 5 s instead of the
119 MB full clone, a gap that grows with every year of history.

**Size.** Both versions of every changed document go into the page. The old version is stored as its
differences from the new one (`src/ui/delta.js`), and all the data is gzipped; the browser unpacks it
(Chrome and Edge 80+, Safari 16.4+, Firefox 113+). Past `--max-mb` (input `max-size-mb`, default 50,
measured before compression), the least important documents are listed without their contents:
the domain model, pages and flows come first. Measured on a 2,500-document app, a 459-document change
gives a 9.9 MB file that is ready in 1 s on a desktop and about 4 s on a phone-speed CPU; a 30-document
pull request gives under 1 MB. Served locally the same review is ready in 0.1 s, with nothing left out.

## Development

From this folder (`mxreview/`):

```bash
npm ci && npm run build && npm test
```

`node scripts/build-exe.mjs` builds the executable for the machine it runs on into `build/`
(Node's single executable applications: one bundled script, the UI files as assets).
`.github/workflows/mxreview-release.yml` (at the repository's root) builds all five on their own runners, checks each one by reviewing
the test app, and attaches them to a release when an `mxreview-v*` tag is pushed.

To release a version: set `version` in `package.json` (the only place it is kept; `mxreview
--version` reads it), push that to `main`, then tag the commit and push the tag:

```bash
git tag -a mxreview-v0.7.1 -m "MxReview 0.7.1" && git push origin mxreview-v0.7.1
```

The release appears with the platforms that built; if one did not (GitHub sometimes has no macOS
runner free), re-run its failed job and its archive is added.

`test/fixtures/testapp.bundle` is a git repository with a small Mendix 11 model and a `feature`
branch, built by `test/fixtures/build-testapp.py` from the toolkit's captured fixture model.

## License

Apache License 2.0: see [LICENSE](LICENSE).
