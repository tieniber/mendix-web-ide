# MxReview

A visual review of the Mendix model changes in a pull request: microflows and nanoflows as diagrams
and step lists, domain models as diagrams, pages as a structure view and a themed preview, and a
property or text diff for everything else. It runs as a GitHub Action and produces **one
self-contained HTML file** that opens offline, on a desktop or a phone.

Forked from the web IDE in [mxcli-project-toolkit](https://github.com/MendixMau/mxcli-project-toolkit)
(branch `new/web-ide`): its renderers and diff logic are reused, read-only, with everything the page
needs captured at build time instead of served.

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
| `mxcli-version` | empty | an [mxcli](https://github.com/mendixlabs/mxcli) release tag; adds the MDL text view |
| `theme` | `true` | compile the app's theme SCSS (Dart Sass) for page previews |
| `comment` | `true` | the PR summary comment |
| `max-size-mb` | `50` | most data the page carries before compression; past it, the least important documents are listed without contents |
| `retention-days` | `14` | how long the artifact is kept |
| `token` | the workflow's token | fetches the two commits (`contents: read`) |

## Run it locally

```bash
npm ci
node src/gen/generate.mjs --repo path/to/app --base origin/main --head HEAD --out review.html
```

## What it shows

| Document | Views |
|---|---|
| Microflow, nanoflow | Picture (the diagram: added green, changed amber, removed as red ghosts), Steps (the flow as a list, diffed) |
| Domain model | Picture (entities, attributes, associations), Text |
| Page, snippet, layout | Preview (themed, phone size, changed widgets outlined, with a list of property changes inside them), Structure, Text |
| Enumeration | Picture (values in order), Text |
| Anything else | Text: MDL when mxcli is available, else the stored properties |
| Other files | Line diff |

Each card has a **Seen** box, kept in the browser per exact content: a document that changes again comes back unticked.

## How it works

`src/gen/generate.mjs` reads the `.mpr` unit index and the `.mxunit` blobs at both revisions with
`git cat-file`, works out the changed documents, and captures every answer the UI will ask for
(units at each side, the layouts and snippets a page draws, design properties, the compiled theme,
MDL) under the same `/api/...` URLs the web IDE's server answers. `src/ui/review.js` reads them from
the JSON block inside the page. `dist/ui.js` is the prebuilt UI (`npm run build`).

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
pull request gives under 1 MB.

## Development

```bash
npm ci && npm run build && npm test
```

`test/fixtures/testapp.bundle` is a git repository with a small Mendix 11 model and a `feature`
branch, built by `test/fixtures/build-testapp.py` from the toolkit's captured fixture model.
