# MxReview in Mendix Studio Pro

A Studio Pro extension that opens MxReview in a Studio Pro tab:

- **Show history (MxReview)** on a document's right-click menu in the App Explorer: the
  document's history on a timeline (`mxreview history`).
- **Extensions ▸ MxReview ▸ History of the open document**: the same, for the document open in
  the editor.
- **Extensions ▸ MxReview ▸ Review uncommitted changes**: your changes since the last commit.
- **Extensions ▸ MxReview ▸ Compare commits**: pick two versions; the review opens in a tab of its own.

Inside those tabs, work goes on in Studio Pro's own tabs rather than within the page:

- A document in a review opens **in a tab of its own** (the icon on its card, or *Open in new tab*),
  showing that document alone.
- **History** on a document's card opens its history in a new tab.
- **Open in Studio Pro** (a document's card, a history's header) opens the document's editor, and
  the documents a step or a widget refers to open there too.

The pages ask for these through `mxreview serve`, which writes each request on its output as a
line of JSON for the extension: `{"open":{"title","url"}}` or `{"edit":{"id","name"}}`. The server
makes the addresses itself, so a page can only open MxReview's own pages.

The extension brings mxreview with it (`MxReview/mxreview/`, about 1 MB zipped) and runs it on the
Node.js that comes with Studio Pro, in `<install>/modeler/tools/node/<platform>/`: there is nothing
else to install. It runs `mxreview serve`, one per app, stopped with Studio Pro, and shows its
pages. It needs Studio Pro 10.24 or later (the first with Node.js 22, which mxreview needs; 10.18 to
10.23 have Node.js 20), an app in Git with MPR v2, and git on the `PATH`. The tabs are light or dark
as Studio Pro is.

## Install

1. From the release, take the zip for your Studio Pro:
   - `mxreview-studio-pro-10.24-11.6.zip` for Studio Pro 10.24 to 11.6
   - `mxreview-studio-pro-11.7.zip` for Studio Pro 11.7 and later
2. Unzip it into the app's `extensions` folder, so that you have
   `<app>/extensions/MxReview/MxReview.StudioPro.dll`, `manifest.json` and the `mxreview` folder.
3. Start Studio Pro with `--enable-extension-development` (extensions that are not from the
   Marketplace load only then), and open the app.

To use another mxreview instead, set the `MXREVIEW_PATH` environment variable to it (an executable
from the release, say). If the extension has no `mxreview` folder or Studio Pro no Node.js, it uses
an `mxreview` on your `PATH` or in the usual install folders. If mxreview cannot start or fails, the
extension says so in a message box, with what mxreview printed.

## Build

```bash
studio-pro/pack.sh        # both zips, into build/ (needs npm ci done, and the .NET 10 SDK)
```

`check/` does what the menu items do, without Studio Pro, against an app folder. It runs the
mxreview that pack.sh built (`build/mxreview-js`) on the node `MXREVIEW_NODE` names:

```bash
MXREVIEW_NODE="$(command -v node)" dotnet run --project studio-pro/check -- <app folder> <document>
```

CI runs it on the test app (needs the .NET 8 runtime too).
