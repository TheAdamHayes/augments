/** Making and changing Fabled augments: item data for the importer, and the editor window. */
import {
  MODULE_ID, AUGMENT_PROPERTY, isAugment, boldMarkdown, renderEffectHTML, pinWindow, escapeHTML as esc
} from "./core.js";
import { fabledDef } from "./fabled.js";
import { readQuest, readPower, questSummary, powerSummary, withIds, fabledToMarkdown, parseAugmentBlocks } from "./fabled-read.js";

/** The item description: the power, then every Component. */
export function describeFabledHTML(f) {
  const parts = [];
  if (f.physical) parts.push(`<p><em>${boldMarkdown(f.physical)}</em></p>`);
  if (f.activation) parts.push(renderEffectHTML(f.activation, { label: "Activation." }));
  parts.push(renderEffectHTML(f.effect));
  for (const c of f.components) {
    parts.push(`<h3>${esc(c.name)}</h3><p><strong>Quest type:</strong> ${c.type === "mark" ? "Mark" : "General"}${c.text ? `. <em>${boldMarkdown(c.text)}</em>` : ""}</p>`, renderEffectHTML(c.effect, { label: "" }));
  }
  parts.push("<p><strong>Rarity:</strong> Fabled</p>");
  return parts.join("");
}

/** The module's flags for a Fabled augment. */
export const fabledFlags = f => ({
  isAugment: true, rarity: "fabled", physical: f.physical ?? "", effect: f.effect ?? "", unlock: f.unlock ?? "",
  fabled: { activation: f.activation ?? "", components: withIds(f.components ?? []) }
});
export const fabledSystem = f => ({ description: { value: describeFabledHTML(f) }, properties: [AUGMENT_PROPERTY], type: { value: "", subtype: "" } });
export function fabledUpdate(f) {
  const out = { "system.description.value": describeFabledHTML(f) };
  for (const [k, v] of Object.entries(fabledFlags(f))) out[`flags.${MODULE_ID}.${k}`] = v;
  return out;
}

/** What each part of a Fabled will do, for the import preview and the editor. */
export function fabledSummaryHTML(f) {
  const power = readPower(f.effect, f.activation);
  return `<div class="aug-fab-sum"><h4>${esc(f.name)} <span>${f.components.length} Component${f.components.length === 1 ? "" : "s"}</span></h4>
    <p>When released:</p><ul>${powerSummary(power).map(l => `<li>${esc(l)}</li>`).join("")}</ul>
    <ul class="comps">${f.components.map(c => { const q = readQuest(c.effect, c.type); return `<li class="${q.auto}"><b>${esc(c.name)}</b> ${esc(questSummary(q))}<br><em>${esc(rewardLine(q))}</em></li>`; }).join("")}</ul></div>`;
}
export function rewardLine(q) {
  if (!q.rewardText) return "No reward found. Start it with \"On completion,\"";
  return q.reward.parts.length ? `Reward, automatic: ${q.rewardText}` : `Reward, by hand: ${q.rewardText}`;
}

/* -------------------------------------------- */
/*  The editor window                           */
/* -------------------------------------------- */

const AppV2 = foundry.applications?.api?.ApplicationV2;
const idFor = item => `augments-fabled-${item.uuid.replace(/[^a-zA-Z0-9]/g, "-")}`;
const BLANK = { name: "New Component", type: "general", text: "", effect: "This combat, land six hits. On completion, regain 2d8 HP." };

const FabledEditor = AppV2 ? class FabledEditor extends AppV2 {
  static DEFAULT_OPTIONS = {
    classes: ["augments-change", "augments-fabled-edit"], tag: "div",
    window: { title: "Change Fabled augment", icon: "fas fa-star", resizable: true }, position: { width: 1000, height: 780 }
  };

  constructor(item, options = {}) {
    super({ id: idFor(item), ...options });
    this.item = item;
    this.draft = fabledDef(item);
    this.start = JSON.stringify(this.draft);
  }

  get title() { return `Change Fabled augment: ${this.item.name}`; }
  get copies() {
    const name = this.item.name.trim().toLowerCase();
    return [...game.items, ...game.actors.contents.flatMap(a => a.items.contents)].filter(i => isAugment(i) && i.name.trim().toLowerCase() === name && i.uuid !== this.item.uuid && i.isOwner);
  }

  async _renderHTML() {
    const d = this.draft, n = this.copies.length;
    return `<div class="aug-chg aug-fab-edit">
      <header class="aug-chg-head"><img src="${esc(this.item.img)}" alt=""><div><h2>${esc(d.name)}</h2><span>Fabled augment</span></div>
        <span class="aug-chg-dirty" hidden><i class="fas fa-circle"></i> Unsaved changes</span></header>
      <div class="aug-chg-body"><section class="aug-chg-edit">
          <label class="aug-chg-field"><span>Description <em>(shown in italics)</em></span><textarea name="physical" rows="2">${esc(d.physical)}</textarea></label>
          <label class="aug-chg-field"><span>Activation</span><textarea name="activation" rows="4">${esc(d.activation)}</textarea></label>
          <label class="aug-chg-field"><span>Effect</span><textarea name="effect" rows="6">${esc(d.effect)}</textarea></label>
          <div class="aug-chg-field"><span>What releasing it does</span><ul class="aug-fab-power"></ul></div>
        </section>
        <section class="aug-chg-side"><div class="aug-chg-panel">
          <div class="aug-fab-edit-bar"><strong></strong><button type="button" data-act="add"><i class="fas fa-plus"></i> Add a Component</button></div>
          <ol class="aug-fab-cards"></ol></div></section></div>
      <footer class="aug-chg-foot">
        ${n ? `<label class="aug-chg-copies"><input type="checkbox" name="copies" checked> Also change the ${n} other cop${n === 1 ? "y" : "ies"}</label>` : ""}
        <button type="button" data-act="copy"><i class="fas fa-copy"></i> Copy as text</button><span style="flex:1"></span>
        <button type="button" data-act="close">Close</button>
        <button type="button" data-act="save" class="aug-chg-save"><i class="fas fa-floppy-disk"></i> Save</button></footer></div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    pinWindow(this.element, content);
    const root = this.root = content.querySelector(".aug-chg");
    for (const k of ["physical", "activation", "effect"]) root.querySelector(`[name="${k}"]`).addEventListener("input", ev => { this.draft[k] = ev.target.value; this.preview(); });
    const acts = { add: () => this.add(), copy: () => this.copy(), close: () => this.close(), save: () => this.save() };
    for (const b of root.querySelectorAll("[data-act]")) b.addEventListener("click", ev => { ev.preventDefault(); acts[b.dataset.act](); });
    this.cards();
    this.preview();
  }

  cards() {
    const list = this.root.querySelector(".aug-fab-cards");
    list.innerHTML = this.draft.components.map((c, i) => `<li data-i="${i}">
      <div class="row"><input type="text" name="name" value="${esc(c.name)}" aria-label="Component name">
        <select name="type" aria-label="Quest type"><option value="general" ${c.type !== "mark" ? "selected" : ""}>General</option><option value="mark" ${c.type === "mark" ? "selected" : ""}>Mark</option></select>
        <button type="button" data-del aria-label="Remove ${esc(c.name)}" data-tooltip="Remove this Component"><i class="fas fa-trash"></i></button></div>
      <input type="text" name="text" value="${esc(c.text)}" placeholder="Description (optional)" aria-label="Description">
      <textarea name="effect" rows="5" aria-label="Quest and reward">${esc(c.effect)}</textarea><p class="sum"></p></li>`).join("");
    for (const li of list.children) {
      const c = this.draft.components[Number(li.dataset.i)];
      for (const el of li.querySelectorAll("[name]")) for (const ev of ["input", "change"]) el.addEventListener(ev, () => { c[el.name] = el.value; this.preview(); });
      li.querySelector("[data-del]").addEventListener("click", ev => { ev.preventDefault(); this.draft.components.splice(Number(li.dataset.i), 1); this.cards(); this.preview(); });
    }
  }

  preview() {
    const d = this.draft;
    this.root.querySelector(".aug-chg-dirty").hidden = JSON.stringify(d) === this.start;
    this.root.querySelector(".aug-fab-edit-bar strong").textContent = `${d.components.length} Component${d.components.length === 1 ? "" : "s"}`;
    this.root.querySelector(".aug-fab-power").innerHTML = powerSummary(readPower(d.effect, d.activation)).map(l => `<li>${esc(l)}</li>`).join("");
    for (const li of this.root.querySelector(".aug-fab-cards").children) {
      const q = readQuest(d.components[Number(li.dataset.i)].effect, d.components[Number(li.dataset.i)].type);
      li.querySelector(".sum").innerHTML = `<b class="${q.auto}">Quest:</b> ${esc(questSummary(q))}<br><b class="${q.reward.parts.length ? "all" : "none"}">${esc(rewardLine(q))}</b>`;
    }
  }

  add() {
    this.draft.components.push({ ...BLANK });
    this.cards();
    this.preview();
    const li = this.root.querySelector(".aug-fab-cards").lastElementChild;
    const panel = this.root.querySelector(".aug-chg-panel");
    panel.scrollTop = panel.scrollHeight;
    li.querySelector('[name="name"]').focus({ preventScroll: true });
    li.querySelector('[name="name"]').select();
  }

  async copy() {
    try { await navigator.clipboard.writeText(fabledToMarkdown(this.draft)); ui.notifications.info("Copied. It can be pasted into the importer."); }
    catch (e) { ui.notifications.warn("Your browser didn't allow copying."); }
  }

  async save() {
    const names = this.draft.components.map(c => c.name.trim());
    if (names.some(n => !n)) return ui.notifications.warn("Every Component needs a name.");
    const copies = this.root.querySelector('[name="copies"]')?.checked ? this.copies : [];
    this.draft.components = withIds(this.draft.components.map(c => ({ ...c, name: c.name.trim() })));
    for (const it of [this.item, ...copies]) await it.update(fabledUpdate(this.draft), { augmentsEditor: true });
    this.start = JSON.stringify(this.draft);
    this.preview();
    ui.notifications.info(`${this.item.name} saved${copies.length ? ` on ${copies.length + 1} copies` : ""}.`);
  }

  async close(options = {}) {
    if (!options.force && this.root && JSON.stringify(this.draft) !== this.start) {
      const ok = await foundry.applications.api.DialogV2.confirm({ classes: ["augments-dialog"], window: { title: "Unsaved changes" }, content: "<p>Close without saving your changes?</p>", rejectClose: false });
      if (!ok) return this;
    }
    return super.close(options);
  }
} : null;

export function openFabledEditor(item) {
  if (!FabledEditor) return ui.notifications.warn("Changing a Fabled augment needs Foundry v13 or newer.");
  const open = foundry.applications.instances?.get(idFor(item));
  if (open) return open.bringToFront();
  return new FabledEditor(item).render({ force: true });
}

/** A blank Component in the pasted format, added to the end of the last Fabled in some text. */
export function appendComponent(text) {
  if (!parseAugmentBlocks(text).fabled.length) return null;
  const head = /^##\s+components?\b/im.test(text) ? "" : "\n\n## Components";
  return `${text.trimEnd()}${head}\n\n### New Component\n\n**Quest Type.** General\n\n*Description.*\n\n**Effect.**\n\nThis combat, land six hits. On completion, regain 2d8 HP.\n`;
}
