/*
 * Redline — mark up any page, copy a punch list for Claude.
 *
 * Four modes, mirroring what Claude Design gives you on its canvas:
 *   Pin   click an element, attach a note
 *   Draw  scribble over the page, note attaches to whatever you crossed
 *   Text  edit an element's text in place, records before -> after
 *   Tune  sliders for size/spacing/colour, live preview, records exact values
 *
 * Everything lives in a shadow root so the host page's CSS can't reach it and
 * ours can't leak out. Pins persist per-URL across reloads.
 */

(() => {
  "use strict";

  // Second click of the toolbar button = show/hide, not a second instance.
  if (window.__REDLINE__) {
    window.__REDLINE__.toggle();
    return;
  }

  // ---------------------------------------------------------------- constants

  const MAX_TEXT = 90; // how much of an element's text we keep in a fingerprint
  const STORE_KEY = "redline:" + location.href.split("#")[0];

  const STYLE_PROPS = [
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "letter-spacing",
    "color",
    "background-color",
    "display",
    "padding",
    "margin",
    "border-radius",
    "text-align",
  ];

  // Tune-mode controls. `unit: null` means the value is already a raw string
  // (a colour, a unitless line-height) and shouldn't get "px" appended.
  const TUNERS = [
    { prop: "font-size", label: "Font size", min: 8, max: 96, step: 1, unit: "px" },
    { prop: "line-height", label: "Line height", min: 0.8, max: 2.4, step: 0.05, unit: "" },
    { prop: "letter-spacing", label: "Letter spacing", min: -3, max: 12, step: 0.1, unit: "px" },
    { prop: "padding", label: "Padding", min: 0, max: 96, step: 1, unit: "px" },
    { prop: "margin-top", label: "Margin top", min: -40, max: 120, step: 1, unit: "px" },
    { prop: "margin-bottom", label: "Margin bottom", min: -40, max: 120, step: 1, unit: "px" },
    { prop: "border-radius", label: "Corner radius", min: 0, max: 64, step: 1, unit: "px" },
    { prop: "opacity", label: "Opacity", min: 0, max: 1, step: 0.05, unit: "" },
    { prop: "color", label: "Text colour", type: "color", unit: null },
    { prop: "background-color", label: "Background", type: "color", unit: null },
  ];

  // -------------------------------------------------------------------- state

  const state = {
    mode: "off", // off | pin | draw | text | tune
    pins: [],
    nextId: 1,
    collapsed: false,
    hidden: false,
    hovered: null,
    editingEl: null, // element currently contentEditable (text mode)
    editingBefore: "",
    tuning: null, // { el, target, before: {}, after: {} }
    stroke: null, // in-progress draw stroke
  };

  // ----------------------------------------------------------------- utilities

  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));

  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

  const trunc = (s, n = MAX_TEXT) =>
    s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;

  /** Class list minus our own bookkeeping classes, capped so selectors stay readable. */
  function usefulClasses(el) {
    return Array.from(el.classList)
      .filter((c) => c && !c.startsWith("redline-") && !/^(ng|css)-[a-z0-9]{5,}$/i.test(c))
      .slice(0, 3);
  }

  /**
   * Build a CSS selector that resolves to exactly this element.
   *
   * Walks up the tree preferring #id, then tag.class, falling back to
   * :nth-of-type(). After each step it re-queries the document and stops the
   * moment the path is unambiguous — so we get the shortest selector that
   * actually works rather than a full brittle path from <html>.
   */
  function cssPath(el) {
    if (!(el instanceof Element)) return "";

    // A unique id short-circuits everything.
    if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
      return "#" + CSS.escape(el.id);
    }

    const parts = [];
    let node = el;

    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const tag = node.tagName.toLowerCase();
      let part = tag;

      if (node.id && document.querySelectorAll("#" + CSS.escape(node.id)).length === 1) {
        parts.unshift("#" + CSS.escape(node.id));
        break; // anchored — nothing above this matters
      }

      const classes = usefulClasses(node);
      if (classes.length) part += "." + classes.map((c) => CSS.escape(c)).join(".");

      // Disambiguate against siblings that match the same tag.class.
      const parent = node.parentElement;
      if (parent) {
        const twins = Array.from(parent.children).filter((sib) => {
          if (sib.tagName !== node.tagName) return false;
          if (!classes.length) return true;
          return classes.every((c) => sib.classList.contains(c));
        });
        if (twins.length > 1) {
          part += ":nth-of-type(" + (Array.from(parent.children)
            .filter((s) => s.tagName === node.tagName)
            .indexOf(node) + 1) + ")";
        }
      }

      parts.unshift(part);

      // Shortest path that's already unique wins.
      const candidate = parts.join(" > ");
      try {
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      } catch (_) {
        /* malformed selector — keep climbing */
      }

      node = node.parentElement;
    }

    return parts.join(" > ");
  }

  /** Nearest meaningful ancestor, so a note carries a sense of where it lives. */
  function contextOf(el) {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const semantic = /^(section|header|footer|nav|main|article|aside|form|dialog)$/i
        .test(node.tagName);
      if (node.id || semantic) {
        const cls = usefulClasses(node);
        return (
          node.tagName.toLowerCase() +
          (node.id ? "#" + node.id : cls.length ? "." + cls.join(".") : "")
        );
      }
      node = node.parentElement;
    }
    return "body";
  }

  /** Everything Claude needs to find this element in the source and fix it. */
  function fingerprint(el) {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const styles = {};
    for (const p of STYLE_PROPS) styles[p] = cs.getPropertyValue(p).trim();

    return {
      selector: cssPath(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      classes: usefulClasses(el),
      text: trunc(clean(el.textContent)),
      box: {
        w: Math.round(rect.width),
        h: Math.round(rect.height),
        x: Math.round(rect.left + scrollX),
        y: Math.round(rect.top + scrollY),
      },
      styles,
      context: contextOf(el),
    };
  }

  /** Short human label for an element, used all over the panel. */
  function labelOf(t) {
    return (
      t.tag +
      (t.id ? "#" + t.id : "") +
      (t.classes && t.classes.length ? "." + t.classes.join(".") : "")
    );
  }

  const inUI = (el) => el === host || host.contains(el) || (el && el.closest && el.closest("#redline-host"));

  // ------------------------------------------------------------------ storage

  const hasStorage = typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;

  function save() {
    if (!hasStorage) return;
    try {
      chrome.storage.local.set({
        [STORE_KEY]: { pins: state.pins, nextId: state.nextId },
      });
    } catch (_) {}
  }

  function load(done) {
    if (!hasStorage) return done();
    try {
      chrome.storage.local.get(STORE_KEY, (res) => {
        const saved = res && res[STORE_KEY];
        if (saved && Array.isArray(saved.pins)) {
          state.pins = saved.pins;
          state.nextId = saved.nextId || saved.pins.length + 1;
        }
        done();
      });
    } catch (_) {
      done();
    }
  }

  // ----------------------------------------------------------------- shadow UI

  const host = document.createElement("div");
  host.id = "redline-host";
  // pointer-events:none by default so elementFromPoint sees through to the page.
  // Individual UI pieces opt back in.
  host.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  (document.body || document.documentElement).appendChild(host);

  const root = host.attachShadow({ mode: "open" });

  root.innerHTML = `
<style>
  :host, * { box-sizing: border-box; }
  .rl {
    --bg: #16181d;
    --bg2: #1e2128;
    --line: #2e323c;
    --fg: #e8eaed;
    --dim: #9aa0aa;
    --accent: #ff5c3d;
    --accent2: #4da3ff;
    font: 13px/1.45 ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
    color: var(--fg);
    -webkit-font-smoothing: antialiased;
  }

  /* ---- hover highlight ---- */
  .hl {
    position: fixed; pointer-events: none; display: none;
    border: 2px solid var(--accent);
    background: rgba(255,92,61,.10);
    border-radius: 2px;
    transition: all .04s linear;
  }
  .hl-tip {
    position: fixed; pointer-events: none; display: none;
    background: var(--accent); color: #fff;
    font: 600 11px/1 ui-monospace, "Cascadia Code", Menlo, monospace;
    padding: 4px 7px; border-radius: 3px; white-space: nowrap;
    max-width: 80vw; overflow: hidden; text-overflow: ellipsis;
  }

  /* ---- draw canvas ---- */
  canvas.ink {
    position: fixed; inset: 0; width: 100%; height: 100%;
    pointer-events: none; display: none;
  }
  canvas.ink.live { pointer-events: auto; cursor: crosshair; }

  /* ---- numbered badges on pinned elements ---- */
  .badge {
    position: fixed; pointer-events: none;
    min-width: 20px; height: 20px; padding: 0 5px;
    display: flex; align-items: center; justify-content: center;
    background: var(--accent); color: #fff;
    font: 700 11px/1 ui-sans-serif, system-ui, sans-serif;
    border-radius: 10px; box-shadow: 0 1px 6px rgba(0,0,0,.5);
    border: 1.5px solid rgba(255,255,255,.85);
  }
  .badge.orphan { background: #6b7280; }

  /* ---- panel ---- */
  .panel {
    position: fixed; right: 12px; bottom: 12px; pointer-events: auto;
    width: min(346px, calc(100vw - 24px));
    max-height: min(70vh, 640px);
    display: flex; flex-direction: column;
    background: var(--bg); border: 1px solid var(--line);
    border-radius: 10px; box-shadow: 0 10px 40px rgba(0,0,0,.55);
    overflow: hidden;
  }
  .panel.hidden { display: none; }

  .head {
    display: flex; align-items: center; gap: 8px;
    padding: 8px 10px; background: var(--bg2);
    border-bottom: 1px solid var(--line); cursor: grab;
  }
  .head.drag { cursor: grabbing; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: none; }
  .title { font-weight: 700; letter-spacing: .04em; font-size: 12px; text-transform: uppercase; }
  .count { color: var(--dim); font-size: 11px; margin-left: auto; }
  .x {
    border: 0; background: transparent; color: var(--dim);
    font-size: 16px; line-height: 1; cursor: pointer; padding: 2px 4px;
  }
  .x:hover { color: var(--fg); }

  /* ---- mode bar ---- */
  .modes { display: flex; gap: 4px; padding: 8px 10px; border-bottom: 1px solid var(--line); }
  .mode {
    flex: 1; padding: 7px 4px; border: 1px solid var(--line); border-radius: 6px;
    background: transparent; color: var(--dim); cursor: pointer;
    font: 600 11px/1 ui-sans-serif, system-ui, sans-serif; text-align: center;
  }
  .mode:hover { color: var(--fg); border-color: #414652; }
  .mode.on { background: var(--accent); border-color: var(--accent); color: #fff; }
  .mode .g { display: block; font-size: 14px; margin-bottom: 3px; }

  .hint {
    padding: 6px 10px; font-size: 11px; color: var(--dim);
    background: rgba(77,163,255,.07); border-bottom: 1px solid var(--line);
  }
  .hint b { color: var(--accent2); font-weight: 600; }

  /* ---- pin list ---- */
  .list { overflow-y: auto; flex: 1; min-height: 0; }
  .empty { padding: 22px 14px; text-align: center; color: var(--dim); font-size: 12px; }

  .item { display: flex; gap: 8px; padding: 9px 10px; border-bottom: 1px solid var(--line); }
  .item:hover { background: rgba(255,255,255,.03); }
  .item input[type=checkbox] { margin-top: 2px; accent-color: var(--accent); flex: none; }
  .body { flex: 1; min-width: 0; }
  .row1 { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
  .num { font: 700 11px/1 monospace; color: var(--accent); }
  .kind {
    font: 700 9px/1 ui-sans-serif, system-ui, sans-serif; text-transform: uppercase;
    letter-spacing: .06em; padding: 3px 5px; border-radius: 3px;
    background: var(--bg2); color: var(--dim); border: 1px solid var(--line);
  }
  .note { font-size: 12px; word-break: break-word; }
  .note.none { color: var(--dim); font-style: italic; }
  .meta {
    font: 10px/1.4 ui-monospace, "Cascadia Code", Menlo, monospace;
    color: var(--dim); word-break: break-all; margin-top: 3px;
  }
  .delta { color: var(--accent2); }
  .acts { display: flex; gap: 4px; flex: none; }
  .acts button {
    border: 0; background: transparent; color: var(--dim);
    cursor: pointer; font-size: 12px; padding: 2px 3px; border-radius: 3px;
  }
  .acts button:hover { color: var(--fg); background: rgba(255,255,255,.07); }

  /* ---- footer ---- */
  .foot { display: flex; gap: 6px; padding: 9px 10px; border-top: 1px solid var(--line); background: var(--bg2); }
  .btn {
    flex: 1; padding: 9px; border-radius: 6px; border: 1px solid var(--line);
    background: transparent; color: var(--fg); cursor: pointer;
    font: 600 12px/1 ui-sans-serif, system-ui, sans-serif;
  }
  .btn:hover { border-color: #4d5361; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; flex: 2; }
  .btn.primary:hover { filter: brightness(1.1); }
  .btn:disabled { opacity: .4; cursor: not-allowed; }

  /* ---- collapsed pill ---- */
  .pill {
    position: fixed; right: 12px; bottom: 12px; pointer-events: auto;
    display: none; align-items: center; gap: 6px;
    padding: 9px 13px; border-radius: 20px; cursor: pointer;
    background: var(--accent); color: #fff; border: 0;
    font: 700 12px/1 ui-sans-serif, system-ui, sans-serif;
    box-shadow: 0 4px 18px rgba(0,0,0,.5);
  }
  .pill.show { display: flex; }

  /* ---- note composer + tune sheet ---- */
  .sheet {
    position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
    width: min(400px, calc(100vw - 24px)); pointer-events: auto; display: none;
    background: var(--bg); border: 1px solid var(--accent); border-radius: 10px;
    box-shadow: 0 12px 44px rgba(0,0,0,.6); overflow: hidden;
  }
  .sheet.show { display: block; }
  .sheet-head {
    padding: 8px 11px; background: var(--bg2); border-bottom: 1px solid var(--line);
    font: 600 11px/1.4 ui-monospace, Menlo, monospace; color: var(--accent2);
    word-break: break-all;
  }
  .sheet-body { padding: 10px 11px; max-height: 46vh; overflow-y: auto; }
  textarea {
    width: 100%; min-height: 62px; resize: vertical; padding: 8px;
    background: var(--bg2); border: 1px solid var(--line); border-radius: 6px;
    color: var(--fg); font: 13px/1.45 inherit;
  }
  textarea:focus { outline: none; border-color: var(--accent); }

  .tuner { margin-bottom: 9px; }
  .tuner label {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 11px; color: var(--dim); margin-bottom: 3px;
  }
  .tuner .val { font: 600 11px/1 monospace; color: var(--fg); }
  .tuner .val.changed { color: var(--accent); }
  .tuner input[type=range] { width: 100%; accent-color: var(--accent); }
  .tuner input[type=color] {
    width: 100%; height: 26px; padding: 0; border: 1px solid var(--line);
    border-radius: 4px; background: var(--bg2); cursor: pointer;
  }
</style>

<div class="rl">
  <div class="hl"></div>
  <div class="hl-tip"></div>
  <canvas class="ink"></canvas>
  <div class="badges"></div>

  <button class="pill">&#128204; <span class="pill-n">0</span></button>

  <div class="panel">
    <div class="head">
      <span class="dot"></span>
      <span class="title">Redline</span>
      <span class="count"></span>
      <button class="x mini" title="Collapse">&#8211;</button>
      <button class="x close" title="Close Redline">&times;</button>
    </div>

    <div class="modes">
      <button class="mode" data-mode="pin"><span class="g">&#128204;</span>Pin</button>
      <button class="mode" data-mode="draw"><span class="g">&#9998;</span>Draw</button>
      <button class="mode" data-mode="text"><span class="g">&#9997;</span>Text</button>
      <button class="mode" data-mode="tune"><span class="g">&#127900;</span>Tune</button>
    </div>

    <div class="hint"></div>
    <div class="list"></div>

    <div class="foot">
      <button class="btn primary copy">Copy</button>
      <button class="btn clear">Clear</button>
    </div>
  </div>

  <div class="sheet">
    <div class="sheet-head"></div>
    <div class="sheet-body"></div>
    <div class="foot">
      <button class="btn primary ok">Add</button>
      <button class="btn cancel">Cancel</button>
    </div>
  </div>
</div>`;

  const $ = (sel) => root.querySelector(sel);
  const hl = $(".hl");
  const tip = $(".hl-tip");
  const canvas = $("canvas.ink");
  const ctx = canvas.getContext("2d");
  const badges = $(".badges");
  const panel = $(".panel");
  const pill = $(".pill");
  const list = $(".list");
  const hint = $(".hint");
  const sheet = $(".sheet");
  const sheetHead = $(".sheet-head");
  const sheetBody = $(".sheet-body");

  const HINTS = {
    off: "Pick a mode above to start marking up.",
    pin: "Click any element to pin a note. <b>Esc</b> to stop.",
    draw: "Drag to scribble over the page. Release to add a note. <b>Esc</b> to stop.",
    text: "Click text to edit it in place. <b>Enter</b> saves, <b>Esc</b> cancels.",
    tune: "Click an element to open sliders. Changes preview live. <b>Esc</b> to stop.",
  };

  // ------------------------------------------------------------------ render

  function render() {
    const n = state.pins.length;
    const sel = state.pins.filter((p) => p.selected).length;

    $(".count").textContent = n ? sel + " of " + n : "";
    $(".pill-n").textContent = n;
    hint.innerHTML = HINTS[state.mode];

    root.querySelectorAll(".mode").forEach((b) =>
      b.classList.toggle("on", b.dataset.mode === state.mode)
    );

    const copyBtn = $(".copy");
    copyBtn.disabled = sel === 0;
    copyBtn.textContent = sel ? "Copy " + sel + " item" + (sel === 1 ? "" : "s") : "Copy";

    if (!n) {
      list.innerHTML =
        '<div class="empty">No marks yet.<br>Pick a mode and click the page.</div>';
    } else {
      list.innerHTML = state.pins
        .map((p, i) => {
          let meta = "";
          if (p.kind === "tune" && p.tweaks) {
            meta = p.tweaks
              .map(
                (t) =>
                  esc(t.prop) +
                  ': <span class="delta">' +
                  esc(t.from) + " → " + esc(t.to) +
                  "</span>"
              )
              .join("<br>");
          } else if (p.kind === "text" && p.edit) {
            meta =
              '"' + esc(trunc(p.edit.before, 40)) +
              '" <span class="delta">→</span> "' +
              esc(trunc(p.edit.after, 40)) + '"';
          } else if (p.kind === "draw") {
            meta = esc(p.targets.map(labelOf).join(", "));
          } else {
            meta = esc(p.target.selector);
          }

          const label =
            p.kind === "draw"
              ? p.targets.length + " element" + (p.targets.length === 1 ? "" : "s")
              : labelOf(p.target);

          return (
            '<div class="item" data-i="' + i + '">' +
            '<input type="checkbox" data-i="' + i + '"' + (p.selected ? " checked" : "") + ">" +
            '<div class="body">' +
            '<div class="row1">' +
            '<span class="num">' + p.id + "</span>" +
            '<span class="kind">' + p.kind + "</span>" +
            '<span class="meta" style="margin:0">' + esc(label) + "</span>" +
            "</div>" +
            '<div class="note' + (p.note ? "" : " none") + '">' +
            esc(p.note || "(no note)") + "</div>" +
            '<div class="meta">' + meta + "</div>" +
            "</div>" +
            '<div class="acts">' +
            '<button data-act="edit" data-i="' + i + '" title="Edit note">&#9998;</button>' +
            '<button data-act="del" data-i="' + i + '" title="Delete">&#128465;</button>' +
            "</div></div>"
          );
        })
        .join("");
    }

    drawBadges();
  }

  /** Reposition the numbered badges over their elements. */
  function drawBadges() {
    badges.innerHTML = state.pins
      .map((p) => {
        const sel = p.kind === "draw" ? p.targets[0] && p.targets[0].selector : p.target.selector;
        let el = null;
        try {
          el = sel && document.querySelector(sel);
        } catch (_) {}
        if (!el) {
          return '<div class="badge orphan" style="display:none">' + p.id + "</div>";
        }
        const r = el.getBoundingClientRect();
        // Skip badges scrolled out of view.
        if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
          return '<div class="badge" style="display:none">' + p.id + "</div>";
        }
        const x = Math.max(2, Math.min(innerWidth - 26, r.left - 8));
        const y = Math.max(2, Math.min(innerHeight - 26, r.top - 8));
        return (
          '<div class="badge" style="left:' + x + "px;top:" + y + 'px">' + p.id + "</div>"
        );
      })
      .join("");
  }

  // ------------------------------------------------------- highlight tracking

  function showHighlight(el) {
    const r = el.getBoundingClientRect();
    hl.style.display = "block";
    hl.style.left = r.left + "px";
    hl.style.top = r.top + "px";
    hl.style.width = r.width + "px";
    hl.style.height = r.height + "px";

    tip.style.display = "block";
    tip.textContent =
      labelOf({ tag: el.tagName.toLowerCase(), id: el.id, classes: usefulClasses(el) }) +
      "  " + Math.round(r.width) + "×" + Math.round(r.height);
    const above = r.top > 24;
    tip.style.left = Math.max(4, Math.min(innerWidth - 200, r.left)) + "px";
    tip.style.top = (above ? r.top - 22 : r.bottom + 4) + "px";
  }

  function hideHighlight() {
    hl.style.display = "none";
    tip.style.display = "none";
    state.hovered = null;
  }

  /**
   * Resolve the page element an event actually landed on.
   *
   * Uses composedPath() rather than elementFromPoint because coordinates lie:
   * a keyboard-activated button and any synthetic .click() both report
   * clientX/clientY of 0, which would otherwise be read as a click on
   * whatever sits in the page's top-left corner. Returns null for events that
   * belong to Redline's own UI.
   */
  function eventTarget(e) {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    if (path.includes(host)) return null; // our own chrome — not the page

    const el =
      path[0] instanceof Element
        ? path[0]
        : document.elementFromPoint(e.clientX, e.clientY);

    if (!el || inUI(el) || el === document.body || el === document.documentElement) {
      return null;
    }
    return el;
  }

  function onMove(e) {
    if (!["pin", "text", "tune"].includes(state.mode)) return;
    const el = eventTarget(e);
    if (!el) {
      hideHighlight();
      return;
    }
    state.hovered = el;
    showHighlight(el);
  }

  function onClick(e) {
    if (state.mode === "off" || state.mode === "draw") return;
    const el = eventTarget(e);
    if (!el) return;

    e.preventDefault();
    e.stopPropagation();

    if (state.mode === "pin") openNote(fingerprint(el));
    else if (state.mode === "text") startTextEdit(el);
    else if (state.mode === "tune") openTune(el);
  }

  // --------------------------------------------------------------- note sheet

  let sheetSubmit = null;

  function openSheet(headHtml, bodyHtml, okLabel, onOk) {
    sheetHead.innerHTML = headHtml;
    sheetBody.innerHTML = bodyHtml;
    $(".ok").textContent = okLabel;
    sheet.classList.add("show");
    pill.style.visibility = "hidden"; // would sit on top of the sheet
    sheetSubmit = onOk;
    const ta = sheetBody.querySelector("textarea");
    if (ta) setTimeout(() => ta.focus(), 30);
  }

  // Only hides the sheet. Clearing state.tuning is the caller's job, because
  // the submit callback still needs to read it.
  function closeSheet() {
    sheet.classList.remove("show");
    pill.style.visibility = "";
    sheetSubmit = null;
  }

  function openNote(target, kind = "pin", extra = {}) {
    openSheet(
      esc(target.selector),
      '<textarea placeholder="What needs to change?"></textarea>',
      "Add",
      () => {
        const note = clean(sheetBody.querySelector("textarea").value);
        addPin(Object.assign({ kind, target, note }, extra));
      }
    );
  }

  function addPin(pin) {
    state.pins.push(
      Object.assign(
        {
          id: state.nextId++,
          selected: true,
          viewport: { w: innerWidth, h: innerHeight },
          url: location.href,
        },
        pin
      )
    );
    save();
    render();
  }

  // ---------------------------------------------------------------- text mode

  function startTextEdit(el) {
    // Only leaf-ish nodes — editing a whole <section> is never what you meant.
    if (el.children.length > 3) {
      flash("Pick a smaller element — that one has " + el.children.length + " children.");
      return;
    }
    setMode("off", true); // suspend picking while the caret is live
    state.editingEl = el;
    state.editingBefore = clean(el.textContent);
    state.editingTarget = fingerprint(el);

    el.setAttribute("contenteditable", "true");
    el.focus();

    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    el.addEventListener("keydown", textKey, true);
    el.addEventListener("blur", finishTextEdit, { once: true });
    hint.innerHTML = "Editing text. <b>Enter</b> saves, <b>Esc</b> cancels.";
  }

  function textKey(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      state.editingEl.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      state.editingEl.textContent = state.editingBefore;
      state.editingEl.blur();
    }
    e.stopPropagation();
  }

  function finishTextEdit() {
    const el = state.editingEl;
    if (!el) return;
    el.removeEventListener("keydown", textKey, true);
    el.removeAttribute("contenteditable");

    const after = clean(el.textContent);
    const before = state.editingBefore;
    state.editingEl = null;

    if (after !== before) {
      addPin({
        kind: "text",
        target: state.editingTarget,
        note: "",
        edit: { before, after },
      });
    }
    setMode("text", true);
  }

  // ---------------------------------------------------------------- tune mode

  function openTune(el) {
    const target = fingerprint(el);
    const cs = getComputedStyle(el);
    const before = {};

    const rows = TUNERS.map((t) => {
      const raw = cs.getPropertyValue(t.prop).trim();
      before[t.prop] = raw;

      if (t.type === "color") {
        return (
          '<div class="tuner"><label>' + t.label +
          '<span class="val" data-v="' + t.prop + '">' + esc(raw) + "</span></label>" +
          '<input type="color" data-p="' + t.prop + '" value="' + rgbToHex(raw) + '"></div>'
        );
      }

      let num = parseFloat(raw) || 0;
      // Computed line-height comes back in px ("37.4px"). The slider works in
      // ratios, so convert against the element's own font-size or the handle
      // pins to max the moment you open it.
      if (t.prop === "line-height") {
        const fs = parseFloat(cs.fontSize) || 16;
        num = /px$/.test(raw) ? +(parseFloat(raw) / fs).toFixed(2) : parseFloat(raw) || 1.4;
      }

      return (
        '<div class="tuner"><label>' + t.label +
        '<span class="val" data-v="' + t.prop + '">' + esc(raw || "—") + "</span></label>" +
        '<input type="range" data-p="' + t.prop + '" min="' + t.min + '" max="' + t.max +
        '" step="' + t.step + '" value="' + num + '"></div>'
      );
    }).join("");

    state.tuning = { el, target, before, after: {} };

    openSheet(esc(target.selector), rows, "Save changes", () => {
      const tweaks = Object.keys(state.tuning.after).map((prop) => ({
        prop,
        from: state.tuning.before[prop],
        to: state.tuning.after[prop],
      }));
      if (!tweaks.length) {
        flash("Nothing changed.");
        return;
      }
      addPin({ kind: "tune", target, note: "", tweaks });
    });
  }

  function rgbToHex(rgb) {
    const m = String(rgb).match(/\d+/g);
    if (!m || m.length < 3) return "#000000";
    return (
      "#" +
      m.slice(0, 3).map((v) => Number(v).toString(16).padStart(2, "0")).join("")
    );
  }

  sheetBody.addEventListener("input", (e) => {
    const input = e.target;
    const prop = input.dataset && input.dataset.p;
    if (!prop || !state.tuning) return;

    const spec = TUNERS.find((t) => t.prop === prop);
    const value = spec.type === "color" ? input.value : input.value + (spec.unit || "");

    state.tuning.el.style.setProperty(prop, value);
    state.tuning.after[prop] = value;

    const badge = sheetBody.querySelector('[data-v="' + prop + '"]');
    if (badge) {
      badge.textContent = value;
      badge.classList.add("changed");
    }
  });

  // ---------------------------------------------------------------- draw mode

  function sizeCanvas() {
    const dpr = devicePixelRatio || 1;
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "#ff5c3d";
  }

  function drawStart(e) {
    state.stroke = [{ x: e.clientX, y: e.clientY }];
    ctx.beginPath();
    ctx.moveTo(e.clientX, e.clientY);
  }

  function drawMove(e) {
    if (!state.stroke) return;
    state.stroke.push({ x: e.clientX, y: e.clientY });
    ctx.lineTo(e.clientX, e.clientY);
    ctx.stroke();
  }

  function drawEnd() {
    if (!state.stroke || state.stroke.length < 2) {
      state.stroke = null;
      return;
    }
    const points = state.stroke;
    state.stroke = null;

    // Which elements did the stroke cross? Sample along it with the canvas
    // temporarily transparent to hit-testing.
    canvas.style.pointerEvents = "none";
    const counts = new Map();
    const step = Math.max(1, Math.floor(points.length / 40));
    for (let i = 0; i < points.length; i += step) {
      const el = document.elementFromPoint(points[i].x, points[i].y);
      if (!el || inUI(el) || el === document.body || el === document.documentElement) continue;
      counts.set(el, (counts.get(el) || 0) + 1);
    }
    canvas.style.pointerEvents = "auto";

    const targets = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([el]) => fingerprint(el));

    if (!targets.length) {
      clearInk();
      flash("That stroke didn't land on anything.");
      return;
    }

    openSheet(
      "marked over " + targets.length + " element" + (targets.length === 1 ? "" : "s"),
      '<textarea placeholder="What&#39;s wrong with this area?"></textarea>',
      "Add",
      () => {
        const note = clean(sheetBody.querySelector("textarea").value);
        addPin({ kind: "draw", target: targets[0], targets, note });
        clearInk();
      }
    );
  }

  function clearInk() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
  }

  // ------------------------------------------------------------------- output

  function toMarkdown(pins) {
    const out = [];
    const page = location.href.split("/").pop() || location.href;

    out.push("# Redline — " + page);
    out.push("");
    out.push(
      "`" + location.href + "`  \nReviewed at **" + innerWidth + " × " +
      innerHeight + "** · " + pins.length + " item" +
      (pins.length === 1 ? "" : "s")
    );
    out.push("");

    // A cold Claude in a fresh session has never heard of this tool, so the
    // paste has to explain itself. Only legend the kinds actually present.
    const kinds = new Set(pins.map((p) => p.kind));
    const legend = {
      pin: "**PIN** — a note about that element.",
      draw: "**DRAW** — an area was circled; the note covers every element listed under it.",
      text: "**TEXT** — copy was edited directly. Apply the exact new wording.",
      tune: "**TUNE** — values were dialled in live in the browser. Apply them exactly as given; they are measured, not estimates.",
    };

    out.push(
      "Review notes taken in the browser on the file above. Each item points at " +
      "one element by a CSS selector verified to match exactly one node on the " +
      "page, so there is no ambiguity about which element is meant. Please apply " +
      "these changes to that file."
    );
    out.push("");
    ["pin", "draw", "text", "tune"].forEach((k) => {
      if (kinds.has(k)) out.push("- " + legend[k]);
    });
    out.push("");
    out.push("---");
    out.push("");

    pins.forEach((p, i) => {
      const t = p.target;
      out.push("### " + (i + 1) + " · " + p.kind.toUpperCase());

      if (p.note) out.push("**" + p.note + "**");

      if (p.kind === "draw") {
        out.push("");
        out.push("Marked over:");
        p.targets.forEach((tt) => {
          out.push(
            "- `" + labelOf(tt) + "`" +
            (tt.text ? ' — "' + tt.text + '"' : "") +
            "  \n  selector: `" + tt.selector + "`"
          );
        });
      } else {
        out.push("");
        out.push(
          "- `" + labelOf(t) + "`" + (t.text ? ' — "' + t.text + '"' : "")
        );
        out.push("- selector: `" + t.selector + "`");

        if (p.kind === "text") {
          out.push('- text: "' + p.edit.before + '" → **"' + p.edit.after + '"**');
        }

        if (p.kind === "tune") {
          p.tweaks.forEach((tw) => {
            out.push("- " + tw.prop + ": `" + tw.from + "` → **`" + tw.to + "`**");
          });
        }

        if (p.kind === "pin") {
          out.push(
            "- box: " + t.box.w + " × " + t.box.h +
            " font: " + (t.styles["font-family"] || "").split(",")[0].replace(/"/g, "") +
            " " + t.styles["font-size"] + "/" + t.styles["line-height"] +
            " colour: " + t.styles.color
          );
        }

        out.push("- in: `" + t.context + "`");
      }
      out.push("");
    });

    return out.join("\n");
  }

  async function copyOut() {
    const chosen = state.pins.filter((p) => p.selected);
    if (!chosen.length) return;
    const md = toMarkdown(chosen);

    try {
      await navigator.clipboard.writeText(md);
      flash("Copied " + chosen.length + " item" + (chosen.length === 1 ? "" : "s") + " — paste into Claude.");
    } catch (_) {
      // Clipboard API blocked (rare on file://) — fall back to execCommand.
      const ta = document.createElement("textarea");
      ta.value = md;
      ta.style.cssText = "position:fixed;top:-9999px;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      flash(ok ? "Copied — paste into Claude." : "Copy failed — see console.");
      if (!ok) console.log(md);
    }
  }

  let flashTimer = null;
  function flash(msg) {
    hint.innerHTML = "<b>" + esc(msg) + "</b>";
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (hint.innerHTML = HINTS[state.mode]), 2600);
  }

  // -------------------------------------------------------------------- modes

  function setMode(mode, quiet) {
    state.mode = state.mode === mode && !quiet ? "off" : mode;

    const drawing = state.mode === "draw";
    canvas.style.display = drawing ? "block" : "none";
    canvas.classList.toggle("live", drawing);
    if (drawing) sizeCanvas();
    else clearInk();

    if (state.mode === "off") hideHighlight();

    // On phone-width viewports (device emulation) the panel covers a big share
    // of the page, and you can't click what you can't reach. Drop to the pill
    // while a mode is armed, come back when you're done.
    if (innerWidth < 700) {
      const shouldCollapse = state.mode !== "off";
      if (state.collapsed !== shouldCollapse) toggleCollapse();
    }

    render();
  }

  // ------------------------------------------------------------------- events

  root.addEventListener("click", (e) => {
    const el = e.target;

    if (el.closest(".mode")) return setMode(el.closest(".mode").dataset.mode);
    if (el.closest(".copy")) return copyOut();
    if (el.closest(".pill")) return toggleCollapse();
    if (el.closest(".mini")) return toggleCollapse();
    if (el.closest(".close")) return destroy();
    if (el.closest(".ok")) {
      const fn = sheetSubmit;
      closeSheet();
      if (fn) fn(); // reads state.tuning — must run before we clear it
      state.tuning = null;
      return;
    }
    if (el.closest(".cancel")) {
      revertTune();
      closeSheet();
      state.tuning = null;
      clearInk();
      return;
    }
    if (el.closest(".clear")) {
      if (state.pins.length && confirm("Delete all " + state.pins.length + " marks on this page?")) {
        state.pins = [];
        state.nextId = 1;
        save();
        render();
      }
      return;
    }

    const act = el.dataset && el.dataset.act;
    if (act) {
      const i = +el.dataset.i;
      if (act === "del") {
        state.pins.splice(i, 1);
        save();
        render();
      } else if (act === "edit") {
        const p = state.pins[i];
        const next = prompt("Note for #" + p.id + ":", p.note || "");
        if (next !== null) {
          p.note = clean(next);
          save();
          render();
        }
      }
    }
  });

  root.addEventListener("change", (e) => {
    if (e.target.type === "checkbox") {
      state.pins[+e.target.dataset.i].selected = e.target.checked;
      save();
      render();
    }
  });

  function revertTune() {
    if (!state.tuning) return;
    for (const prop of Object.keys(state.tuning.after)) {
      state.tuning.el.style.removeProperty(prop);
    }
  }

  // Page-level listeners, capture phase so the host page can't swallow them.
  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);

  canvas.addEventListener("pointerdown", (e) => {
    if (state.mode !== "draw") return;
    canvas.setPointerCapture(e.pointerId);
    drawStart(e);
  });
  canvas.addEventListener("pointermove", drawMove);
  canvas.addEventListener("pointerup", drawEnd);

  const onKey = (e) => {
    if (e.key !== "Escape") return;
    if (sheet.classList.contains("show")) {
      revertTune();
      closeSheet();
      state.tuning = null;
      clearInk();
    } else if (state.mode !== "off") {
      setMode("off", true);
    }
  };
  document.addEventListener("keydown", onKey, true);

  let raf = null;
  const reflow = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = null;
      drawBadges();
      if (state.mode === "draw") sizeCanvas();
      if (state.hovered && state.hovered.isConnected) showHighlight(state.hovered);
    });
  };
  addEventListener("scroll", reflow, true);
  addEventListener("resize", reflow);

  // Drag the panel by its header.
  (() => {
    const head = $(".head");
    let dx = 0, dy = 0, dragging = false;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".x")) return;
      dragging = true;
      head.classList.add("drag");
      head.setPointerCapture(e.pointerId);
      const r = panel.getBoundingClientRect();
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
    });
    head.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const r = panel.getBoundingClientRect();
      panel.style.left = Math.max(0, Math.min(innerWidth - r.width, e.clientX - dx)) + "px";
      panel.style.top = Math.max(0, Math.min(innerHeight - 40, e.clientY - dy)) + "px";
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    });
    head.addEventListener("pointerup", () => {
      dragging = false;
      head.classList.remove("drag");
    });
  })();

  function toggleCollapse() {
    state.collapsed = !state.collapsed;
    panel.classList.toggle("hidden", state.collapsed);
    pill.classList.toggle("show", state.collapsed);
  }

  function destroy() {
    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    removeEventListener("scroll", reflow, true);
    removeEventListener("resize", reflow);
    host.remove();
    delete window.__REDLINE__;
  }

  window.__REDLINE__ = {
    toggle() {
      state.hidden = !state.hidden;
      host.style.display = state.hidden ? "none" : "";
      if (state.hidden) setMode("off", true);
    },
    destroy,
    state,
    /** Escape hatch: if the Copy button ever fails, run __REDLINE__.md() in the console. */
    md: () => toMarkdown(state.pins.filter((p) => p.selected)),
  };

  // --------------------------------------------------------------------- boot

  sizeCanvas();
  load(() => {
    render();
    flash("Redline ready — " + state.pins.length + " saved mark" + (state.pins.length === 1 ? "" : "s"));
  });
})();
