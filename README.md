# Redline

Mark up any web page, copy a punch list, paste it into Claude.

Rebuilds the part of Claude Design you actually miss when you're reviewing a
page in your own browser: click an element, pin a note to it, queue up a batch,
send them all at once. Works on live sites and on `file://` HTML sitting on your
desktop.

---

## Install it (4 clicks, one time)

1. Open **`edge://extensions`**
2. Turn on **Developer mode** (bottom-left toggle)
3. Click **Load unpacked** → pick the folder containing this README
4. On the Redline card that appears, turn on **Allow access to file URLs**

> **Step 4 is the one that matters.** Without it Redline works on `https://` sites
> but silently does nothing on your local `.html` files — which is most of what
> you review. If Redline ever "doesn't open," check this toggle first.

Pin it to the toolbar (puzzle-piece icon → pin) so it's one click away.

**Just want to try it without installing?** Double-click
**`Launch Edge with Redline.bat`**. It opens a separate Edge window with Redline
already loaded and your normal Edge untouched. Drag any HTML file into it.

---

## Using it

Click the toolbar button to arm Redline on the current page. Click it again to
hide it, again to bring it back. Your marks are still there either way.

Pick a mode, mark the page, then **Copy** and paste into Claude.

| Mode | What it does |
|---|---|
| **📌 Pin** | Click any element, type what's wrong. The everyday one. |
| **✏️ Draw** | Scribble over an area. The note attaches to whatever you crossed — good for "this whole block is off" when you don't want to pick one element. |
| **✍️ Text** | Click text and edit it in place. Records the exact before → after. Use it instead of describing a copy change. |
| **🎛️ Tune** | Click an element, get sliders for size, spacing, colour, radius. Drag them and the page updates live. Records the exact values you landed on. |

**Esc** exits any mode. **Esc** also cancels an open note or discards tune changes.

Each mark gets a checkbox. Tick the ones you want, leave the rest — the Copy
button only takes what's ticked, same as "Select for Send to Claude."

Marks **survive page reloads**, saved per URL. You'll reload constantly while
Claude is making fixes; the list stays.

### On phone-sized viewports

When you're in DevTools device emulation, the panel would cover the bottom third
of the page — so arming a mode **automatically drops it to a small pill** in the
corner. Tap the pill any time to see the list. Turn the mode off and the panel
comes back. You can also drag the panel by its header.

---

## What Claude actually receives

The value isn't the note, it's what gets captured with it. Every mark carries a
CSS selector that's been **verified to match exactly one element on the page**,
so there's no guessing about which thing you meant:

````markdown
# Redline — landing.html

`file:///D:/sites/landing.html`
Reviewed at **440 × 956** · 3 items

Review notes taken in the browser on the file above. Each item points at one
element by a CSS selector verified to match exactly one node on the page, so
there is no ambiguity about which element is meant. Please apply these changes
to that file.

- **PIN** — a note about that element.
- **TEXT** — copy was edited directly. Apply the exact new wording.
- **TUNE** — values were dialled in live in the browser. Apply them exactly as
  given; they are measured, not estimates.

---

### 1 · PIN
**headline is clipping, two lines cut off**

- `h1.hero-title` — "Your headline goes here"
- selector: `section.hero > div > h1.hero-title`
- box: 396 × 129 font: Fraunces 44px/43.12px colour: rgb(18, 22, 27)
- in: `section#top`

### 2 · TUNE

- `h1.hero-title` — "Your headline goes here"
- selector: `section.hero > div > h1.hero-title`
- font-size: `44px` → **`26px`**
- in: `section#top`

### 3 · TEXT

- `a.cta-secondary` — "Text photo"
- selector: `.cta-bar > a:nth-of-type(2)`
- text: "Text photo" → **"Text a photo"**
- in: `section#top`
````

The header is there so a **cold** session understands the paste. Redline needs
no integration with Claude and no knowledge of it on Claude's side — the
markdown is the entire interface.

Tune mode is the sharp one: it turns *"make it smaller"* into
*`font-size: 44px → 26px`*. No round trip guessing what "smaller" meant.

---

## How it's built

Four files, no dependencies, no build step, nothing running in the background.

| File | Role |
|---|---|
| `manifest.json` | MV3. Permissions: `activeTab`, `scripting`, `storage`, plus host access so injection works reliably. |
| `background.js` | 10 lines. Injects `redline.js` when you click the toolbar button. That's all it does. |
| `redline.js` | Everything: picker, fingerprinting, the four modes, panel, markdown export. |
| `Launch Edge with Redline.bat` | Optional zero-install launcher. |

There is **no `content_scripts` block** — nothing is injected into any page until
you click the button, and it's gone again on reload. No daemon, no local server,
no always-on listener.

The whole UI lives in a **shadow root**, so the host page's CSS can't reach it
and Redline's styles can't leak onto the page you're reviewing. That matters on
heavily-styled pages.

### Notes for later

- **The escape hatch.** If the Copy button ever fails, `__REDLINE__.md()` returns
  the markdown. But content scripts run in an isolated world, so the DevTools
  console won't see it until you switch the console's context dropdown (top-left
  of the Console tab) from `top` to **Redline**.
- **Clicks are resolved via `composedPath()`, not screen coordinates.** Early on
  this used `elementFromPoint`, which broke on any click without coordinates —
  keyboard activation and synthetic clicks both report 0,0 and got misread as
  clicks on the page's top-left corner.
- **Deliberately left out:** screenshot crops of pinned elements, and export to
  a file. Clipboard covers the actual workflow; a local file write would need
  folder-permission plumbing for little gain.

---

## Tests

```bash
npm install
npm test
```

Two Playwright suites, both driving **real Edge** against `tests/fixture.html` —
a self-contained page shaped to stress the selector generator (a unique `#id`
anchor, repeated siblings that force `:nth-of-type()`, and semantic ancestors).

- **`npm run test:injection`** — mounts `redline.js` and drives all four modes
  through the actual UI: real clicks on real elements, real slider drags. Checks
  that every generated selector resolves to exactly one node, that Tune applies
  live and records true before/after values, and that the markdown comes out
  right. *(43 assertions)*
- **`npm run test:extension`** — loads the unpacked extension for real,
  exercising `background.js`, `chrome.storage` persistence across a page reload,
  and toggle-don't-duplicate. Opens a visible window; extensions don't load
  headless. *(13 assertions)*

56 assertions, all passing as of 2026-08-16. `REDLINE_SHOW_MD=1` on the
injection suite prints the generated punch list.

Three of the bugs listed in `HANDOFF.md` were found by these suites, not by
reading the code — including one where clicks were resolved by screen
coordinates, so keyboard activation was misread as a click on the page's
top-left corner.

---

## Licence

MIT. Not affiliated with Anthropic; "Claude Design" is referenced only to
describe the workflow this reproduces.
