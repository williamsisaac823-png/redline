# Redline — handoff

_Last updated: 2026-08-16_

## What was built and why

Built while reviewing a set of single-file HTML design directions in Edge
DevTools device emulation at 440px. Claude Design gives you exactly the right
workflow for that — click an element, pin a comment, batch them, send to Claude
— but only on its own canvas. This is the same workflow in your own browser, on
any page.

Redline is a Manifest V3 Edge/Chrome extension. It is a **general-purpose tool**,
deliberately not tied to any one project: it works on local `file://` HTML, live
sites, anything you can open.

The design bet: the comment text is the cheap half. The valuable half is what
gets captured *with* it — a verified-unique CSS selector, the element's text,
box, and computed type styles, plus the viewport it was measured at. That's what
lets Claude go straight to the right line instead of guessing what "make this
smaller" referred to.

## Current state

**Works — verified in real Edge, 56 assertions passing (`npm test`):**

- All four modes: Pin (note on element), Draw (scribble → note attached to
  elements underneath), Text (edit copy in place, records before → after),
  Tune (live sliders for size/spacing/colour, records exact from → to values).
- Selector generation. Climbs from the element preferring `#id`, then
  `tag.class`, falling back to `:nth-of-type()`, re-querying at each step and
  stopping at the shortest path that matches exactly one node.
- Batch selection via checkboxes, markdown export to clipboard (with an
  `execCommand` fallback).
- Persistence across page reloads via `chrome.storage.local`, keyed per URL.
- Toolbar click toggles show/hide rather than mounting a second copy.
- Auto-collapse to a pill at viewport < 700px so the panel doesn't block the
  page in device emulation.

**Not done / known gaps:**

- **No icon.** Uses the default puzzle-piece. Cosmetic.
- Chrome/Firefox untested. Chrome should be identical (same MV3); Firefox would
  need a manifest tweak.
- The extension suite needs a headed browser, so it can't run in CI as-is.

**Broken:** nothing known.

## Decisions made

| Decision | Why | Rejected |
|---|---|---|
| Browser extension | Has to be available everywhere, not per-project. Persistent toolbar button, no editing the HTML files under review. | Bookmarklet / console paste — has to be re-armed on every reload. Kept as a possibility since `redline.js` is self-contained and would still work pasted into a console. |
| Clipboard handoff | Zero infrastructure, works on `file://` today. | Writing `FEEDBACK.md` via File System Access API — needs folder-permission plumbing and `file://` support is shaky. A local server — rejected outright: a background daemon is too much to run permanently for this. |
| Text fingerprint, no screenshots | Selector + text + box + computed styles is enough to locate and fix the code, and keeps output pasteable as plain text. | `html2canvas` element crops — extra dependency, images can't ride along in a markdown paste. |
| `host_permissions: ["<all_urls>"]` | `activeTab` alone only grants page access on a genuine toolbar click; injection failed under test without this. Made it deterministic. | activeTab-only — fragile, and the failure mode ("clicked the button, nothing happened") is exactly the kind that wastes an evening. |
| Shadow DOM for all UI | These pages carry heavy custom CSS; two-way style isolation is non-negotiable. | Plain injected DOM. |
| No `content_scripts` block | Nothing runs on any page until the button is clicked. Respects the no-background-processes constraint. | Declarative content script on `<all_urls>` — always-on cost for no benefit. |

## Bugs found and fixed during build

Worth recording, because two of these would have shipped silently:

1. **Coordinate-based hit testing.** Click handling used `elementFromPoint(e.clientX, e.clientY)`. Any click without coordinates — keyboard activation, synthetic clicks — reports 0,0 and got misread as a click on the page's top-left corner. Replaced with `composedPath()`, which also cleanly identifies Redline's own UI.
2. **`closeSheet()` cleared `state.tuning` before the save callback read it**, so Tune mode silently added nothing. Reordered; clearing is now the caller's job.
3. **Line-height slider pinned to max on open.** Computed `line-height` comes back in px (`43.12px`) but the slider works in ratios. Now converts against the element's own font-size.
4. **Panel blocked the lower third of the page at 440px** — surfaced when a test click landed on Redline's own mode bar and was correctly refused. Led to the auto-collapse behaviour.

## Files

| File | What it is |
|---|---|
| `manifest.json` | MV3 manifest. `activeTab`, `scripting`, `storage`, `host_permissions: <all_urls>`. |
| `background.js` | ~10 lines. Injects `redline.js` on toolbar click. Nothing else. |
| `redline.js` | The whole tool — picker, fingerprinting, four modes, panel, markdown export. Self-contained, no dependencies. |
| `Launch Edge with Redline.bat` | Optional launcher: opens Edge with the extension loaded in a throwaway profile. |
| `README.md` | Install steps and usage. |
| `tests/fixture.html` | Self-contained test page, shaped to stress the selector generator. |
| `tests/injection.test.js` | Drives all four modes through the real UI. 43 assertions. |
| `tests/extension.test.js` | Loads the unpacked extension for real. 13 assertions. |
| `package.json` | Playwright as the only devDependency; `npm test` runs both suites. |

## Next steps

1. **Install it** — 4 clicks per README, and don't miss "Allow access to file URLs."
2. Use it on a real review pass and see whether the punch list format holds up
   once it actually reaches Claude.
3. If it earns its keep: add an icon, and try it in Chrome (should be identical).
