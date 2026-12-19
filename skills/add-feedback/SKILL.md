---
name: add-feedback
description: Add the in-app ⚑ Feedback button to a Mendix web app, so testers can tap a widget or page in the running app, write a bug, change or question, and have it arrive in the web IDE as a flag (docs/flags/) for an agent to work. Use when the user says /add-feedback, asks for a feedback button, in-app feedback, or "let testers flag things from the app". Also /add-feedback remove, to take it out again.
---

# Add the in-app ⚑ Feedback button

This skill says **what to build and where it goes**, not how to type it: build it with whatever
the project already uses to change its model (the Mendix CLI, Studio Pro…). Everything
below is a specification; the only files to copy verbatim are the three in `feedback/`.

The files live in this plugin's root, two folders above this skill's base directory:

| File | What it is |
|---|---|
| `feedback/JS_Feedback_Wait.js` | the whole overlay: body of a JavaScript action |
| `feedback/JS_Feedback_Result.js` | body of the second JavaScript action |
| `feedback/html2canvas.min.js` | screenshot library (html2canvas 1.4.1, MIT), copied into the app's theme |

## What the tester gets

A round ⚑ button floats bottom-right on every page (clear of a bottom tab bar). Tapping it offers:

- **Flag something on this page**: the next tap picks a widget (highlighted in red, the tap does
  not reach the app), then a form: Bug / Change / Question, a note, "include a screenshot".
- **Flag the whole page**: the same form without a widget.
- **My feedback**: the tester's own notes with their status (Waiting, Being worked on, Agent has
  a question, Done, Not doing), the agent's replies, and a box to answer a question. A red count
  on the ⚑ shows questions waiting for them.

The overlay draws itself in a shadow DOM, so the app's styling cannot touch it and it cannot
touch the app.

## How it is wired, and why

```
tester's browser ──(nanoflow, every 2 s)──► app server microflow ──(REST, loopback)──► web IDE :4317
   JS_Feedback_Wait  ◄── answer ── JS_Feedback_Result                              /api/inapp/*
```

The browser never talks to the IDE. The app's own server does, on the developer's machine. So:
the note is stamped with the **signed-in user** by the server (a tester cannot claim to be someone
else); it is **saved in the app's database first** and sent again later if the IDE is down; a
phone on the LAN needs no access to the IDE. The polling nanoflow is how the overlay reaches a
microflow without a custom widget or a published REST service.

## Before you start

Check these first, and ask about any that is missing in one message:

- **App security is on** (prototype/demo or production). With security off there is no signed-in
  user to stamp the note with. Turning it on is the user's decision: ask.
- **The Events widget** (`com.mendix.widget.web.Events`, from the Marketplace) is in `widgets/`.
  A blank app does not have it. If your tool cannot download Marketplace content, ask the user
  to add it.
- **Which user roles** testers sign in with (section 5), and whether demo users are on (section 6).

## What to build

One new module, called **`DevFeedback`** (keep the name: the IDE and the tester docs use it).
Every name below is in that module.

### 1. Module role, entity, constant

- Module role **`User`**: "Send in-app feedback (development builds only)".
- Persistent entity **`FeedbackNote`**, one per note a tester sent:

  | Attribute | Type | Meaning |
  |---|---|---|
  | `CreatedAt` | Date and time | when it was sent |
  | `Payload` | String, unlimited | the JSON for the IDE; cleared once the IDE has it |
  | `FlagId` | String(40) | the IDE's flag id (`F-…`) once sent |
  | `Status` | String(20) | `unsent` or `sent` |
  | `Error` | String(500) | why the last send failed |

  Reference association **`FeedbackNote_User`** to `System.User` (owner: the note; deleting the
  user deletes their notes).
  Access for `DevFeedback.User`: **read only, own notes only** (XPath
  `[DevFeedback.FeedbackNote_User = '[%CurrentUser%]']`), no create, no delete: only the
  microflows below create and change notes.
- String constant **`IdeUrl`**, default **empty**. Empty means feedback is off: the ⚑ never
  appears and the server answers `off` to everything.
- String constant **`IdeToken`**, default **empty**. When it is not empty, every call to the IDE
  below carries the header `X-Ide-Token: <IdeToken>`. The IDE refuses calls without it once the
  project has a token (section 5).

### 2. The server microflow: `ACT_Feedback_Handle`

One String parameter `Payload`, returns a String. It is the only thing the browser calls. Grant
it to `DevFeedback.User`. `Payload` is `<op>:<rest>`:

| Request | What it does | Answers |
|---|---|---|
| `IdeUrl` empty (any request) | nothing | `off` |
| `enabled:` | nothing | `on` |
| `submit:<json>` | see *Submit* | the IDE's answer `{"id":"F-…"}`, `{"queued":true}` if the IDE is unreachable, or `{"error":"…"}` |
| `mine:` | see *Mine* | `{"unsent":<n>,"flags":[…]}` or `{"unsent":<n>,"error":"The IDE on the Mac did not answer."}` |
| `reply:<flagId>:<json>` | see *Reply* | the IDE's answer, or `{"error":"…"}` |
| no `:`, or another op | nothing | `{"error":"bad request"}` / `{"error":"unknown request"}` |

Split on the **first** `:` only; the JSON contains more.

Split the work into sub-microflows as you like; Dormie uses these four:

- **Forward a note** (used by Submit and Mine): POST the note's `Payload` to
  `IdeUrl + '/api/inapp/feedback'`, `Content-Type: application/json`, timeout 20 s.
  - The call fails: keep the note `unsent`, store the error message (first 500 characters) in
    `Error`, commit, log a warning, answer `{"queued":true}`. **Do not roll back**: the note must
    survive.
  - The answer has no `"id":"`: store the answer in `Error`, return it.
  - Otherwise take the id between `"id":"` and the next `"`, set `FlagId`, `Status = sent`,
    clear `Error` and `Payload`, commit, return the answer.
- **Submit** `<json>`: refuse anything not starting with `{` (`{"error":"bad feedback"}`).
  Create a `FeedbackNote` for the current user with `Status = unsent`, `CreatedAt = now` and
  `Payload` = the JSON **with the user's name inserted as its first member**:
  `'{"user":"' + name + '",' + json-without-its-first-character`. Strip the name to
  `[A-Za-z0-9@._ +-]` first, so it cannot break the JSON. Commit, then forward it.
- **Mine**: retrieve the current user's notes, newest first, at most 50. Forward every one still
  `unsent`. Count those still unsent; collect the `FlagId`s of the rest, comma-separated. No ids:
  answer `{"unsent":<n>,"flags":[]}`. Otherwise GET
  `IdeUrl + '/api/inapp/feedback/status?ids=' + urlEncode(ids)` (timeout 20 s) and answer
  `{"unsent":<n>,"flags":<what the IDE returned>}`; on failure log and answer the error form above.
- **Reply** `<flagId>:<json>`: the flag id is up to the first `:`. Retrieve the current user's
  note with that `FlagId`; none: `{"error":"That feedback is not yours."}`. Otherwise POST the
  JSON to `IdeUrl + '/api/inapp/feedback/' + flagId + '/reply'` (timeout 20 s) and return the
  answer; on failure log and answer `{"error":"The IDE on the Mac did not answer."}`.

### 3. The client side

- JavaScript action **`JS_Feedback_Wait`**: web platform, **no parameters, returns String**.
  Its body is `feedback/JS_Feedback_Wait.js`, verbatim.
- JavaScript action **`JS_Feedback_Result`**: web platform, one String parameter **named
  `Result`** (the body reads it as `result`), returns Boolean. Its body is
  `feedback/JS_Feedback_Result.js`, verbatim.
- Declaring an action in the model writes (on save) its skeleton,
  `javascriptsource/devfeedback/actions/<Name>.js`. Put the body file's contents between its
  `// BEGIN USER CODE` and `// END USER CODE` lines, replacing what is there; leave the rest of the
  skeleton alone. Model tools only write the declaration, so this is a file edit of its own.
- Nanoflow **`NF_Feedback_Run`**, no parameters: call `JS_Feedback_Wait`; if the answer is empty,
  end; otherwise call `ACT_Feedback_Handle` with it, then call `JS_Feedback_Result` with that
  microflow's answer. Grant it to `DevFeedback.User`.
- Snippet **`SNIP_FeedbackHook`**: renders nothing visible. Give it one **Events** widget
  (from the Events marketplace module, or the platform's built-in equivalent) with *on component
  load* → `NF_Feedback_Run`, a delay of 300 ms, **repeat on**, every 2000 ms. This loop is what
  keeps the overlay alive; `JS_Feedback_Wait` waits up to 8 s per turn, so a slow loop just idles.
- Copy `feedback/html2canvas.min.js` to the app's **`theme/web/js/html2canvas.min.js`**. The
  overlay loads it from `js/html2canvas.min.js` only when a form opens; without it the note is
  sent without a screenshot.

### 4. Where the button goes

The ⚑ must be on **every page testers see**, so the hook snippet goes in **each layout those
pages use**, not on pages. Find the layouts by asking which layouts the app's pages are built on.

- An Atlas layout has an empty slot for exactly this: a snippet call to
  `Atlas_Core.FeedbackWidget`. Point that snippet call at `DevFeedback.SNIP_FeedbackHook`.
- A layout without that slot: add a snippet call to `SNIP_FeedbackHook` anywhere in it, outside
  any conditionally visible container (at the top of the main content is fine; it takes no room).
- If the pages use a layout from **Atlas_Core itself** (a Marketplace module; a blank app's pages
  use `Atlas_Core.Atlas_TopBar`), editing it works but is lost when Atlas is updated, and model
  tools refuse it unless told to write to an imported module. Tell the user, and offer either that
  (re-run this skill after an Atlas update) or a copy of the layout in the app's own module that
  the pages switch to. Point all three Atlas layouts that have the slot (`Atlas_Default`,
  `Atlas_TopBar`, `Atlas_SideBar`), not only the one the home page uses.
- A popup layout needs nothing: the ⚑ belongs to the browser tab, and stays up while a popup is
  open.

### 5. Who, and when it is on

- Add `DevFeedback.User` to **every user role testers sign in with**. Ask the user which; suggest
  all roles except anonymous/guest. Check project security allows it (in production security the
  module role needs its access rules, which section 1 gives it).
- Set `IdeUrl` to **`http://127.0.0.1:4317`** for **local runs only**: in the local run
  configuration, or however the project overrides a constant for a local run. Leave the default
  empty, so a deployed app has the button off without anyone remembering to turn it off. If the
  IDE runs on another port, use that one.
- Run `mendix-web-ide-flags feedback-token` in the project (`node <ide>/bin/mendix-web-ide-flags.mjs
  feedback-token`): it makes the project's feedback token and prints it. Set **`IdeToken`** to it
  the same way as `IdeUrl`, for local runs only; never as the constant's default, which is
  committed. Without this step anything that can reach the IDE can leave feedback.
- The web IDE must run with `--app-url` pointing at the app (and `--lan` if testers use phones),
  and the app server must be able to reach the IDE on loopback. See the `web-ide` skill.

### 6. Demo users, for the IDE's photos

When a flag comes in, the IDE photographs that screen in a real browser (before), and again once
the fix is committed (after). It signs in as one of the **model's demo users**: the tester if they
are one, else the first non-admin. If project security has no demo users enabled, the flags still
arrive, with no photos; say so, and offer to enable demo users for the roles testers use. Photos
also need Playwright installed where the IDE runs. A blank app's template already has demo users
(`demo_administrator`, `demo_user`): reuse them rather than adding one with the same name.

## Check it works

Do all of these, and say what each showed:

1. The model checks clean and builds (the project's own check, then a build).
2. Run the app locally with the IDE running. Signed in as a tester: the ⚑ is there on two
   different pages. Signed out, or with `IdeUrl` empty: it is not.
3. Send a note on a widget. It appears as a flag in the IDE (`docs/flags/F-*.json`), anchored to
   that widget's page or snippet, with `context.user` = the tester. "My feedback" lists it as
   Waiting.
   The flag has the tester's screenshot (`.web-ide/pictures/<id>.jpg`, the widget boxed in red)
   and, with demo users on, a *before* picture (`<id>.before.jpg`) within a few seconds.
   With `IdeToken` emptied, sending a note fails: the IDE answers 403.
4. Stop the IDE, send another: the toast says it was saved; restart the IDE, open "My
   feedback": it is sent now.
5. Ask a question on a flag (`mendix-web-ide-flags ask <id> "…"`): "My feedback" shows it with an
   answer box; the answer lands on the flag's thread and the flag is open again.

Then tell the user what they got, where the button is, which roles have it, and that it is off
wherever `IdeUrl` is empty.

## Remove it (`/add-feedback remove`)

Point each layout's snippet call back at `Atlas_Core.FeedbackWidget` (or delete the one you
added), remove `DevFeedback.User` from the user roles, delete the `DevFeedback` module and
`theme/web/js/html2canvas.min.js`, and remove the constant overrides from the run configuration.
Deleting the module drops the `FeedbackNote` table and its rows: say so before doing it.

## The IDE's side

`/api/inapp/feedback`, `/feedback/status` and `/feedback/<id>/reply` are documented in the
plugin's README under *In-app feedback API*. They are the contract this module is built against.
