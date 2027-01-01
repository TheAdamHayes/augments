import {
  MODULE_ID, RARITIES, canEdit, isLocked, getTotalSlotCount, getSlotLayout, collectAugments,
  getRarity, rarityColor, isSocketGrant, slotCapLabel, removeSocketGrant,
  getEffectText, stripBanner, boldMarkdown, equipAugment, unequipAugment, setLocked, addAugmentFromItem, isAugment,
  equippedBy, isFabled, isCreature, supportsAugments, creatureSockets, setCreatureSockets, MAX_CREATURE_SOCKETS,
  escapeHTML as esc
} from "./core.js";
import { showAugmentMenu } from "./swap.js";
import { getStack, setStackValue } from "./stacks.js";
import { fabledState, canUseSocket, members } from "./fabled.js";
import { bindFabledTab, slotFabled, setTabOpener } from "./fabled-ui.js";

export const TAB_ID = "augments";

/* -------------------------------------------- */
/*  Sheet integration                           */
/* -------------------------------------------- */

export function isAppV2(app) {
  const V2 = foundry.applications?.api?.ApplicationV2;
  return !!V2 && app instanceof V2;
}

export function getRoot(app, html) {
  const el = app.element;
  if (el instanceof HTMLElement) return el;
  if (el?.[0] instanceof HTMLElement) return el[0];
  if (html instanceof HTMLElement) return html;
  return html?.[0] ?? null;
}

function getActiveTab(app, group) {
  if (isAppV2(app)) return app.tabGroups?.[group];
  const tabs = app._tabs ?? [];
  return (tabs.find(t => t.group === group) ?? tabs[0])?.active;
}

function rememberActiveTab(app, group) {
  if (isAppV2(app)) {
    if (app.tabGroups) app.tabGroups[group] = TAB_ID;
  } else {
    const tabs = app._tabs ?? [];
    const t = tabs.find(t => t.group === group) ?? tabs[0];
    if (t) t.active = TAB_ID;
  }
}

function activateTab(app, nav, section, group) {
  for (const el of section.parentElement.querySelectorAll(":scope > .tab[data-tab]")) {
    el.classList.toggle("active", el === section);
  }
  for (const el of nav.querySelectorAll("[data-tab]")) {
    el.classList.toggle("active", el.dataset.tab === TAB_ID);
  }
  rememberActiveTab(app, group);
}

/**
 * Hide augments everywhere on the sheet except the DNA tab. The items still exist (weight, effects,
 * activities all work); they just don't clutter the normal inventory. A CSS class is used rather
 * than removing the rows so dnd5e's own search and filters can't bring them back.
 */
function hideAugmentRows(root, actor) {
  if (!game.settings.get(MODULE_ID, "hideInInventory")) return;
  const touched = new Set();
  for (const row of root.querySelectorAll("[data-item-id]")) {
    if (row.closest(".augments-tab")) continue;
    const item = actor.items.get(row.dataset.itemId);
    const grant = isSocketGrant(item);
    if (!grant && !isAugment(item)) continue;
    // Socketed Features stay visible in the Features tab so their actions are easy to reach.
    if (!grant && item.type === "feat" && equippedBy(item) === actor) continue;
    // A creature's augments the socket system has never touched (given to it by hand before NPCs had
    // sockets) are still switched on, so keep them in its stat block rather than hiding them.
    if (!grant && isCreature(actor)) {
      const F = item.flags?.[MODULE_ID] ?? {};
      if (!("equippedBy" in F) && !Array.isArray(F.stashedActivities)) continue;
    }
    row.classList.add("augments-hidden-row");
    const section = row.closest(".items-section, .inventory-list > section, .item-list");
    if (section) touched.add(section);
  }
  // Hide a category whose only items were augments (e.g. an Equipment list of nothing but trinket augments).
  for (const section of touched) {
    const rows = [...section.querySelectorAll("[data-item-id]")];
    if (rows.length && rows.every(r => r.classList.contains("augments-hidden-row"))) {
      (section.closest(".items-section") ?? section).classList.add("augments-hidden-row");
    }
  }
}

/** Sheets with the Augments tab open. dnd5e forgets unknown tabs when a sheet re-renders. */
const openOnAugments = new WeakSet();

/** Open a character's sheet on its Augments tab. */
setTabOpener(async actor => {
  const app = actor.sheet;
  if (!app) return;
  openOnAugments.add(app);
  if (isAppV2(app)) await app.render({ force: true }); else await app.render(true);
  app.bringToFront?.() ?? app.bringToTop?.();
});

/** Search text and rarity filter per actor, kept across re-renders. */
const filters = new Map();

export function injectAugmentTab(app, html) {
  const actor = app.actor ?? app.document;
  if (!supportsAugments(actor)) return;
  const root = getRoot(app, html);
  if (!root) return;

  hideAugmentRows(root, actor);

  const nav = root.querySelector('nav.tabs[data-group="primary"]') ?? root.querySelector("nav.tabs");
  const anyTab = root.querySelector('.tab[data-group="primary"]') ?? root.querySelector(".tab[data-tab]");
  if (!nav || !anyTab) return;

  root.querySelectorAll(`.tab[data-tab="${TAB_ID}"]`).forEach(el => el.remove());
  nav.querySelectorAll(`[data-tab="${TAB_ID}"]`).forEach(el => el.remove());

  const group = anyTab.dataset.group ?? nav.dataset.group ?? "primary";

  const navItem = document.createElement("a");
  navItem.className = "item control";
  navItem.dataset.tab = TAB_ID;
  navItem.dataset.group = group;
  if (isAppV2(app)) navItem.dataset.action = "tab";
  navItem.dataset.tooltip = "Augments";
  navItem.setAttribute("aria-label", "Augments");
  navItem.innerHTML = '<i class="fas fa-dna" inert></i>';
  nav.append(navItem);

  const section = document.createElement("section");
  section.className = "tab augments-tab";
  section.dataset.tab = TAB_ID;
  section.dataset.group = group;
  section.innerHTML = buildHTML(actor);
  anyTab.parentElement.append(section);

  for (const el of section.querySelectorAll("[data-bg]")) {
    el.style.backgroundImage = `url(${JSON.stringify(el.dataset.bg)})`;
  }

  if (!nav.dataset.augmentsBound) {
    nav.dataset.augmentsBound = "true";
    nav.addEventListener("click", event => {
      const tab = event.target.closest("[data-tab]");
      if (!tab) return;
      if (tab.dataset.tab === TAB_ID) openOnAugments.add(app);
      else openOnAugments.delete(app);
    }, true);
  }

  navItem.addEventListener("click", () => {
    setTimeout(() => {
      const r = getRoot(app);
      const current = r?.querySelector(`.tab[data-tab="${TAB_ID}"]`);
      if (current && !current.classList.contains("active")) {
        activateTab(app, r.querySelector('nav.tabs[data-group="primary"]') ?? r.querySelector("nav.tabs"), current, group);
      }
    }, 0);
  });

  if (openOnAugments.has(app) || getActiveTab(app, group) === TAB_ID) {
    openOnAugments.add(app);
    activateTab(app, nav, section, group);
  }

  activateListeners(section, actor);
  if (isCreature(actor)) renderCreatureList(section, actor);
  else {
    applyFilter(section, actor);
    bindFabledTab(section, actor);
  }
  setupScrolling(section);
}

/**
 * The tab scrolls as a whole, with the lock bar, sockets and search pinned to the top (CSS sticky).
 * Sticky needs the tab itself to be the scrolling box, so fit its height to the space left in the
 * sheet, and tell the list header how tall the pinned block is so it pins just below it.
 */
function setupScrolling(section) {
  const top = section.querySelector(".augments-top");
  const content = section.closest(".window-content") ?? section.parentElement;
  if (!top || !content) return;
  const fit = () => {
    if (!section.isConnected) return observer.disconnect();
    section.style.setProperty("--aug-top-h", `${Math.ceil(top.getBoundingClientRect().height)}px`);
    if (!section.classList.contains("active")) return;
    const room = content.getBoundingClientRect().bottom - section.getBoundingClientRect().top
      - (parseFloat(getComputedStyle(content).paddingBottom) || 0);
    if (room > 200) section.style.maxHeight = `${Math.floor(room)}px`;
  };
  const observer = new ResizeObserver(() => requestAnimationFrame(fit));
  observer.observe(content);
  observer.observe(top);
  // Re-fit when the tab is switched to (it has no size while hidden).
  new MutationObserver((_, mo) => { if (!section.isConnected) return mo.disconnect(); requestAnimationFrame(fit); })
    .observe(section, { attributes: true, attributeFilter: ["class"] });
  requestAnimationFrame(fit);
}

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

function statusBar(actor) {
  // Creatures: the GM sets how many sockets they have, and they never lock.
  if (isCreature(actor)) {
    const n = creatureSockets(actor);
    return {
      cls: "open creature", icon: "fa-dragon",
      text: game.user.isGM ? "Creature augments. Set its sockets, then drag augments onto them." : "This creature's augments.",
      button: game.user.isGM ? `<span class="augments-socket-stepper" role="group" aria-label="Sockets">
          <button type="button" data-augment-action="sockets-down" data-tooltip="One socket fewer" aria-label="One socket fewer" ${n <= 0 ? "disabled" : ""}><i class="fas fa-minus" inert></i></button>
          <input type="number" class="augments-socket-count" min="0" max="${MAX_CREATURE_SOCKETS}" step="1" value="${n}" aria-label="Number of sockets" data-tooltip="Sockets (0–${MAX_CREATURE_SOCKETS})">
          <button type="button" data-augment-action="sockets-up" data-tooltip="One more socket" aria-label="One more socket" ${n >= MAX_CREATURE_SOCKETS ? "disabled" : ""}><i class="fas fa-plus" inert></i></button>
        </span>` : ""
    };
  }
  // The audit's test bench: one button to empty it.
  if (actor.flags?.[MODULE_ID]?.bench) {
    return {
      cls: "open", icon: "fa-flask", text: "Test bench: copies made by the augment audit's Test buttons.",
      button: game.user.isGM ? '<button type="button" data-augment-action="clear-bench"><i class="fas fa-broom"></i> Clear all test augments</button>' : ""
    };
  }
  const requireRest = game.settings.get(MODULE_ID, "requireLongRest");
  if (!requireRest) return { cls: "open", icon: "fa-dna", text: "Augments can be changed at any time.", button: "" };
  if (isLocked(actor)) {
    return {
      cls: "locked", icon: "fa-lock", text: "Augments locked in. You can swap them again after your next long rest.",
      button: game.user.isGM ? '<button type="button" data-augment-action="unlock"><i class="fas fa-lock-open"></i> Unlock</button>' : ""
    };
  }
  return {
    cls: "unlocked", icon: "fa-lock-open", text: "Finished a long rest? Set up your augments, then lock them in.",
    button: actor.isOwner ? '<button type="button" data-augment-action="lock"><i class="fas fa-lock"></i> Lock in augments</button>' : ""
  };
}

function socketsHTML(actor, editable) {
  const layout = getSlotLayout(actor);
  if (!layout.length && isCreature(actor)) {
    return `<div class="augments-empty">${game.user.isGM ? "No augment sockets. Add some with the + button above." : "This creature has no augment sockets."}</div>`;
  }
  if (!layout.length) {
    const first = game.settings.get(MODULE_ID, "firstSlotLevel");
    return `<div class="augments-empty">No augment sockets yet. The first one opens at level ${first}.</div>`;
  }
  return layout.map(slot => {
    const item = slot.item;
    const classes = ["augment-slot", item ? "filled" : "empty", slot.overflow ? "overflow" : "", slot.grant ? "extra" : ""].join(" ");
    const vars = [];
    if (item) vars.push(`--rarity:${rarityColor(item)}`);
    if (slot.maxRarity) vars.push(`--cap:${RARITIES[slot.maxRarity]?.color ?? "#8a93a6"}`);
    const style = vars.length ? ` style="${vars.join(";")}"` : "";
    const label = item ? esc(item.name) : (slot.overflow ? "Over capacity" : "Empty socket");
    const cap = slot.grant ? `<span class="augment-slot-cap" data-tooltip="Extra socket from ${esc(slot.grant.name)}">
        <i class="fas fa-lock" inert></i> ${esc(slotCapLabel(slot))}</span>` : "";
    const remove = slot.grant && game.user.isGM ? `<button type="button" class="augment-slot-remove" data-grant-id="${slot.grant.id}"
        data-tooltip="Remove this extra socket" aria-label="Remove this extra socket"><i class="fas fa-xmark" inert></i></button>` : "";
    const socket = item
      ? `<div class="augment-socket" draggable="${editable}" data-uuid="${esc(item.uuid)}" data-tooltip="${esc(item.name)}${editable ? " (right-click to remove)" : ""}">
           <img src="${esc(item.img)}" alt="${esc(item.name)}">
         </div>`
      : `<div class="augment-socket"><i class="fas fa-plus" inert></i></div>`;
    return `<div class="${classes}" data-slot="${slot.key}"${style}>
        ${item ? `<div class="augment-slot-bg" data-bg="${esc(item.img)}"></div>` : ""}
        ${remove}
        ${socket}
        <div class="augment-slot-label">${label}</div>
        ${cap}
      </div>`;
  }).join("");
}

/** Flavour text: the importer's stored physical description, or an all-italic paragraph in the description. */
function getPhysicalText(item) {
  const stored = item.flags?.[MODULE_ID]?.physical;
  if (stored) return String(stored);
  const div = document.createElement("div");
  div.innerHTML = stripBanner(item.system?.description?.value ?? "");
  const para = [...div.querySelectorAll("p")].find(p => {
    const text = p.textContent.trim();
    const em = p.querySelector("em, i");
    return text && em && em.textContent.trim() === text;
  });
  return para?.textContent.trim() ?? "";
}

/** Uses as pips: filled for remaining, hollow for spent. Large pools fall back to a number. */
function usesHTML(item) {
  const uses = item.system?.uses;
  const max = Number(uses?.max) || 0;
  if (!max) return "";
  const value = Math.max(0, Math.min(max, Number(uses.value ?? max - (Number(uses.spent) || 0))));
  const period = { sr: " per short rest", lr: " per long rest", day: " per day" }[uses.recovery?.[0]?.period] ?? "";
  const label = `${value} of ${max} uses left${period}`;
  if (max > 12) return `<span class="augment-uses-count" data-tooltip="${label}">${value}/${max}</span>`;
  const pips = Array.from({ length: max }, (_, i) => `<span class="augment-pip${i < value ? " full" : ""}"></span>`).join("");
  return `<div class="augment-uses" data-tooltip="${label}" aria-label="${label}">${pips}</div>`;
}

function stackPillHTML(item) {
  const s = getStack(item);
  if (!s) return "";
  return `<div class="augment-stack" data-uuid="${esc(item.uuid)}"
      data-tooltip="${esc(s.name)}: click to add ${s.step ? `${s.step} ${s.unit ?? ""}` : "one"}, right-click to remove ${s.step ? `${s.step} ${s.unit ?? ""}` : "one"}">
      <i class="fas fa-layer-group" inert></i> ${s.value}${s.max ? `/${s.max}` : ""}${s.unit ? ` ${s.unit}` : ""}</div>`;
}

function rowHTML(entry, actor, editable) {
  const { item, holder, equipper } = entry;
  const rarity = getRarity(item);
  const info = RARITIES[rarity];
  const mine = equipper === actor;
  const fabled = isFabled(item);
  const shared = fabled && fabledState()?.uuid === item.uuid;
  const draggable = fabled ? !shared && canUseSocket() && (game.user.isGM || !members().length) : editable && (!equipper || mine);
  const physical = getPhysicalText(item);
  const effect = getEffectText(item);

  // Only socketed augments show who has them; augments just sitting in an inventory show nothing.
  let holderHTML = "";
  if (equipper) {
    const holderState = mine ? "installed" : "equipped";
    const holderText = mine ? (isCreature(actor) ? "Installed" : "Installed in your sockets") : `Equipped by ${equipper.name}`;
    const holderBadge = mine ? '<i class="fas fa-dna" inert></i>' : '<i class="fas fa-lock" inert></i>';
    holderHTML = `<div class="augment-holder ${holderState}" data-tooltip="${esc(holderText)}">
          <div class="augment-holder-token"><img src="${esc(equipper.img)}" alt="">${holderBadge}</div>
          <span class="augment-holder-name">${esc(equipper.name)}</span>
        </div>`;
  }

  const classes = ["augment-row", rarity ? `rarity-${rarity}` : "", equipper ? "equipped" : "", mine ? "mine" : ""].join(" ");
  return `<li class="${classes}" data-uuid="${esc(item.uuid)}" draggable="${draggable}"
        data-name="${esc(item.name.toLowerCase())}" data-rarity="${rarity}" style="--rarity:${rarityColor(item)}">
      <div class="augment-row-icon"><img src="${esc(item.img)}" alt=""></div>
      <div class="augment-row-main">
        <div class="augment-row-title">
          <span class="augment-row-name">${esc(item.name)}</span>
          ${info ? `<span class="augment-rarity-pill">${info.label}</span>` : ""}
          ${shared ? `<span class="augment-here-pill">In the Fabled socket</span>` : ""}
          ${entry.here && !equipper ? `<span class="augment-here-pill" data-tooltip="Carried by ${esc(actor.name)} but not in a socket">Stored here</span>` : ""}
        </div>
        ${physical && physical !== effect ? `<div class="augment-row-physical">${boldMarkdown(physical)}</div>` : ""}
        ${effect ? `<div class="augment-row-effect">${boldMarkdown(effect)}</div>` : ""}
      </div>
      <div class="augment-row-meta">
        ${mine && actor.isOwner && (item.system?.activities?.size ?? 0) > 0
          ? `<button type="button" class="augment-use" data-use="${esc(item.uuid)}" data-tooltip="Use ${esc(item.name)}"><i class="fas fa-dice-d20" inert></i> Use</button>` : ""}
        ${usesHTML(item)}
        ${mine ? stackPillHTML(item) : ""}
        ${holderHTML}
      </div>
    </li>`;
}

/**
 * A creature's browser: every augment in the game (the Items sidebar), plus the ones this creature
 * already carries (installed first, then stored). Rows are drawn a page at a time so a library of
 * hundreds of augments stays quick to search.
 */
const PAGE = 60;
const SOURCES = { all: "All augments", here: "On this creature", world: "Items sidebar" };

function creatureLibrary(actor) {
  const own = actor.items.filter(isAugment).map(item => ({ item, holder: actor, equipper: equippedBy(item), here: true }));
  // The whole library is the GM's: players looking at a creature only see what it carries.
  const world = game.user.isGM ? (game.items?.contents ?? []).filter(i => isAugment(i) && !isFabled(i)).map(item => ({ item, holder: null, equipper: null, here: false })) : [];
  const rank = e => (e.equipper ? 0 : e.here ? 1 : 2);
  return [...own, ...world].sort((a, b) => (rank(a) - rank(b)) || a.item.name.localeCompare(b.item.name));
}

/** Lower-case effect text for searching, kept until the item's description changes. */
const searchText = new WeakMap();
function textOf(item) {
  const key = `${item.system?.description?.value ?? ""}|${item.flags?.[MODULE_ID]?.effect ?? ""}`;
  const hit = searchText.get(item);
  if (hit?.key === key) return hit.text;
  const text = `${getEffectText(item)} ${item.flags?.[MODULE_ID]?.effect ?? ""} ${item.flags?.[MODULE_ID]?.physical ?? ""}`.toLowerCase();
  searchText.set(item, { key, text });
  return text;
}

function creatureMatches(entry, state) {
  if (state.source === "here" && !entry.here) return false;
  if (state.source === "world" && entry.here) return false;
  if (state.rarity && getRarity(entry.item) !== state.rarity) return false;
  if (!state.q) return true;
  const name = entry.item.name.toLowerCase();
  return state.q.split(/\s+/).every(w => name.includes(w) || textOf(entry.item).includes(w));
}

/** List or grid, remembered per browser (this person's choice, on this computer). */
const VIEW_KEY = `${MODULE_ID}.creatureView`;
function browserView() {
  try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid"; } catch (e) { return "grid"; }
}
function setBrowserView(view) {
  try { localStorage.setItem(VIEW_KEY, view); } catch (e) { /* storage unavailable */ }
}
const pageSize = view => (view === "grid" ? 120 : PAGE);

/** One augment as an inventory tile: its icon in a rarity frame. Details show on hover. */
function tileHTML(entry, actor, editable) {
  const { item, equipper } = entry;
  const rarity = getRarity(item);
  const mine = equipper === actor;
  const draggable = editable && (!equipper || mine);
  const state = mine ? "installed" : entry.here ? "stored" : "";
  return `<li class="augment-tile ${rarity ? `rarity-${rarity}` : ""} ${state}" data-uuid="${esc(item.uuid)}" draggable="${draggable}"
      style="--rarity:${rarityColor(item)}" aria-label="${esc(item.name)}" tabindex="0">
      <span class="augment-tile-frame"><img src="${esc(item.img)}" alt="" loading="lazy"></span>
      ${mine ? `<span class="augment-tile-badge" aria-hidden="true"><i class="fas fa-dna" inert></i></span>`
        : entry.here ? `<span class="augment-tile-badge stored" aria-hidden="true"><i class="fas fa-box" inert></i></span>` : ""}
      <span class="augment-tile-name">${esc(item.name)}</span>
    </li>`;
}

/** The hover card for a tile: icon, name, rarity, where it is, uses and the full effect. */
function tileTipHTML(item, actor) {
  const info = RARITIES[getRarity(item)];
  const equipper = equippedBy(item);
  const where = equipper === actor ? "Installed" : item.parent === actor ? "Stored on this creature" : "Items sidebar";
  const physical = getPhysicalText(item);
  const effect = getEffectText(item);
  return `<div class="aug-tip-head">
      <img src="${esc(item.img)}" alt="">
      <div><b>${esc(item.name)}</b>
        <span class="aug-tip-meta">${info ? `<span class="augment-rarity-pill">${info.label}</span>` : ""}<em>${where}</em></span></div>
    </div>
    ${usesHTML(item)}
    ${physical && physical !== effect ? `<p class="aug-tip-physical">${boldMarkdown(physical)}</p>` : ""}
    ${effect ? `<p class="aug-tip-effect">${boldMarkdown(effect)}</p>` : ""}
    <p class="aug-tip-help">${canEdit(actor) ? "Drag onto a socket · click to open · right-click for more" : "Click to open"}</p>`;
}

let tipEl = null, tipTimer = null, tipWatch = false;
function hideTip() {
  clearTimeout(tipTimer);
  tipEl?.remove();
  tipEl = null;
}
/** Close the hover card when the pointer leaves the tiles, the page scrolls or the window loses focus
 *  (also covers a sheet closing or re-rendering under the pointer). */
function watchTip() {
  if (tipWatch) return;
  tipWatch = true;
  document.addEventListener("pointerover", ev => { if (tipEl && !ev.target?.closest?.(".augment-tile")) hideTip(); }, true);
  document.addEventListener("wheel", () => hideTip(), { capture: true, passive: true });
  window.addEventListener("blur", () => hideTip());
}
function showTip(tile, actor) {
  watchTip();
  hideTip();
  tipTimer = setTimeout(async () => {
    if (!tile.isConnected || !tile.matches(":hover, :focus-visible")) return;
    const item = globalThis.fromUuidSync?.(tile.dataset.uuid) ?? await fromUuid(tile.dataset.uuid);
    if (!item || !tile.isConnected) return;
    tipEl = document.createElement("div");
    tipEl.className = "aug-tile-tip";
    tipEl.style.setProperty("--rarity", rarityColor(item));
    tipEl.innerHTML = tileTipHTML(item, actor);
    document.body.append(tipEl);
    // Beside the tile, kept on screen.
    const r = tile.getBoundingClientRect(), t = tipEl.getBoundingClientRect();
    let x = r.right + 10, y = r.top;
    if (x + t.width > window.innerWidth - 8) x = r.left - t.width - 10;
    if (x < 8) x = Math.min(window.innerWidth - t.width - 8, Math.max(8, r.left));
    y = Math.max(8, Math.min(y, window.innerHeight - t.height - 8));
    tipEl.style.left = `${x}px`;
    tipEl.style.top = `${y}px`;
    requestAnimationFrame(() => tipEl?.classList.add("open"));
  }, 250);
}

/** Draw the matching augments (a page at a time) into the creature's browser, as a list or a grid. */
function renderCreatureList(section, actor) {
  const list = section.querySelector(".augments-list");
  if (!list) return;
  hideTip();
  const view = browserView();
  const state = filters.get(actor.uuid) ?? { q: "", rarity: "", source: "all", limit: pageSize(view) };
  const limit = state.limit ?? pageSize(view);
  const editable = canEdit(actor);
  const all = creatureLibrary(actor);
  const hits = all.filter(e => creatureMatches(e, state));
  const shown = hits.slice(0, limit);
  const left = hits.length - shown.length;
  list.classList.toggle("grid", view === "grid");
  section.querySelector(".augments-pool")?.classList.toggle("grid", view === "grid");
  for (const b of section.querySelectorAll("[data-augment-view]")) {
    b.classList.toggle("active", b.dataset.augmentView === view);
    b.setAttribute("aria-pressed", String(b.dataset.augmentView === view));
  }
  list.innerHTML = shown.length
    ? shown.map(e => (view === "grid" ? tileHTML(e, actor, editable) : rowHTML(e, actor, editable))).join("")
      + (left > 0 ? `<li class="augments-more"><button type="button" data-augment-more>
          <i class="fas fa-chevron-down" inert></i> Show ${Math.min(pageSize(view), left)} more (${left} left)</button></li>` : "")
    : `<li class="augments-list-empty">${all.length
      ? "No augments match. Try another name, rarity or source."
      : "No augments in this game yet. Import some from the Items sidebar (Import augments)."}</li>`;
  const counter = section.querySelector(".augments-shown");
  if (counter) counter.textContent = hits.length === all.length ? `(${all.length})` : `(${hits.length} of ${all.length})`;
  bindItems(list, section, actor);
  for (const tile of list.querySelectorAll(".augment-tile[data-uuid]")) {
    tile.addEventListener("mouseenter", () => showTip(tile, actor));
    tile.addEventListener("focus", () => showTip(tile, actor));
    for (const ev of ["mouseleave", "blur", "dragstart", "pointerdown", "contextmenu"]) tile.addEventListener(ev, hideTip);
    tile.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); openAugment(tile.dataset.uuid); }
    });
  }
  list.querySelector("[data-augment-more]")?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    filters.set(actor.uuid, { ...state, limit: limit + pageSize(view) });
    renderCreatureList(section, actor);
  });
}

function buildCreatureHTML(actor) {
  const editable = canEdit(actor);
  const status = statusBar(actor);
  const layout = getSlotLayout(actor);
  const used = layout.filter(s => s.item).length;
  const state = filters.get(actor.uuid) ?? { q: "", rarity: "", source: "all", limit: pageSize(browserView()) };
  const rarityOptions = Object.entries(RARITIES).filter(([key]) => key !== "fabled") // not for monsters
    .map(([key, r]) => `<option value="${key}" ${state.rarity === key ? "selected" : ""}>${r.label}</option>`).join("");
  const sourceOptions = Object.entries(SOURCES)
    .map(([key, label]) => `<option value="${key}" ${(state.source ?? "all") === key ? "selected" : ""}>${label}</option>`).join("");
  return `<div class="augments-container creature">
    <div class="augments-top">
    <div class="augments-status ${status.cls}">
      <i class="fas ${status.icon}" inert></i>
      <span class="augments-status-text">${status.text}</span>
      <span class="augments-status-count">${used} / ${getTotalSlotCount(actor)} sockets</span>
      ${status.button}
    </div>
    <div class="augments-board${layout.length > 6 ? " many" : ""}">${socketsHTML(actor, editable)}</div>
    <div class="augments-toolbar">
      <label class="augments-search">
        <i class="fas fa-search" inert></i>
        <input type="search" placeholder="Search by name or effect" value="${esc(state.q)}" aria-label="Search augments">
      </label>
      <select class="augments-rarity-filter" aria-label="Filter by rarity">
        <option value="">All rarities</option>${rarityOptions}
      </select>
      <select class="augments-source-filter" aria-label="Which augments" ${game.user.isGM ? "" : "hidden"}>${sourceOptions}</select>
      <span class="augments-view-toggle" role="group" aria-label="View">
        <button type="button" data-augment-view="grid" data-tooltip="Grid: icons, hover for details" aria-label="Grid view"><i class="fas fa-grip" inert></i></button>
        <button type="button" data-augment-view="list" data-tooltip="List: names and effects" aria-label="List view"><i class="fas fa-list" inert></i></button>
      </span>
    </div>
    </div>
    <div class="augments-pool">
      <div class="augments-list-header">
        <span>Augment browser <span class="augments-shown"></span>${editable ? `<em class="augments-hint">Drag one onto a socket</em>` : ""}</span>
        <span>Uses</span>
      </div>
      <ol class="augments-list"></ol>
    </div>
  </div>`;
}

function buildHTML(actor) {
  if (isCreature(actor)) return buildCreatureHTML(actor);
  const editable = canEdit(actor);
  const status = statusBar(actor);
  const layout = getSlotLayout(actor);
  const augments = collectAugments(actor);
  const count = getTotalSlotCount(actor);
  const used = layout.filter(s => s.item).length;
  const state = filters.get(actor.uuid) ?? { q: "", rarity: "" };

  const rarityOptions = Object.entries(RARITIES)
    .map(([key, r]) => `<option value="${key}" ${state.rarity === key ? "selected" : ""}>${r.label}</option>`).join("");

  const rows = augments.length
    ? augments.map(e => rowHTML(e, actor, editable)).join("")
    : `<li class="augments-list-empty">No augments in any player's inventory yet. Tick the Augment property on an item, or drag one here.</li>`;

  return `<div class="augments-container">
    <div class="augments-top">
    <div class="augments-status ${status.cls}">
      <i class="fas ${status.icon}" inert></i>
      <span class="augments-status-text">${status.text}</span>
      <span class="augments-status-count">${used} / ${count} sockets</span>
      ${status.button}
    </div>
    <div class="augments-board">${socketsHTML(actor, editable)}<div class="aug-fab-holder" hidden></div></div>
    <div class="augments-toolbar">
      <label class="augments-search">
        <i class="fas fa-search" inert></i>
        <input type="search" placeholder="Search augments" value="${esc(state.q)}" aria-label="Search augments">
      </label>
      <select class="augments-rarity-filter" aria-label="Filter by rarity">
        <option value="">All rarities</option>${rarityOptions}
      </select>
    </div>
    </div>
    <div class="augments-pool">
      <div class="augments-list-header">
        <span>Augments <span class="augments-shown"></span></span>
        <span>Uses</span>
      </div>
      <ol class="augments-list">${rows}</ol>
      <p class="augments-no-match" hidden>No augments match your search.</p>
    </div>
    <div class="aug-fab-panel"></div>
  </div>`;
}

function applyFilter(section, actor) {
  const state = filters.get(actor.uuid) ?? { q: "", rarity: "" };
  const rows = [...section.querySelectorAll(".augment-row")];
  let shown = 0;
  for (const row of rows) {
    const visible = (!state.q || row.dataset.name.includes(state.q)) && (!state.rarity || row.dataset.rarity === state.rarity);
    row.hidden = !visible;
    if (visible) shown++;
  }
  const counter = section.querySelector(".augments-shown");
  if (counter) counter.textContent = rows.length ? (shown === rows.length ? `(${rows.length})` : `(${shown} of ${rows.length})`) : "";
  const noMatch = section.querySelector(".augments-no-match");
  if (noMatch) noMatch.hidden = !(rows.length && shown === 0);
}

/* -------------------------------------------- */
/*  Interaction                                 */
/* -------------------------------------------- */

function readDragData(event) {
  try { return JSON.parse(event.dataTransfer.getData("text/plain")); } catch (e) { return null; }
}

/** Click, use, stack, right-click and drag on augment rows and sockets inside `scope`. */
function bindItems(scope, section, actor) {
  for (const el of scope.querySelectorAll(".augment-row[data-uuid], .augment-tile[data-uuid], .augment-socket[data-uuid]")) {
    el.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openAugment(el.dataset.uuid);
    });
  }

  // Installed augments with abilities: use them straight from the tab.
  for (const btn of scope.querySelectorAll(".augment-use[data-use]")) {
    btn.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      const item = await fromUuid(btn.dataset.use);
      if (!item) return;
      const uses = item.system?.uses;
      const max = Number(uses?.max) || 0;
      const left = max ? Number(uses.value ?? max - (Number(uses.spent) || 0)) : null;
      if (left === 0) {
        btn.classList.remove("denied");
        void btn.offsetWidth;
        btn.classList.add("denied");
        return ui.notifications.warn(`${item.name} has no uses left.`);
      }
      btn.disabled = true;
      try { await item.use(); } catch (err) {
        console.error(`${MODULE_ID} | Couldn't use ${item.name}`, err);
      } finally { if (btn.isConnected) btn.disabled = false; }
    });
  }

  // Stack counters (e.g. Redline): click +1, right-click -1.
  for (const pill of scope.querySelectorAll(".augment-stack[data-uuid]")) {
    const change = async (event, delta) => {
      event.preventDefault();
      event.stopPropagation();
      const item = await fromUuid(pill.dataset.uuid);
      const s = getStack(item);
      if (s) await setStackValue(item, s.value + delta * (Number(s.step) || 1));
    };
    pill.addEventListener("click", event => change(event, 1));
    pill.addEventListener("contextmenu", event => change(event, -1));
  }

  // Right-click a row: Equip (with a swap picker when sockets are full), Use, Remove, View.
  for (const row of scope.querySelectorAll(".augment-row[data-uuid], .augment-tile[data-uuid]")) {
    row.addEventListener("contextmenu", async event => {
      event.preventDefault();
      event.stopPropagation();
      const item = globalThis.fromUuidSync?.(row.dataset.uuid) ?? await fromUuid(row.dataset.uuid);
      if (item) showAugmentMenu(event, actor, item, { openSheet: openAugment });
    });
  }

  for (const el of scope.querySelectorAll('[draggable="true"][data-uuid]')) {
    el.addEventListener("dragstart", event => {
      event.stopPropagation();
      const slot = el.closest(".augment-slot")?.dataset.slot;
      event.dataTransfer.setData("text/plain", JSON.stringify({
        type: "Augment", uuid: el.dataset.uuid, actorUuid: actor.uuid,
        fromSlot: slot ?? null
      }));
      event.dataTransfer.effectAllowed = "move";
      section.classList.add("dragging");
    });
    el.addEventListener("dragend", () => section.classList.remove("dragging"));
  }
}

function activateListeners(section, actor) {
  // Search and filter: handled here so typing never submits or re-renders the sheet.
  const search = section.querySelector(".augments-search input");
  const raritySelect = section.querySelector(".augments-rarity-filter");
  const sourceSelect = section.querySelector(".augments-source-filter");
  if (search && raritySelect && sourceSelect) {
    // A creature's browser: filter the whole library and redraw the first page of matches.
    let timer = null;
    const update = () => {
      filters.set(actor.uuid, { q: search.value.trim().toLowerCase(), rarity: raritySelect.value, source: sourceSelect.value, limit: pageSize(browserView()) });
      renderCreatureList(section, actor);
    };
    for (const btn of section.querySelectorAll("[data-augment-view]")) {
      btn.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        setBrowserView(btn.dataset.augmentView);
        update();
      });
    }
    search.addEventListener("input", event => { event.stopPropagation(); clearTimeout(timer); timer = setTimeout(update, 150); });
    for (const el of [search, raritySelect, sourceSelect]) el.addEventListener("change", event => { event.stopPropagation(); update(); });
    search.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
  } else if (search && raritySelect) {
    const updateFilter = () => {
      filters.set(actor.uuid, { q: search.value.trim().toLowerCase(), rarity: raritySelect.value });
      applyFilter(section, actor);
    };
    for (const el of [search, raritySelect]) {
      el.addEventListener("input", event => { event.stopPropagation(); updateFilter(); });
      el.addEventListener("change", event => { event.stopPropagation(); updateFilter(); });
    }
    search.addEventListener("keydown", event => { if (event.key === "Enter") event.preventDefault(); });
  }

  // GM: a creature's socket count.
  const count = section.querySelector(".augments-socket-count");
  if (count) {
    const commit = () => {
      const v = count.value.trim();
      if (v === "" || !Number.isFinite(Number(v))) { count.value = String(creatureSockets(actor)); return; }
      return setCreatureSockets(actor, v);
    };
    count.addEventListener("input", event => event.stopPropagation());
    count.addEventListener("change", event => { event.stopPropagation(); commit(); });
    count.addEventListener("keydown", event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      commit();
    });
  }

  for (const btn of section.querySelectorAll("[data-augment-action]")) {
    btn.addEventListener("click", async event => {
      event.preventDefault();
      if (btn.dataset.augmentAction === "unlock") return setLocked(actor, false);
      if (btn.dataset.augmentAction === "sockets-up") return setCreatureSockets(actor, creatureSockets(actor) + 1);
      if (btn.dataset.augmentAction === "sockets-down") return setCreatureSockets(actor, creatureSockets(actor) - 1);
      if (btn.dataset.augmentAction === "clear-bench") {
        const ids = actor.items.filter(i => i.flags?.[MODULE_ID]?.testOf).map(i => i.id);
        if (ids.length) await actor.deleteEmbeddedDocuments("Item", ids);
        await actor.setFlag(MODULE_ID, "slots", []);
        return ui.notifications.info(`Removed ${ids.length} test augments from the test bench.`);
      }
      const ok = await confirmDialog("Lock in augments",
        "<p>Lock in these augments? You won't be able to swap them until you finish another long rest.</p>");
      if (ok) await setLocked(actor, true);
    });
  }

  bindItems(section, section, actor);

  // GM: remove an extra socket.
  for (const btn of section.querySelectorAll(".augment-slot-remove")) {
    btn.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      const grant = actor.items.get(btn.dataset.grantId);
      if (!grant) return;
      const ok = await confirmDialog("Remove extra socket",
        `<p>Remove <strong>${esc(grant.name)}</strong> from ${esc(actor.name)}? Any augment in it goes back into storage.</p>`);
      if (ok) await removeSocketGrant(actor, grant.id);
    });
  }

  // The party's shared Fabled socket: drop a Fabled augment on it (its contents are drawn by fabled-ui.js).
  const shared = section.querySelector(".aug-fab-holder");
  shared?.addEventListener("dragover", event => { event.preventDefault(); event.stopPropagation(); shared.classList.add("drag-over"); });
  shared?.addEventListener("dragleave", event => { if (!shared.contains(event.relatedTarget)) shared.classList.remove("drag-over"); });
  shared?.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    shared.classList.remove("drag-over");
    const data = readDragData(event);
    const item = data?.uuid && ["Augment", "Item"].includes(data.type) ? await fromUuid(data.uuid) : null;
    if (!item) return;
    if (!isFabled(item)) return ui.notifications.warn(`${item.name} isn't a Fabled augment, so it goes in your own sockets.`);
    await slotFabled(item);
  });

  for (const slot of section.querySelectorAll(".augment-slot")) {
    slot.addEventListener("contextmenu", event => {
      if (!slot.classList.contains("filled")) return;
      event.preventDefault();
      event.stopPropagation();
      unequipAugment(actor, slot.dataset.slot);
    });
    slot.addEventListener("dragover", event => {
      event.preventDefault();
      event.stopPropagation();
      slot.classList.add("drag-over");
    });
    slot.addEventListener("dragleave", event => {
      if (!slot.contains(event.relatedTarget)) slot.classList.remove("drag-over");
    });
    slot.addEventListener("drop", async event => {
      event.preventDefault();
      event.stopPropagation();
      slot.classList.remove("drag-over");
      let data = readDragData(event);
      if (!data) {
        const TE = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
        data = TE?.getDragEventData?.(event);
      }
      if (data?.type === "Augment") {
        const item = await fromUuid(data.uuid);
        if (item) await equipAugment(actor, slot.dataset.slot, item);
        return;
      }
      // GM: an augment straight from the Items sidebar, a compendium or another sheet. A copy is
      // made on this actor (the original stays where it was unless it belonged to someone else here).
      if (data?.type === "Item" && data.uuid && game.user.isGM) {
        const item = await fromUuid(data.uuid);
        if (!item) return;
        if (isSocketGrant(item)) return addAugmentFromItem(actor, data.uuid);
        if (!isAugment(item)) return ui.notifications.warn(`${item.name} isn't an augment. Tick its Augment property first.`);
        await equipAugment(actor, slot.dataset.slot, item);
      }
    });
  }

  const pool = section.querySelector(".augments-pool");
  pool.addEventListener("dragover", event => {
    event.preventDefault();
    event.stopPropagation();
    pool.classList.add("drag-over");
  });
  pool.addEventListener("dragleave", event => {
    if (!pool.contains(event.relatedTarget)) pool.classList.remove("drag-over");
  });
  pool.addEventListener("drop", async event => {
    event.preventDefault();
    event.stopPropagation();
    pool.classList.remove("drag-over");
    let data = readDragData(event);
    if (!data) {
      const TE = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
      data = TE?.getDragEventData?.(event);
    }
    if (data?.type === "Augment") {
      if (data.fromSlot && data.actorUuid === actor.uuid) {
        await unequipAugment(actor, data.fromSlot);
      }
    } else if (data?.type === "Item" && data.uuid) {
      await addAugmentFromItem(actor, data.uuid);
    }
  });
}

/* -------------------------------------------- */
/*  Dialogs                                     */
/* -------------------------------------------- */

/** Open an item's full sheet, brought to the front, on its Description tab. */
async function openSheetOnDescription(item) {
  const sheet = item.sheet;
  if (!sheet) return;
  if (isAppV2(sheet)) await sheet.render({ force: true });
  else await sheet.render(true);
  try { sheet.changeTab?.("description", "primary", { force: true }); } catch (e) { /* tab may not exist */ }
  try { sheet._tabs?.[0]?.activate?.("description"); } catch (e) { /* v1 sheets */ }
  sheet.bringToFront?.() ?? sheet.bringToTop?.();
  return sheet;
}

export async function openAugment(uuid) {
  const item = await fromUuid(uuid);
  if (!item) return;
  if (item.testUserPermission(game.user, "OBSERVER")) return openSheetOnDescription(item);

  const TE = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
  const desc = await TE.enrichHTML(item.system?.description?.value ?? "", { relativeTo: item, secrets: false });
  const info = RARITIES[getRarity(item)];
  const content = `<div class="augment-card" style="--rarity:${rarityColor(item)}">
      <header><img src="${esc(item.img)}" alt=""><div><h3>${esc(item.name)}</h3>${info ? `<span class="augment-rarity-pill">${info.label}</span>` : ""}</div></header>
      <div class="augment-card-body">${desc}</div>
    </div>`;
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (DialogV2) {
    return DialogV2.prompt({ classes: ["augments-dialog"],  window: { title: item.name }, content, ok: { label: "Close" }, rejectClose: false });
  }
  return new Dialog({ title: item.name, content, buttons: { ok: { label: "Close" } } }).render(true);
}

export async function confirmDialog(title, content) {
  const DialogV2 = foundry.applications?.api?.DialogV2;
  if (DialogV2) return DialogV2.confirm({ classes: ["augments-dialog"],  window: { title }, content, rejectClose: false });
  return Dialog.confirm({ title, content, options: { classes: ["dialog", "augments-dialog"] } });
}
