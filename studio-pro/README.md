# MxReview in Mendix Studio Pro

A Studio Pro extension that opens MxReview in a Studio Pro tab:

- **Show history (MxReview)** on a document's right-click menu in the App Explorer: the
  document's history on a timeline (`mxreview history`).
- **Extensions ▸ MxReview ▸ History of the open document**: the same, for the document open in
  the editor.
- **Extensions ▸ MxReview ▸ Review uncommitted changes**: your changes since the last commit.

The extension is small (about 25 KB). It runs the `mxreview` command you already have
(`mxreview serve`, one per app, stopped with Studio Pro) and shows its pages. It needs an app
in Git with MPR v2, that is Studio Pro 10.18 or later. The tabs are light or dark as Studio Pro is.

## Install

1. Install `mxreview` (see the main README) so that it is on your `PATH`, or set the
   `MXREVIEW_PATH` environment variable to the executable. Otherwise the extension also looks in
   the usual places: `%LOCALAPPDATA%\Programs\mxreview` on Windows; `/opt/homebrew/bin`,
   `/usr/local/bin`, `~/.local/bin`, `~/bin` and `~/mxreview` on macOS and Linux.
2. From the release, take the zip for your Studio Pro:
   - `mxreview-studio-pro-10.18-11.6.zip` for Studio Pro 10.18 to 11.6
   - `mxreview-studio-pro-11.7.zip` for Studio Pro 11.7 and later
3. Unzip it into the app's `extensions` folder, so that you have
   `<app>/extensions/MxReview/MxReview.StudioPro.dll` and `manifest.json`.
4. Start Studio Pro with `--enable-extension-development` (extensions that are not from the
   Marketplace load only then), and open the app.

If `mxreview` is not found or fails, the extension says so in a message box, with what mxreview
printed.

## Build

```bash
studio-pro/pack.sh        # both zips, into build/ (needs the .NET 10 SDK)
```

`check/` does what the menu items do, without Studio Pro, against an app folder:

```bash
MXREVIEW_PATH=/path/to/mxreview dotnet run --project studio-pro/check -- <app folder> <document>
```

CI runs it on the test app (needs the .NET 8 runtime too).
