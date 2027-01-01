/** Fabled augments on screen: the split icon, the shared socket and quest panel on the Augments tab,
 *  the button in the augment bar, and the prompt to choose a Component. */
import { MODULE_ID, escapeHTML as esc, boldMarkdown, renderEffectHTML } from "./core.js";
import {
  fabledView, fabledState, fabledLevel, hasAccess, canUseSocket, participants, members, party, playerOf, questOf, holderOf,
  activeCombat, request, isConscious
} from "./fabled.js";
import { questSummary } from "./fabled-read.js";
import { chooser } from "./fabled-choose.js";
import { releaseFlow, openGift } from "./fabled-power.js";

/* -------------------------------------------- */
/*  The icon, split into one part per player    */
/* -------------------------------------------- */

/** Status of the whole thing, as a class and a line of text. */
function statusOf(v) {
  if (v.used) return { cls: "used", text: v.used.auto ? "Active this combat" : `Used this combat${v.used.by ? ` by ${v.used.by}` : ""}` };
  if (v.ready) return { cls: "ready", text: v.power.release ? "Ready to release" : "Starting" };
  const missing = v.segs.filter(s => !s.comp).length;
  if (missing) return { cls: "waiting", text: `${missing} still to choose a Component` };
  if (!v.live) return { cls: "idle", text: "Quests start when combat does" };
  return { cls: "live", text: `${v.segs.filter(s => s.done).length} of ${v.segs.length} quests complete` };
}
const segText = s => (!s.comp ? `${s.actor.name}: no Component chosen` : `${s.actor.name}: ${s.comp.name} ${s.done ? "complete" : `${s.n}/${s.need}`}${s.down ? " (down)" : ""}`);

/**
 * A grey icon whose parts light up as players finish; a ring shows how far along each part is.
 * Each part's text is on data-segs for the hover.
 */
export function splitIcon(v) {
  const n = Math.max(1, v.segs.length), span = 360 / n;
  const gap = n > 1 ? 3 : 0;
  const lit = v.segs.flatMap((s, i) => (s.done ? [`transparent ${i * span}deg`, `#000 ${i * span}deg ${(i + 1) * span}deg`, `transparent ${(i + 1) * span}deg`] : []));
  const mask = v.ready || v.used ? "none" : lit.length ? `conic-gradient(${lit.join(",")})` : "linear-gradient(transparent,transparent)";
  const ring = v.segs.length ? v.segs.flatMap((s, i) => {
    const a = i * span + gap / 2, b = (i + 1) * span - gap / 2, m = a + (b - a) * s.frac;
    const on = s.done ? "var(--fab-done)" : s.down ? "var(--fab-down)" : "var(--fab-live)";
    return [`transparent ${i * span}deg ${a}deg`, `${on} ${a}deg ${m}deg`, `var(--fab-off) ${m}deg ${b}deg`, `transparent ${b}deg ${(i + 1) * span}deg`];
  }) : ["var(--fab-off) 0deg 360deg"];
  const lines = n > 1 ? v.segs.map((_, i) => `<i style="transform:rotate(${i * span}deg)"></i>`).join("") : "";
  return `<span class="aug-fab-icon ${statusOf(v).cls}" data-segs="${esc(JSON.stringify(v.segs.map(segText)))}">
    <span class="aug-fab-ring" style="background:conic-gradient(${ring.join(",")})"></span>
    <img class="off" src="${esc(v.def.img)}" alt=""><img class="lit" src="${esc(v.def.img)}" alt="" style="-webkit-mask-image:${mask};mask-image:${mask}">
    <span class="aug-fab-cuts">${lines}</span></span>`;
}

/** Which part of the icon is under the pointer, or -1. */
function partAt(el, event, n) {
  const r = el.getBoundingClientRect();
  const x = event.clientX - r.left - r.width / 2, y = event.clientY - r.top - r.height / 2;
  if (n < 2) return n - 1;
  return Math.floor((((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360) / (360 / n));
}

function tipHTML(v, part = -1) {
  const st = statusOf(v);
  return `<div class="aug-tt rarity-fabled"><div class="aug-tt-head"><img src="${esc(v.def.img)}" alt=""><div><strong>${esc(v.def.name)}</strong>
    <div class="aug-tt-meta"><span class="aug-tt-pill">Fabled</span><em>${esc(st.text)}</em></div></div></div>
    <ul class="aug-tt-segs">${v.segs.map((s, i) => `<li class="${s.done ? "done" : ""} ${i === part ? "on" : ""}">${esc(segText(s))}</li>`).join("")}</ul>
    <div class="aug-tt-foot">${st.cls === "ready" ? "Click to release it." : "Click to see everyone's quests."}</div></div>`;
}

/** Hovering a part shows whose it is and how far they've got. */
function bindIconTip(el, direction) {
  let last = null;
  el.addEventListener("pointermove", event => {
    const v = fabledView();
    if (!v) return;
    const part = partAt(el, event, v.segs.length);
    if (part === last) return;
    last = part;
    try { game.tooltip?.activate?.(el, { html: tipHTML(v, part), direction, cssClass: "aug-hud-tooltip" }); } catch (e) { /* no tooltip */ }
  });
  el.addEventListener("pointerleave", () => { last = null; try { game.tooltip?.deactivate?.(); } catch (e) { /* ignore */ } });
}

/* -------------------------------------------- */
/*  The augment bar                             */
/* -------------------------------------------- */

const signature = v => `${v.state.uuid}|${v.def.img}|${statusOf(v).cls}|${v.segs.map(s => `${s.actor.id}.${s.comp?.id}.${s.n}.${s.done ? 1 : 0}.${s.down ? 1 : 0}`).join(",")}`;

export function hudFabledHTML() {
  const v = fabledView();
  if (!v || !(game.user.isGM || canUseSocket())) return "";
  return `<button type="button" class="aug-hud-icon aug-hud-fabled ${statusOf(v).cls}" data-sig="${esc(signature(v))}" style="--rarity:#e07bff;--i:0"
    aria-label="${esc(`${v.def.name}. ${statusOf(v).text}. ${v.segs.map(segText).join(". ")}`)}">${splitIcon(v)}</button><div class="aug-hud-divider"></div>`;
}

export function bindHudFabled(scroll) {
  const btn = scroll.querySelector(".aug-hud-fabled");
  if (!btn) return;
  bindIconTip(btn, "RIGHT");
  const go = event => {
    event.preventDefault();
    event.stopPropagation();
    try { game.tooltip?.deactivate?.(); } catch (e) { /* ignore */ }
    const v = fabledView();
    if (!v) return;
    if (event.type === "click" && v.ready && !v.used && v.power.release) return releaseFlow();
    openFabledScreen();
  };
  btn.addEventListener("click", go);
  btn.addEventListener("contextmenu", go);
}

let openTab = null;
/** ui.js says how to open a sheet on its Augments tab (kept here to avoid loading it twice). */
export function setTabOpener(fn) { openTab = fn; }

/** Open a character's Augments tab on the Fabled view: yours, or for the GM the selected token's. */
export function openFabledScreen(actor = null) {
  const list = participants().filter(a => a.isOwner);
  const held = canvas?.tokens?.controlled?.map(t => t.actor?.id) ?? [];
  actor ??= list.find(a => held.includes(a.id)) ?? list.find(a => a.id === game.user.character?.id) ?? list[0]
    ?? game.actors.find(a => a.isOwner && hasAccess(a) && a.hasPlayerOwner);
  if (!actor) return ui.notifications.info(`The Fabled socket opens at level ${fabledLevel()}.`);
  showing.add(actor.uuid);
  openTab?.(actor);
}

/* -------------------------------------------- */
/*  The Augments tab: socket and quest panel    */
/* -------------------------------------------- */

const showing = new Set(); // actors whose tab shows the Fabled view instead of the list
export const fabledShown = actor => showing.has(actor.uuid) && !!fabledState();

/** The shared socket, shown after a character's own sockets. */
export function fabledSocketHTML(actor) {
  const v = fabledView();
  if (!hasAccess(actor)) {
    return v ? `<div class="augment-slot aug-fab-slot locked" data-tooltip="The party's shared Fabled socket opens at level ${fabledLevel()}">
      <div class="augment-socket"><i class="fas fa-lock" inert></i></div><div class="augment-slot-label">Level ${fabledLevel()}</div></div>` : "";
  }
  if (!v) {
    return `<div class="augment-slot aug-fab-slot empty" data-tooltip="The party's shared Fabled socket. Drag a Fabled augment here.">
      <div class="augment-socket"><i class="fas fa-star" inert></i></div><div class="augment-slot-label">Fabled socket</div></div>`;
  }
  const st = statusOf(v);
  return `<div class="augment-slot aug-fab-slot filled ${st.cls} ${fabledShown(actor) ? "viewing" : ""}" role="button" tabindex="0" aria-label="${esc(`${v.def.name}. ${st.text}`)}">
      ${splitIcon(v)}<div class="augment-slot-label">${esc(v.def.name)}</div></div>`;
}

const btn = (act, inner, { cls = "", tip = "", off = false, data = "" } = {}) =>
  `<button type="button" data-fab="${act}" class="${cls}" ${tip ? `data-tooltip="${esc(tip)}"` : ""} ${off ? "disabled" : ""} ${data}>${inner}</button>`;

function componentHTML(comp, v, actor) {
  const seg = v.segs.find(s => s.comp?.id === comp.id) ?? null;
  const holder = seg?.actor ?? holderOf(v.state, comp.id);
  const mine = holder && holder.id === actor.id;
  const q = questOf(comp);
  const mayEdit = !!seg && (game.user.isGM || seg.actor.isOwner);
  const iPicked = !!v.segs.find(s => s.actor.id === actor.id)?.comp;
  const canPick = !holder && actor.isOwner && (!v.live || !iPicked || game.user.isGM);
  const down = seg?.down && v.live;
  const locked = !seg || seg.done || (down && !game.user.isGM);
  const buttons = !v.live || !mayEdit || seg.done ? "" : q.buttons.map(b => btn("said", `${esc(b.label)}${b.add ? ` +${b.add}` : ""}`,
    { cls: b.auto ? "quiet" : "", off: down, data: `data-actor="${seg.actor.id}" data-label="${esc(b.label)}" ${b.amount ? "data-amount" : ""}`,
      tip: b.auto ? "Counted automatically when the module sees it. Press if it missed one." : "The module can't see this one, so press it when it happens." })).join("");
  const gifts = (seg?.entry?.gifts ?? []).map(g => btn("gift", g.g === "healOther" ? `Choose who regains ${g.amount} HP` : `${g.mode === "teleport" ? "Teleport" : "Move"} up to ${g.d} feet`, { cls: "go", off: !seg.actor.isOwner, data: `data-actor="${seg.actor.id}" data-gift="${g.id}"` })).join("");
  return `<li class="aug-fab-comp ${seg?.done ? "done" : ""} ${mine ? "mine" : ""} ${holder ? "" : "spare"}">
    <div class="aug-fab-comp-who">${holder ? `<img src="${esc(holder.img)}" alt=""><span>${esc(holder.name)}</span>${down ? "<em>Down</em>" : ""}`
      : canPick ? btn("pick", "Take", { cls: "go", data: `data-comp="${esc(comp.id)}"` }) : `<i class="fas fa-circle-notch" inert></i><span>Unclaimed</span>`}</div>
    <div class="aug-fab-comp-main">
      <div class="aug-fab-comp-title"><strong>${esc(comp.name)}</strong><span class="aug-fab-pill">${comp.type === "mark" ? "Mark" : "General"}</span>
        ${seg?.done ? '<span class="aug-fab-pill ok"><i class="fas fa-check" inert></i> Complete</span>' : ""}</div>
      ${comp.text ? `<div class="aug-fab-flavour">${boldMarkdown(comp.text)}</div>` : ""}
      <div class="aug-fab-comp-text">${renderEffectHTML(comp.effect, { label: "" })}</div>
      ${seg && v.live ? `<div class="aug-fab-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${seg.need}" aria-valuenow="${seg.n}" aria-label="${esc(segText(seg))}">
        <span class="aug-fab-bar"><i style="width:${Math.round(seg.frac * 100)}%"></i></span><b>${seg.n} / ${seg.need}</b>
        ${mayEdit ? `${btn("adjust", '<i class="fas fa-minus" inert></i>', { off: !seg.n && !seg.done, tip: "Take one away", data: `data-actor="${seg.actor.id}" data-d="-1" aria-label="Take one away"` })}${btn("adjust", '<i class="fas fa-plus" inert></i>', { off: locked, tip: down ? "Down characters can't progress" : "Add one by hand", data: `data-actor="${seg.actor.id}" data-d="1" aria-label="Add one"` })}` : ""}</div>` : ""}
      ${buttons || gifts ? `<div class="aug-fab-buttons">${gifts}${buttons}</div>` : ""}
    </div></li>`;
}

/** The Fabled view: its power, who's finished, and every Component with its quest. */
export function fabledPanelHTML(actor) {
  const v = fabledView();
  if (!v) return "";
  const st = statusOf(v);
  const order = c => { const s = v.segs.find(x => x.comp?.id === c.id); return s?.actor.id === actor.id ? 0 : s ? 1 : 2; };
  const comps = [...v.def.components].sort((a, b) => order(a) - order(b));
  const mine = v.segs.find(s => s.actor.id === actor.id);
  const tools = `${v.ready && !v.used && v.power.release ? btn("release", `<i class="fas fa-burst" inert></i> Release ${esc(v.def.name)}`, { cls: "go big" }) : ""}
    ${mine && actor.isOwner && (!v.live || !mine.comp) ? btn("choose", mine.comp ? "Change Component" : "Choose a Component", { cls: mine.comp ? "" : "go" }) : ""}
    ${!v.live || game.user.isGM ? btn("unslot", "Remove from socket", { off: !canUseSocket() }) : ""}`;
  return `<div class="aug-fab-head ${st.cls}">
      ${splitIcon(v)}
      <div><div class="aug-fab-comp-title"><strong>${esc(v.def.name)}</strong><span class="augment-rarity-pill">Fabled</span><span class="aug-fab-state">${esc(st.text)}</span></div>
        ${v.def.physical ? `<div class="aug-fab-flavour">${boldMarkdown(v.def.physical)}</div>` : ""}
        <div class="aug-fab-comp-text">${renderEffectHTML(v.def.effect, { label: "" })}</div>
        ${v.def.activation ? `<details><summary>Activation</summary>${renderEffectHTML(v.def.activation, { label: "" })}</details>` : ""}
      </div></div>
    <div class="aug-fab-buttons">${btn("back", '<i class="fas fa-arrow-left" inert></i> All augments')}${tools}</div>
    <ol class="aug-fab-comps">${comps.map(c => componentHTML(c, v, actor)).join("")}</ol>`;
}

/** Fill in (or refresh) the Fabled parts of one Augments tab. */
function paintTab(section, actor) {
  const holder = section.querySelector(".aug-fab-holder"), panel = section.querySelector(".aug-fab-panel");
  if (!holder || !panel) return;
  const shown = fabledShown(actor);
  holder.innerHTML = fabledSocketHTML(actor);
  holder.hidden = !holder.firstElementChild;
  section.classList.toggle("aug-fab-on", shown);
  const open = panel.querySelector("details")?.open;
  panel.innerHTML = shown ? fabledPanelHTML(actor) : "";
  if (open) panel.querySelector("details").open = true;
  for (const icon of section.querySelectorAll(".aug-fab-icon")) bindIconTip(icon, "UP");

  const slot = holder.querySelector(".aug-fab-slot.filled");
  const toggle = event => {
    event.preventDefault();
    event.stopPropagation();
    if (showing.has(actor.uuid)) showing.delete(actor.uuid); else showing.add(actor.uuid);
    paintTab(section, actor);
  };
  slot?.addEventListener("click", toggle);
  slot?.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") toggle(event); });
  slot?.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); removeFabled(); });
  for (const b of panel.querySelectorAll("[data-fab]")) b.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    press(b, actor, () => toggle(event));
  });
}

async function press(b, actor, back) {
  const d = b.dataset;
  switch (d.fab) {
    case "back": return back();
    case "release": return releaseFlow();
    case "choose": return choose(actor);
    case "unslot": return removeFabled();
    case "pick": return request("pick", { actorId: actor.id, comp: d.comp });
    case "gift": return openGift(d.actor, d.gift);
    case "adjust": return request("adjust", { actorId: d.actor, d: Number(d.d) });
    case "said": {
      if (!("amount" in d)) return request("said", { actorId: d.actor, label: d.label });
      const n = await askNumber(d.label);
      if (n) request("said", { actorId: d.actor, label: d.label, n });
    }
  }
}

async function askNumber(label) {
  const DialogV2 = foundry.applications.api.DialogV2;
  const n = await DialogV2.prompt({ classes: ["augments-dialog"], window: { title: label }, rejectClose: false,
    content: `<div class="form-group"><label>${esc(label)}</label><input type="number" name="n" min="1" max="500" step="1" autofocus></div>`,
    ok: { label: "Add", callback: (event, button) => Number(button.form.elements.n.value) } });
  return Number(n) > 0 ? Number(n) : 0;
}

async function removeFabled() {
  const v = fabledView();
  if (!v || !canUseSocket()) return;
  if (v.live && !game.user.isGM) return ui.notifications.warn("The Fabled augment can't be changed during combat.");
  const ok = await chooser({ kicker: "Fabled socket", title: `Take out ${v.def.name}?`, img: v.def.img, confirm: "Take it out",
    sub: v.live ? "Combat is running: everyone's quest progress will be lost." : "It's the whole party's, and everyone's Component choice is cleared." });
  if (ok) request("unslot");
}

/** Put a Fabled augment in the shared socket (dropped on it, or Equip on the right-click menu). */
export async function slotFabled(item) {
  if (!canUseSocket()) return ui.notifications.warn(`The Fabled socket opens at level ${fabledLevel()}.`);
  const v = fabledView();
  if (v?.state.uuid === item.uuid) return ui.notifications.info(`${item.name} is already in the Fabled socket.`);
  if (members().length) {
    if (!game.user.isGM) return ui.notifications.warn("The Fabled augment can't be changed during combat.");
    const ok = await chooser({ kicker: "Fabled socket", title: `Use ${item.name} now?`, sub: "Combat is running: everyone's quest progress will be lost and they'll choose Components again.", confirm: "Change it", img: item.img });
    if (!ok) return;
  } else if (v) {
    const ok = await chooser({ kicker: "Fabled socket", title: `Replace ${v.def.name} with ${item.name}?`, sub: "It's the whole party's socket. Everyone will choose a new Component.", confirm: "Replace it", img: item.img });
    if (!ok) return;
  }
  request("slot", { uuid: item.uuid });
}

/** ui.js calls this for every Augments tab it draws. */
export function bindFabledTab(section, actor) {
  section.dataset.fabActor = actor.uuid;
  paintTab(section, actor);
}

/** Progress changed: redraw just the Fabled parts, so open sheets don't flicker or lose their place. */
function refreshTabs() {
  for (const section of document.querySelectorAll(".augments-tab[data-fab-actor]")) {
    const actor = fromUuidSync(section.dataset.fabActor, { strict: false });
    if (actor) paintTab(section, actor);
  }
}

/* -------------------------------------------- */
/*  Choosing a Component                        */
/* -------------------------------------------- */

const asking = new Set();
/** Choose a Component for a character. Cards update while it's open as others choose theirs. */
export async function choose(actor, { must = false } = {}) {
  const v = fabledView();
  if (!v || !actor || asking.has(actor.id)) return;
  asking.add(actor.id);
  try {
    const options = () => {
      const s = fabledState();
      return (s?.def.components ?? []).map(c => {
        const holder = holderOf(s, c.id, actor.id);
        return { id: c.id, label: c.name, pill: c.type === "mark" ? "Mark" : "General", text: c.effect, disabled: !!holder, hint: holder ? `Carried by ${holder.name}` : questSummary(questOf(c)) };
      });
    };
    const pick = await chooser({
      kicker: v.def.name, title: `${actor.name}: choose a Component`, img: v.def.img, wide: true, options: options(), cancel: must ? "Later" : "Cancel",
      sub: "Each player carries a different one. It gives you a quest every combat, and the Fabled power is ready once everyone has finished theirs.",
      note: must ? "Everyone needs a Component before the Fabled power can be used." : "",
      live: (redraw, finish) => {
        const id = Hooks.on("augments.fabledChanged", () => (fabledState()?.uuid === v.state.uuid ? redraw(options()) : finish(null)));
        return () => Hooks.off("augments.fabledChanged", id);
      }
    });
    if (pick) await request("pick", { actorId: actor.id, comp: pick[0] });
  } finally { asking.delete(actor.id); }
}

/** Ask for every character this user answers for who hasn't got a Component. */
const put = new Map(); // actor -> what we last asked about, so "Later" isn't asked again straight away
function askMissing(moment = "") {
  const v = fabledView();
  if (!v) return put.clear(); // taken out: ask again if it goes back in
  for (const s of v.segs) {
    if (s.comp || playerOf(s.actor)?.id !== game.user.id) continue;
    const key = `${v.state.uuid}|${moment || (activeCombat()?.id ?? "")}`;
    if (put.get(s.actor.id) === key) continue;
    put.set(s.actor.id, key);
    choose(s.actor, { must: true });
  }
}

/* -------------------------------------------- */
/*  Progress feedback                           */
/* -------------------------------------------- */

const last = new Map();
/** "+1" over the token of whoever just made progress. */
function floatProgress() {
  const v = fabledView();
  if (!v?.live) return last.clear();
  for (const s of v.segs) {
    const key = `${v.combat.id}|${s.actor.id}|${s.comp?.id}`, had = last.get(key);
    last.set(key, s.n);
    if (had === undefined || s.n <= had) continue;
    const token = s.actor.getActiveTokens?.()[0];
    if (!token?.visible) continue;
    try {
      canvas.interface.createScrollingText(token.center, `${s.comp.name} ${s.done ? "complete" : `${s.n}/${s.need}`}`, { anchor: CONST.TEXT_ANCHOR_POINTS.TOP, fill: s.done ? "#ffd86b" : "#e9a6ff", fontSize: 26, stroke: 0x1a0a22, strokeThickness: 4 });
    } catch (e) { /* only decoration */ }
  }
}

export function registerFabledUI({ refreshHud, refreshSheets }) {
  const draw = foundry.utils.debounce(() => { refreshTabs(); refreshHud(); }, 60);
  const ask = foundry.utils.debounce(() => askMissing(), 400);
  Hooks.on("augments.fabledChanged", () => { refreshSheets(); draw(); ask(); });
  Hooks.on("augments.fabledProgress", () => { floatProgress(); draw(); });
  Hooks.once("ready", () => setTimeout(() => askMissing("login"), 2500));
  // Joining or starting a fight without one: ask again.
  Hooks.on("createCombatant", c => { if (c.actor?.type === "character") ask(); });
  Hooks.on("combatStart", combat => setTimeout(() => askMissing(`start ${combat?.id}`), 800));
  Hooks.on("updateCombat", (combat, changes) => { if (changes?.round === 1) setTimeout(() => askMissing(`start ${combat.id}`), 800); });
  Hooks.on("updateActor", (actor, changes) => {
    if (actor.type !== "character" || !fabledState()) return;
    if (foundry.utils.hasProperty(changes ?? {}, "system.attributes.hp")) draw();
    if (foundry.utils.hasProperty(changes ?? {}, "system.details") || foundry.utils.hasProperty(changes ?? {}, "ownership")) ask();
  });
  for (const h of ["createItem", "updateItem"]) Hooks.on(h, item => { if (item.type === "class" && fabledState()) ask(); }); // levelled up to 14
}

export const _test = { statusOf, segText, paintTab, askMissing };
