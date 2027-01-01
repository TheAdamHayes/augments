/** Two ways of asking someone to choose: a full-screen set of cards, and clicking places on the map. */
import { pinWindow, escapeHTML as esc, boldMarkdown } from "./core.js";
import { centerOf, docOf, measure } from "./triggers.js";

let queue = Promise.resolve();
/** Show a choice over everything else. One at a time; resolves to the chosen ids, or null if cancelled. */
export function chooser(spec) {
  const next = queue.then(() => show(spec));
  queue = next.catch(() => null);
  return next;
}

/**
 * options: [{ id, label, img, icon, hint, disabled, pill, text }]. One click chooses when max is 1 and there's
 * no confirm button. With no options it's a yes/no question. cancel: null hides the Cancel button.
 * live: called with a function that redraws the cards, for choices other people can take meanwhile.
 */
function show({ kicker = "", title = "", sub = "", note = "", img = "", options = [], min = 1, max = 1, confirm = null, cancel = "Cancel", picked = [], wide = false, live = null }) {
  return new Promise(resolve => {
    const chosen = new Set(picked);
    const el = document.createElement("div");
    el.className = `aug-fab-overlay${wide ? " wide" : ""}`;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", title);
    el.innerHTML = `<div class="aug-fab-backdrop"></div><div class="aug-fab-stage">
      <header>${img ? `<img src="${esc(img)}" alt="">` : ""}<div><span class="aug-fab-kicker">${esc(kicker)}</span><h2>${esc(title)}</h2></div></header>
      <div class="aug-fab-scroll">${sub ? `<p class="aug-fab-sub">${boldMarkdown(sub)}</p>` : ""}<div class="aug-fab-options"></div></div>
      <footer>${note ? `<p>${esc(note)}</p>` : ""}<span>
        ${cancel ? `<button type="button" data-no>${esc(cancel)}</button>` : ""}
        ${confirm ? `<button type="button" data-yes>${esc(confirm)}</button>` : ""}</span></footer></div>`;
    const box = el.querySelector(".aug-fab-options"), yes = el.querySelector("[data-yes]");
    const multi = !!confirm && options.length > 0;
    let list = options, undo = null, done = false;
    const sync = () => {
      for (const b of box.children) { const on = chosen.has(b.dataset.id); b.classList.toggle("picked", on); if (multi) b.setAttribute("aria-pressed", String(on)); }
      if (yes) yes.disabled = multi && chosen.size < min;
    };
    const draw = () => {
      box.innerHTML = list.map(o => `<button type="button" class="aug-fab-option" data-id="${esc(o.id)}" ${o.disabled ? "disabled" : ""}>
        ${o.img ? `<img src="${esc(o.img)}" alt="">` : o.icon ? `<i class="fas ${o.icon}" inert></i>` : ""}
        <span><strong>${esc(o.label)}${o.pill ? ` <em class="aug-fab-pill">${esc(o.pill)}</em>` : ""}</strong>${o.text ? `<span class="aug-fab-text">${boldMarkdown(o.text)}</span>` : ""}${o.hint ? `<small>${esc(o.hint)}</small>` : ""}</span></button>`).join("");
      for (const b of box.children) b.addEventListener("click", () => {
        const id = b.dataset.id;
        if (!multi) return finish([id]);
        if (chosen.has(id)) chosen.delete(id);
        else { if (max === 1) chosen.clear(); if (chosen.size < max) chosen.add(id); }
        sync();
      });
      sync();
    };
    const finish = value => {
      if (done) return;
      done = true;
      undo?.();
      document.removeEventListener("keydown", onKey, true);
      el.classList.remove("open");
      setTimeout(() => { el.remove(); resolve(value); }, 160);
    };
    const onKey = event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (cancel) finish(null); }
      // Keep Tab inside the choice.
      if (event.key === "Tab") {
        const f = [...el.querySelectorAll("button:not([disabled])")];
        if (!f.length) return;
        const i = f.indexOf(document.activeElement);
        event.preventDefault();
        f[(i + (event.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    };
    draw();
    undo = live?.(fresh => { list = fresh; draw(); }, finish) ?? null;
    yes?.addEventListener("click", () => finish([...chosen]));
    el.querySelector("[data-no]")?.addEventListener("click", () => finish(null));
    document.addEventListener("keydown", onKey, true);
    document.body.append(el);
    pinWindow(el, el.querySelector(".aug-fab-stage"));
    requestAnimationFrame(() => el.classList.add("open"));
    (yes && !yes.disabled ? yes : el.querySelector(".aug-fab-option:not([disabled])") ?? el.querySelector("button"))?.focus({ preventScroll: true });
  });
}

/* -------------------------------------------- */
/*  Places on the map                           */
/* -------------------------------------------- */

const canvasEl = () => canvas?.app?.canvas ?? canvas?.app?.view ?? document.querySelector("#board");

/**
 * Click places on the map. Resolves to top-left points [{ x, y }], or null if cancelled.
 *  token: who it's measured from. range: feet. count: how many. feet: side of each square, or
 *  footprint: a token whose size is used. open: the space must be free. walls: not through walls.
 *  sight: must be in view. overlap: false stops placed squares overlapping.
 */
export function pickOnMap({ token, range = null, count = 1, feet = null, footprint = null, open = false, walls = false, sight = false, overlap = true, label = "" }) {
  const me = docOf(token), scene = me?.parent, view = canvasEl();
  if (!scene || scene !== canvas?.scene || !view) {
    ui.notifications.warn(`Open the scene with ${me?.name ?? "your token"} on it first.`);
    return Promise.resolve(null);
  }
  const size = scene.grid.size, dist = scene.grid.distance || 5;
  const w = (feet ? feet / dist : footprint.width) * size, h = (feet ? feet / dist : footprint.height) * size;
  const from = centerOf(me);

  const snap = p => {
    const raw = { x: p.x - w / 2, y: p.y - h / 2 };
    if (canvas.grid.isGridless) return raw;
    try { if (canvas.grid.getSnappedPoint) return canvas.grid.getSnappedPoint(raw, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX }); } catch (e) { /* round below */ }
    return { x: Math.round(raw.x / size) * size, y: Math.round(raw.y / size) * size };
  };
  const placed = [];
  /** Why a spot can't be used, or "". */
  const wrong = s => {
    const c = { x: s.x + w / 2, y: s.y + h / 2 };
    const away = measure(from, c, scene.grid) - (feet ? feet / 2 : 0);
    if (range && away > range + 0.1) return `Too far (${Math.round(away)} of ${range} feet)`;
    if (!overlap && placed.some(q => Math.abs(q.x - s.x) < w - 1 && Math.abs(q.y - s.y) < h - 1)) return "Overlaps another one";
    if (open && [...scene.tokens].some(t => t.id !== me.id && !t.hidden && (t.elevation ?? 0) === (me.elevation ?? 0) && t.x < s.x + w - 1 && t.x + t.width * size > s.x + 1 && t.y < s.y + h - 1 && t.y + t.height * size > s.y + 1)) return "That space is taken";
    if (walls) { try { if (CONFIG.Canvas.polygonBackends.move.testCollision(from, c, { type: "move", mode: "any" })) return "A wall is in the way"; } catch (e) { /* no walls to test */ } }
    if (sight) { try { if (canvas.visibility?.tokenVision && !game.user.isGM && !canvas.visibility.testVisibility(c, { tolerance: size / 4 })) return "You can't see that space"; } catch (e) { /* can't test */ } }
    return "";
  };

  return new Promise(resolve => {
    const bar = document.createElement("div");
    bar.className = "aug-fab-mapbar";
    bar.innerHTML = `<i class="fas fa-location-crosshairs" inert></i><span><strong>${esc(label)}</strong><small aria-live="polite"></small></span>
      ${count > 1 ? '<button type="button" data-yes disabled>Done</button>' : ""}<button type="button" data-no>Cancel</button>`;
    document.body.append(bar);
    const msg = bar.querySelector("small"), yes = bar.querySelector("[data-yes]");
    let g = null, hover = null;
    try { g = new PIXI.Graphics(); g.eventMode = "none"; canvas.interface.addChild(g); } catch (e) { g = null; }
    const paint = () => {
      if (count > 1) { yes.disabled = !placed.length; yes.textContent = placed.length ? `Done (${placed.length})` : "Done"; }
      if (!g || g.destroyed) return;
      g.clear();
      const rect = (s, color, alpha) => { g.lineStyle(3, color, 0.95); g.beginFill(color, alpha); g.drawRect(s.x, s.y, w, h); g.endFill(); };
      if (range) { g.lineStyle(2, 0xe07bff, 0.5); g.drawCircle(from.x, from.y, (range / dist) * size); }
      for (const s of placed) rect(s, 0xe07bff, 0.35);
      if (hover) rect(hover, hover.bad ? 0xff5a5a : 0x9dffb0, 0.2);
    };
    const pointOf = ev => canvas.canvasCoordinatesFromClient?.({ x: ev.clientX, y: ev.clientY }) ?? canvas.mousePosition;
    const onMove = ev => {
      if (ev.target !== view) { if (hover) { hover = null; paint(); } return; }
      const s = snap(pointOf(ev));
      hover = { ...s, bad: wrong(s) };
      msg.textContent = hover.bad || (count > 1 ? `${placed.length} of ${count} placed. Click one again to take it back.` : "");
      paint();
    };
    const onDown = ev => {
      if (ev.target !== view || ev.button !== 0) return; // right-drag still pans the map
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const p = pointOf(ev);
      const again = placed.findIndex(s => p.x >= s.x && p.x < s.x + w && p.y >= s.y && p.y < s.y + h);
      if (count > 1 && again >= 0) { placed.splice(again, 1); return paint(); }
      const s = snap(p), bad = wrong(s);
      if (bad) { msg.textContent = bad; return ui.notifications.warn(bad); }
      if (placed.length >= count) return void (msg.textContent = `All ${count} are placed.`);
      placed.push({ x: Math.round(s.x), y: Math.round(s.y) });
      paint();
      if (count === 1) finish(placed);
    };
    const swallow = ev => { if (ev.target === view && ev.button === 0) { ev.preventDefault(); ev.stopImmediatePropagation(); } };
    const onKey = ev => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); finish(null); }
      if (ev.key === "Enter" && count > 1 && placed.length) { ev.preventDefault(); ev.stopImmediatePropagation(); finish(placed); }
    };
    const gone = Hooks.on("canvasTearDown", () => finish(null));
    const events = [["pointermove", onMove], ["pointerdown", onDown], ["pointerup", swallow], ["click", swallow], ["keydown", onKey]];
    for (const [n, fn] of events) window.addEventListener(n, fn, true);
    let done = false;
    const finish = value => {
      if (done) return;
      done = true;
      for (const [n, fn] of events) window.removeEventListener(n, fn, true);
      Hooks.off("canvasTearDown", gone);
      bar.remove();
      try { g?.destroy(); } catch (e) { /* already gone with the canvas */ }
      resolve(value?.length ? [...value] : null);
    };
    yes?.addEventListener("click", () => finish(placed));
    bar.querySelector("[data-no]").addEventListener("click", () => finish(null));
    paint();
  });
}
