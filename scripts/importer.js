import {
  MODULE_ID, AUGMENT_PROPERTY, RARITIES, normalizeRarity, isAugment, equippedBy, addBanner,
  boldMarkdown, stripMarkdown, describeAugmentHTML, historyWith, getEffectText, effectKey, escapeHTML as esc
} from "./core.js";
import { analyzeEffect, automationData, applyAutomation, planAutomation } from "./automation.js";
import { isProtected, confirmProtected } from "./review.js";
import { parseAugmentBlocks, groupFabledRows } from "./fabled-read.js";
import { fabledFlags, fabledSystem, fabledUpdate, fabledSummaryHTML, appendComponent } from "./fabled-edit.js";
import { DEFAULT_ICON, buildIconIndex, createIconPicker } from "./icons.js";

/**
 * Accepts rows pasted from a spreadsheet, a doc or a Notion Markdown export, with or without headers:
 *   Name | Rarity | Physical Description | Effect | Unlock Mechanism
 * - Markdown tables: only "|" rows are read, so headings, prose and notes are ignored.
 * - Tab-separated (spreadsheets): only rows with tabs are read.
 * - Otherwise columns split on runs of 2+ spaces, and a row needs a recognised rarity.
 * The rarity column is found by looking for a rarity word, so a name split across cells is rejoined.
 * A heading above a table ("## Masonmites") is kept as the augment's family.
 * If a name appears more than once, the last copy wins (later sections are usually newer).
 */
export function parseRows(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const hasPipes = lines.some(l => /^\s*\|.*\|/.test(l));
  const hasTabs = !hasPipes && lines.some(l => l.includes("\t"));
  const byName = new Map();
  let duplicates = 0;
  let family = "";

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      family = stripMarkdown(heading[1]).replace(/\s+(?:augments|modules)$/i, "").trim();
      continue;
    }
    let cells;
    if (hasPipes) {
      if (!line.startsWith("|")) continue;
      cells = line.split("|");
    } else if (hasTabs) {
      if (!line.includes("\t")) continue;
      cells = line.split("\t");
    } else cells = line.split(/\s{2,}/);
    cells = cells.map(c => c.trim().replace(/^"(.*)"$/s, "$1").trim());
    while (cells.length && cells[0] === "") cells.shift();
    while (cells.length && cells[cells.length - 1] === "") cells.pop();
    if (!cells.length || cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
    if (/^(?:module|name|augment)s?$/i.test(stripMarkdown(cells[0])) && /rarity|tier/i.test(stripMarkdown(cells[1] ?? ""))) continue;

    const rarityIndex = cells.findIndex((c, i) => i > 0 && i < 4 && (normalizeRarity(stripMarkdown(c)) || /^component(?:\s*\(?(?:mark|general)\)?)?$/i.test(stripMarkdown(c))));
    if (!hasPipes && !hasTabs && rarityIndex < 1) continue; // plain text: only rows with a rarity
    let name, tier, physical, effect, unlock;
    if (rarityIndex > 0) {
      name = cells.slice(0, rarityIndex).join(" ");
      tier = cells[rarityIndex];
      [physical = "", effect = "", unlock = ""] = cells.slice(rarityIndex + 1);
    } else {
      [name, tier = "", physical = "", effect = "", unlock = ""] = cells;
    }
    name = stripMarkdown(name);
    tier = stripMarkdown(tier);
    if (!name) continue;
    const key = name.toLowerCase();
    if (byName.has(key)) {
      duplicates++;
      byName.delete(key);
    }
    byName.set(key, { name, rarity: normalizeRarity(tier), tierText: tier, physical, effect, unlock, family });
  }
  const rows = [...byName.values()];
  rows.duplicates = duplicates;
  return rows;
}

/**
 * Everything in a paste: ordinary augments ("rows") and Fabled augments with their Components.
 * Takes the "# Name / Augment, Rarity" layout, tables, or both together.
 */
export function readPaste(text) {
  const blocks = parseAugmentBlocks(text);
  const table = parseRows(blocks.rest);
  const all = [...table, ...blocks.rows.map(r => ({ ...r, rarity: normalizeRarity(r.rarity), tierText: r.rarity, family: "" }))];
  const { normal, fabled, orphans } = groupFabledRows(all);
  const byName = new Map([...fabled, ...blocks.fabled].map(f => [nameKey(f.name), f]));
  return { rows: normal, fabled: [...byName.values()], orphans, duplicates: table.duplicates };
}

function describe(row) {
  return describeAugmentHTML({ physical: row.physical, effect: row.effect, rarityLabel: RARITIES[row.rarity]?.label ?? row.tierText, unlock: row.unlock });
}

const nameKey = name => String(name ?? "").trim().toLowerCase();

/**
 * Import or re-import augments, matched by name. Updates the master copy in the folder AND every
 * copy in an actor's inventory. Automation is rebuilt when the effect text changed (or if forced).
 */
export async function importAugments(text, {
  folderName = "Augments", itemType = "feat", updateExisting = true,
  automate = true, rebuildExisting = false, autoIcons = true
} = {}) {
  if (!game.user.isGM) return ui.notifications.warn("Only the GM can import augments.");
  const paste = readPaste(text);
  const rows = paste.rows;
  if (!rows.length && !paste.fabled.length) return ui.notifications.warn("No rows found. Paste rows with the augment name in the first column.");

  let folder = game.folders.find(f => f.type === "Item" && f.name === folderName);
  folder ??= await Folder.create({ name: folderName, type: "Item", color: "#4a2a2a" });

  let picker = null;
  if (autoIcons) {
    ui.notifications.info("Augments: scanning icons, this takes a few seconds the first time.");
    picker = createIconPicker(await buildIconIndex());
  }

  const masters = new Map(game.items.filter(i => i.folder?.id === folder.id).map(i => [nameKey(i.name), i]));
  const copies = new Map();
  for (const actor of game.actors) {
    for (const item of actor.items) {
      if (!isAugment(item)) continue;
      const key = nameKey(item.name);
      if (!copies.has(key)) copies.set(key, []);
      copies.get(key).push(item);
    }
  }

  const toCreate = [];
  const toRebuild = [];
  let updatedMasters = 0, updatedCopies = 0, automatedCount = 0;

  for (const row of rows) {
    const key = nameKey(row.name);
    const description = describe(row);
    const master = masters.get(key);

    if (!master) {
      const img = picker ? picker.pick(row) : DEFAULT_ICON;
      const system = { description: { value: description }, properties: [AUGMENT_PROPERTY] };
      if (itemType === "equipment") Object.assign(system, { type: { value: "trinket" }, equipped: false });
      if (itemType === "feat") system.type = { value: "", subtype: "" };
      const flags = { [MODULE_ID]: { isAugment: true, rarity: row.rarity, physical: row.physical, effect: row.effect, unlock: row.unlock, family: row.family } };
      const _id = foundry.utils.randomID();
      const data = { _id, name: row.name, type: itemType, img, folder: folder.id, system, flags };
      if (automate) {
        const auto = automationData(analyzeEffect(row.effect, { name: row.name, img, seed: _id }), itemType);
        foundry.utils.mergeObject(system, auto.system);
        data.effects = auto.effects;
        flags[MODULE_ID].auto = auto.flag;
        if (auto.flag.summary.length) automatedCount++;
      }
      toCreate.push(data);
    }

    if (!updateExisting) continue;
    for (const item of [...(master ? [master] : []), ...(copies.get(key) ?? [])]) {
      // Compare with the text the augment really has now (its description may have been edited since import).
      const effectChanged = (item.flags?.[MODULE_ID]?.effect ?? "") !== row.effect || effectKey(getEffectText(item)) !== effectKey(row.effect);
      const holder = item.parent ? equippedBy(item) : null;
      const update = {
        name: row.name,
        "system.description.value": holder ? addBanner(description, holder.name) : description,
        [`flags.${MODULE_ID}.rarity`]: row.rarity,
        [`flags.${MODULE_ID}.physical`]: row.physical,
        [`flags.${MODULE_ID}.effect`]: row.effect,
        [`flags.${MODULE_ID}.unlock`]: row.unlock,
        [`flags.${MODULE_ID}.family`]: row.family
      };
      if (effectChanged) update[`flags.${MODULE_ID}.history`] = historyWith(item, { effect: row.effect, physical: row.physical, unlock: row.unlock }, "Re-imported");
      if (picker && (!item.img || item.img === DEFAULT_ICON)) update.img = picker.pick(row);
      await item.update(update, { augmentsEditor: true });
      if (item.parent) updatedCopies++; else updatedMasters++;
      if (automate && item.system?.activities !== undefined && (effectChanged || rebuildExisting)) toRebuild.push(item);
    }
  }

  // Fabled augments: the power and its Components are one item, run from the party's shared socket.
  let fabledNew = 0, fabledChanged = 0;
  for (const f of paste.fabled) {
    const key = nameKey(f.name);
    const master = masters.get(key);
    if (!master) {
      toCreate.push({ _id: foundry.utils.randomID(), name: f.name, type: "feat", folder: folder.id, img: picker ? picker.pick({ ...f, rarity: "fabled" }) : DEFAULT_ICON, system: fabledSystem(f), flags: { [MODULE_ID]: fabledFlags(f) } });
      fabledNew++;
    }
    if (!updateExisting) continue;
    for (const item of [...(master ? [master] : []), ...(copies.get(key) ?? [])]) {
      await item.update({ name: f.name, ...fabledUpdate(f) }, { augmentsEditor: true });
      fabledChanged++;
    }
  }

  if (toCreate.length) await Item.createDocuments(toCreate, { keepId: true, keepEmbeddedIds: true });
  let held = 0;
  if (toRebuild.length) {
    const touched = toRebuild.filter(i => isProtected(i) && !planAutomation(i).unchanged);
    const choice = touched.length ? await confirmProtected(touched, { verb: "rebuild" }) : "all";
    const hold = new Set(choice === "all" ? [] : touched);
    held = hold.size;
    for (const item of toRebuild) if (!hold.has(item)) await applyAutomation(item, null, { quiet: true });
  }

  const parts = [`created ${toCreate.length - fabledNew} (${automatedCount} automated)`, `updated ${updatedMasters} in "${folder.name}"`];
  if (updatedCopies) parts.push(`updated ${updatedCopies} carried by characters`);
  if (toRebuild.length) parts.push(`rebuilt automation on ${toRebuild.length - held}`);
  if (held) parts.push(`left ${held} hand-checked augments' automation alone`);
  if (fabledNew || fabledChanged) parts.push(`${[fabledNew ? `created ${fabledNew}` : "", fabledChanged ? `updated ${fabledChanged}` : ""].filter(Boolean).join(" and ")} Fabled (${paste.fabled.reduce((n, f) => n + f.components.length, 0)} Components)`);
  if (paste.orphans.length) parts.push(`skipped ${paste.orphans.length} Components with no Fabled augment (${paste.orphans.join(", ")})`);
  if (paste.duplicates) parts.push(`${paste.duplicates} repeated names skipped (kept the last copy)`);
  ui.notifications.info(`Augments: ${parts.join(", ")}.`);
}

/** Under the paste box: what was found, and for a Fabled what each Component will count. */
function bindPreview(root) {
  const box = root?.querySelector?.('[name="table"]'), out = root?.querySelector?.(".aug-imp-preview");
  if (!box || !out) return;
  let timer = null;
  const draw = () => {
    const { rows, fabled, orphans } = readPaste(box.value);
    out.hidden = !rows.length && !fabled.length;
    const n = rows.length;
    out.innerHTML = `<p><b>Found:</b> ${[n ? `${n} augment${n === 1 ? "" : "s"}` : "", fabled.length ? `${fabled.length} Fabled` : ""].filter(Boolean).join(" and ")}${orphans.length ? `. Components without a Fabled: ${orphans.map(esc).join(", ")}` : ""}
      ${fabled.length ? '<button type="button" class="aug-imp-add"><i class="fas fa-plus" inert></i> Add a Component</button>' : ""}</p>${fabled.map(fabledSummaryHTML).join("")}`;
    out.querySelector(".aug-imp-add")?.addEventListener("click", event => {
      event.preventDefault();
      const next = appendComponent(box.value);
      if (!next) return ui.notifications.info("Import it first, then use Change augment to add Components.");
      const at = box.value.trimEnd().length;
      box.value = next;
      draw();
      box.focus();
      box.setSelectionRange(next.indexOf("New Component", at), next.indexOf("New Component", at) + 13);
      box.scrollTop = box.scrollHeight;
    });
  };
  box.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 200); });
}

export async function openImporter() {
  if (!game.user.isGM) return ui.notifications.warn("Only the GM can import augments.");
  const content = `
    <p>Paste rows from your augment table: Name, Rarity, Physical Description, Effect, Unlock Mechanism.
    Tabs, pipes or wide spaces between columns all work, and a header row is skipped.
    The “# Name / Augment, Rarity” layout works too, including Fabled augments with their Components.</p>
    <textarea name="table" rows="14" style="width:100%;font-family:monospace;font-size:12px"></textarea>
    <div class="aug-imp-preview" hidden></div>
    <div class="form-group"><label>Folder</label><input type="text" name="folder" value="Augments"></div>
    <div class="form-group"><label>Item type</label>
      <select name="itemType">
        <option value="feat" selected>Feature (recommended: hidden from inventory readers)</option>
        <option value="equipment">Equipment (Trinket)</option>
        <option value="loot">Loot (no automation)</option>
      </select></div>
    <div class="form-group"><label>Automate from effect text</label><input type="checkbox" name="automate" checked></div>
    <div class="form-group"><label>Pick icons automatically</label><input type="checkbox" name="autoIcons" checked></div>
    <div class="form-group"><label>Update existing augments (including copies characters carry)</label><input type="checkbox" name="update" checked></div>
    <div class="form-group"><label>Rebuild automation even if the effect is unchanged</label><input type="checkbox" name="rebuild"></div>`;

  const read = get => ({
    text: get("table").value, folder: get("folder").value, itemType: get("itemType").value,
    automate: get("automate").checked, autoIcons: get("autoIcons").checked,
    update: get("update").checked, rebuild: get("rebuild").checked
  });

  const DialogV2 = foundry.applications?.api?.DialogV2;
  let result;
  if (DialogV2) {
    result = await DialogV2.prompt({ classes: ["augments-dialog"], 
      window: { title: "Import augments", resizable: true },
      position: { width: 680 },
      content,
      rejectClose: false,
      render: (event, dialog) => bindPreview(dialog?.element ?? dialog ?? event?.target?.element),
      ok: { label: "Import", icon: "fas fa-file-import", callback: (event, button) => read(n => button.form.elements[n]) }
    });
  } else {
    result = await Dialog.prompt({
      title: "Import augments", content, rejectClose: false,
      callback: html => {
        const root = html[0] ?? html;
        return read(n => root.querySelector(`[name="${n}"]`));
      }
    });
  }
  if (!result?.text) return;
  return importAugments(result.text, {
    folderName: result.folder?.trim() || "Augments", itemType: result.itemType,
    updateExisting: result.update, automate: result.automate, rebuildExisting: result.rebuild, autoIcons: result.autoIcons
  });
}
