# Redline — handoff

_Last updated: 2026-08-16_

## What was built and why

Isaac was reviewing the tim-sharp site directions (`live-wire.html` et al) in Edge
DevTools device emulation at 440px and wanted Claude Design's annotate workflow —
click an element, pin a comment, batch them, send to Claude — but in his own
browser, on any page, not tied to one project.

Redline is a Manifest V3 Edge/Chrome extension that does exactly that. It is a
**general-purpose tool**, explicitly not a tim-sharp asset: it works on local
`file://` HTML, live client sites, anything.

The design bet: the comment text is the cheap half. The valuable half is what
gets captured *with* it — a verified-unique CSS selector, the element's text,
box, and computed type styles, plus the viewport it was measured at. That's what
lets Claude go straight to the right line instead of guessing what "make this
smaller" referred to.

## Current state

**Works — verified in real Edge, 52 assertions passing:**

- All four modes: Pin (note on element), Draw (scribble → note attached to
  elements underneath), Text (edit copy in place, records before → after),
  Tune (live sliders for size/spacing/colour, records exact from → to values).
- Selector generation. Climbs from the element preferring `#id`, then
  `tag.class`, falling back to `:nth-of-type()`, re-querying at each step and
  stopping at the shortest path that matches exactly one node. Verified against
  a 295-element real page.
- Batch selection via checkboxes, markdown export to clipboard (with an
  `execCommand` fallback).
- Persistence across page reloads via `chrome.storage.local`, keyed per URL.
- Toolbar click toggles show/hide rather than mounting a second copy.
- Auto-collapse to a pill at viewport < 700px so the panel doesn't block the
  page in device emulation.

**Not done / known gaps:**

- **Not installed in Isaac's real Edge yet.** That needs 4 GUI clicks in
  `edge://extensions` that can't be automated — see README. The
  `Launch Edge with Redline.bat` launcher works today as a no-install
  alternative and was proven by the test harness.
- **Test suites are not checked in.** They live in the session scratchpad at
  `…\scratchpad\test-redline.js` and `test-extension.js`. Worth moving into
  `tests/` if this gets iterated on. They hardcode a Playwright path out of the
  npx cache (`_npx/9833c18b2d85bc59`) — brittle; a real devDependency would be
  better.
- **No icon.** Uses the default puzzle-piece. Cosmetic.
- Chrome/Firefox untested. Chrome should be identical (same MV3); Firefox would
  need a manifest tweak.

**Broken:** nothing known.

## Decisions made

| Decision | Why | Rejected |
|---|---|---|
| Browser extension | Isaac explicitly wanted it available everywhere, not per-project. Persistent toolbar button, no editing HTML files. | Bookmarklet / console paste — has to be re-armed on every reload. Kept as a possibility since `redline.js` is self-contained and would still work pasted into a console. |
| Clipboard handoff | Zero infrastructure, works on `file://` today. | Writing `FEEDBACK.md` via File System Access API — needs folder-permission plumbing and `file://` support is shaky. Local server — violates the no-daemons rule (7.2 GB RAM machine). |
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

## Next steps

1. **Install it** — 4 clicks per README, and don't miss "Allow access to file URLs."
2. Use it on the tim-sharp pages; that was the trigger. See whether the punch
   list format is actually what's wanted when it reaches Claude.
3. If it earns its keep: move the tests into `tests/`, add a real
   `package.json` with Playwright as a devDependency, and add an icon.
