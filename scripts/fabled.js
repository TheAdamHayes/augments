/**
 * Fabled augments: one shared socket for the whole party, a Component for every player, and the
 * quest progress of the current combat.
 *
 * World setting "fabled": what's in the shared socket, a copy of its text (so players can read it
 * whatever their permissions) and who carries which Component.
 * Combat flag "fabled": everyone's progress. It lives on the combat, so it clears when the combat ends.
 * Only the active GM's browser writes either one; players ask it to through the module socket.
 */
import {
  MODULE_ID, SOCKET, isFabled, getSourceActors, registerSocketHandler, reminderMode, firstToday, gmUserIds, escapeHTML as esc
} from "./core.js";
import { readQuest, readPower, withIds, marksFor, countFor, pushTotal } from "./fabled-read.js";
import { hpOf, ownersOf } from "./triggers.js";

const F = MODULE_ID;
const clone = x => foundry.utils.deepClone(x);
export const isGM = () => game.user === game.users.activeGM;
const warn = msg => ui.notifications.warn(msg);

/* -------------------------------------------- */
/*  The Fabled augment and who takes part       */
/* -------------------------------------------- */

/** A Fabled item's whole text as plain data. */
export function fabledDef(item) {
  const f = item?.flags?.[F] ?? {};
  return {
    name: item.name, img: item.img, physical: f.physical ?? "", activation: f.fabled?.activation ?? "",
    effect: f.effect ?? "", components: withIds(Array.isArray(f.fabled?.components) ? f.fabled.components : [])
  };
}

/** What's in the shared socket: { uuid, def, picks } or null. */
export function fabledState() {
  let s = null;
  try { s = game.settings.get(F, "fabled"); } catch (e) { return null; }
  return s?.uuid && s.def ? s : null;
}

export function fabledLevel() {
  try { return Number(game.settings.get(F, "fabledLevel")) || 14; } catch (e) { return 14; }
}
const levelOf = actor => Number(actor?.system?.details?.level ?? 0);

/** Has this character unlocked the Fabled socket? */
export function hasAccess(actor) {
  return actor?.type === "character" && !actor.flags?.[F]?.bench && levelOf(actor) >= fabledLevel();
}

/** The combat being played, if it has started. */
export function activeCombat() {
  if (game.combat?.started) return game.combat;
  return game.combats?.find?.(c => c.started && c.active) ?? game.combats?.find?.(c => c.started) ?? null;
}

/** Player characters with access in this combat. */
export function members(combat = activeCombat()) {
  const out = new Map();
  for (const c of combat?.combatants ?? []) {
    const a = c.actor && game.actors.get(c.actor.id);
    if (a && a.hasPlayerOwner && hasAccess(a)) out.set(a.id, a);
  }
  return [...out.values()];
}

/** The party outside combat: each player's own character. If none are assigned, every player-owned character. */
export function party() {
  const own = new Map();
  for (const u of game.users) if (!u.isGM && u.character) own.set(u.character.id, u.character);
  const list = own.size ? [...own.values()] : game.actors.filter(a => a.type === "character" && a.hasPlayerOwner);
  return list.filter(hasAccess);
}

/** Who has to carry a Component right now. */
export const participants = () => (activeCombat() ? members() : party());

/** The player who answers for a character: its own player, else an owner who's here, else the GM. */
export function playerOf(actor) {
  return game.users.find(u => u.active && !u.isGM && u.character?.id === actor.id)
    ?? game.users.find(u => u.active && !u.isGM && actor.testUserPermission(u, "OWNER"))
    ?? game.users.activeGM ?? null;
}

/** Characters with access that this user plays (every participant for the GM). */
export function myCharacters() {
  const list = participants();
  if (game.user.isGM) return list;
  const mine = list.filter(a => a.isOwner);
  // Your own character first.
  return mine.sort((a, b) => (b.id === game.user.character?.id) - (a.id === game.user.character?.id));
}

export const canUseSocket = (user = game.user) => user.isGM
  || game.actors.some(a => hasAccess(a) && a.testUserPermission(user, "OWNER"));

export function isConscious(actor) {
  const hp = hpOf(actor);
  return (!hp || hp.value > 0) && !actor.statuses?.has?.("unconscious") && !actor.statuses?.has?.("dead");
}

/* -------------------------------------------- */
/*  Reading the texts (kept)                    */
/* -------------------------------------------- */

const questCache = new Map();
export function questOf(comp) {
  if (!comp) return null;
  const key = `${comp.type}|${comp.effect}`;
  if (!questCache.has(key)) questCache.set(key, readQuest(comp.effect, comp.type));
  return questCache.get(key);
}
let powerCache = { key: "", power: null };
export function powerOf(def) {
  const key = `${def.effect}|${def.activation}`;
  if (powerCache.key !== key) powerCache = { key, power: readPower(def.effect, def.activation) };
  return powerCache.power;
}

/* -------------------------------------------- */
/*  Where everyone stands                       */
/* -------------------------------------------- */

const freshEntry = (id, comp) => ({ id, c: comp, n: 0, done: false, given: false, round: 0, facts: [], marks: {}, caps: {}, push: {}, at: null, gifts: [] });
const freshFlag = uuid => ({ uuid, e: [], used: null, sched: [], told: false });

/** Progress as shown: counted points plus forced movement. */
export const valueOf = (entry, q) => (entry?.n ?? 0) + (q?.metric === "push" ? pushTotal(entry?.push, q.longest) : 0);

/** One line per player with a share in this: their Component, quest and progress. */
function segments(state, flag, actors) {
  const comps = state.def.components;
  const taken = actors.filter(a => comps.some(c => c.id === state.picks?.[a.id])).length;
  return actors.map(actor => {
    const entry = flag?.e?.find(e => e.id === actor.id) ?? null;
    const comp = comps.find(c => c.id === state.picks?.[actor.id]) ?? null;
    // More players than Components: whoever is left over doesn't hold the others up.
    if (!comp && taken >= comps.length) return null;
    const quest = questOf(comp);
    const need = quest?.need ?? 1;
    const live = entry && entry.c === comp?.id ? entry : null;
    const n = Math.max(0, Math.min(need, Math.floor(valueOf(live, quest))));
    return { actor, comp, quest, entry: live, n, need, done: !!live?.done, frac: live?.done ? 1 : n / need, down: !isConscious(actor) };
  }).filter(Boolean);
}

/** Everything the screens need, or null when the shared socket is empty. */
export function fabledView() {
  const state = fabledState();
  if (!state) return null;
  const combat = activeCombat();
  const inFight = !!combat && members(combat).length > 0;
  const raw = inFight ? combat.flags?.[F]?.fabled : null;
  const flag = raw?.uuid === state.uuid ? raw : null;
  const segs = segments(state, flag, inFight ? members(combat) : party());
  const ready = inFight && segs.length > 0 && segs.every(s => s.done);
  return { state, def: state.def, power: powerOf(state.def), combat: inFight ? combat : null, live: inFight, flag, segs, ready, used: flag?.used ?? null };
}

/* -------------------------------------------- */
/*  Chat                                        */
/* -------------------------------------------- */

const Msg = () => ChatMessage.implementation ?? ChatMessage;

/** The module's chat card, in Fabled colours. */
export function cardHTML({ title, sub = "", img = "", body = "", extra = "" }) {
  return `<div class="aug-chat aug-fab-card" ${extra}><header>${img ? `<img src="${esc(img)}" alt="">` : ""}
    <span class="aug-chat-title"><strong>${esc(title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</span>
    <span class="augment-rarity-pill">Fabled</span></header>${body}</div>`;
}

/**
 * Post a card. Plain notes follow the "Augment reminders" setting; anything with a button, a roll or
 * a result on it always comes through (always: true).
 */
export async function say(content, { always = false, key = "", whisper = null, rolls = [], flags = {}, actor = null } = {}) {
  let to = whisper;
  if (!always) {
    const mode = reminderMode();
    if (mode === "off") return null;
    if (mode === "daily" && key && !firstToday(`fabled.${key}`)) return null;
    if (mode === "gm") to = gmUserIds();
  }
  const data = { content, speaker: Msg().getSpeaker(actor ? { actor } : {}), flags: { [F]: { fabledCard: true, ...flags } } };
  if (!actor) data.speaker = { alias: fabledState()?.def?.name ?? "Fabled augment" };
  if (to?.length) data.whisper = to;
  if (rolls.length) data.rolls = rolls;
  return Msg().create(data);
}

/* -------------------------------------------- */
/*  Asking the GM's browser                     */
/* -------------------------------------------- */

const actions = new Map();
/** Something players can ask for. fn(data, user) runs in the active GM's browser; throw to refuse. */
export function registerAction(name, fn) { actions.set(name, fn); }

let gmQueue = Promise.resolve();
async function perform(name, data, user) {
  const fn = actions.get(name);
  if (!fn) return;
  try { await fn(data, user); } catch (err) {
    if (!err.fabled) console.error(err);
    if (user === game.user) warn(err.message);
    else game.socket.emit(SOCKET, { action: "fabledNo", userId: user.id, text: err.message });
  }
}

export function request(name, data = {}) {
  if (isGM()) return (gmQueue = gmQueue.then(() => perform(name, data, game.user)));
  if (!game.users.activeGM) return warn("A GM needs to be online for that.");
  game.socket.emit(SOCKET, { action: "fabledDo", name, data, userId: game.user.id });
}
registerSocketHandler("fabledDo", msg => {
  const user = game.users.get(msg.userId);
  if (isGM() && user) gmQueue = gmQueue.then(() => perform(msg.name, msg.data ?? {}, user));
});
registerSocketHandler("fabledNo", msg => { if (msg.userId === game.user.id) warn(msg.text); });

export function refuse(text) { const e = new Error(text); e.fabled = true; throw e; }
const owns = (actor, user) => user.isGM || actor?.testUserPermission(user, "OWNER");

/* -------------------------------------------- */
/*  The shared socket                           */
/* -------------------------------------------- */

const fighting = () => members().length > 0;
const save = state => game.settings.set(F, "fabled", state ?? {});

/** A GM can still change things mid-combat; progress made so far is cleared. */
async function clearProgress() {
  const combat = activeCombat();
  if (combat?.flags?.[F]?.fabled) await combat.update({ [`flags.${F}.fabled`]: freshFlag(fabledState()?.uuid ?? "") });
}

registerAction("slot", async ({ uuid }, user) => {
  const item = await fromUuid(uuid);
  if (!item || !isFabled(item)) refuse("That isn't a Fabled augment.");
  if (!canUseSocket(user)) refuse(`The Fabled socket opens at level ${fabledLevel()}.`);
  if (!user.isGM && fighting()) refuse("The Fabled augment can't be changed during combat.");
  if (!user.isGM && !(item.parent && getSourceActors().includes(item.parent))) refuse("That augment isn't in the party's pool.");
  const old = fabledState();
  if (old?.uuid === item.uuid) return;
  const def = fabledDef(item);
  if (!def.components.length) refuse(`${item.name} has no Components yet. Add some with Change augment.`);
  await save({ uuid: item.uuid, def, picks: {} });
  await clearProgress();
  await say(cardHTML({ title: def.name, img: def.img, sub: `Placed in the Fabled socket by ${user.character?.name ?? user.name}`,
    body: `<p>${old ? `It replaces ${esc(old.def.name)}. ` : ""}Everyone now chooses a Component.</p>` }), { key: `slot.${item.uuid}` });
});

registerAction("unslot", async (data, user) => {
  const old = fabledState();
  if (!old) return;
  if (!canUseSocket(user)) refuse(`The Fabled socket opens at level ${fabledLevel()}.`);
  if (!user.isGM && fighting()) refuse("The Fabled augment can't be changed during combat.");
  await clearProgress();
  await save(null);
  await say(cardHTML({ title: old.def.name, img: old.def.img, sub: `Taken out of the Fabled socket by ${user.character?.name ?? user.name}` }), { key: `unslot.${old.uuid}` });
});

/** Who else (taking part) already carries this Component? */
export function holderOf(state, compId, except = null) {
  const here = new Set([...party(), ...members()].map(a => a.id));
  const id = Object.entries(state?.picks ?? {}).find(([a, c]) => c === compId && a !== except && here.has(a))?.[0];
  return id ? game.actors.get(id) : null;
}

registerAction("pick", async ({ actorId, comp }, user) => {
  const state = fabledState();
  const actor = game.actors.get(actorId);
  if (!state || !actor) return;
  if (!owns(actor, user)) refuse(`You don't play ${actor.name}.`);
  if (!hasAccess(actor)) refuse(`${actor.name} gets the Fabled socket at level ${fabledLevel()}.`);
  const c = state.def.components.find(x => x.id === comp);
  if (!c) refuse("That Component isn't part of this Fabled augment any more.");
  if (state.picks?.[actorId] === comp) return;
  const had = state.def.components.some(x => x.id === state.picks?.[actorId]);
  // Locked once combat starts. Someone who never chose can still make their first choice.
  if (had && !user.isGM && members().some(a => a.id === actorId)) refuse("Components are locked until the combat ends.");
  const holder = holderOf(state, comp, actorId);
  if (holder) refuse(`${holder.name} already carries ${c.name}.`);
  const picks = Object.fromEntries(Object.entries(state.picks ?? {}).filter(([, v]) => v !== comp));
  picks[actorId] = comp;
  await save({ ...state, picks });
  await mutate(() => {});
});

/** The Fabled item was edited or deleted: keep the shared copy in step. */
async function syncItem(item, gone = false) {
  const state = fabledState();
  if (!isGM() || !state || state.uuid !== item.uuid) return;
  if (gone) { await clearProgress(); return save(null); }
  const def = fabledDef(item);
  if (JSON.stringify(def) === JSON.stringify(state.def)) return;
  const ids = new Set(def.components.map(c => c.id));
  await save({ ...state, def, picks: Object.fromEntries(Object.entries(state.picks ?? {}).filter(([, c]) => ids.has(c))) });
}

/* -------------------------------------------- */
/*  Progress (active GM only)                   */
/* -------------------------------------------- */

const handlers = { reward: null, ready: null };
export function onProgress(fns) { Object.assign(handlers, fns); }

const jobs = [];
let running = null;
/**
 * Change the combat's Fabled progress. fn({ combat, flag, state, entry(actorId), after }) edits a copy;
 * changes made close together are saved as one update. Finished quests and "everyone's done" are
 * worked out after every change.
 */
export function mutate(fn) {
  if (!isGM()) return Promise.resolve();
  jobs.push(fn);
  return (running ??= work().finally(() => { running = null; }));
}
async function work() {
  await null; // let everything from the same moment join this save
  while (jobs.length) {
    const batch = jobs.splice(0);
    const combat = activeCombat(), state = fabledState();
    const actors = combat ? members(combat) : [];
    if (!state || !actors.length) continue;
    const before = combat.flags?.[F]?.fabled;
    const flag = before?.uuid === state.uuid ? clone(before) : freshFlag(state.uuid);
    const after = [];
    // Everyone in the fight has an entry for the Component they carry.
    for (const a of actors) {
      const comp = state.def.components.find(c => c.id === state.picks?.[a.id])?.id;
      const i = flag.e.findIndex(e => e.id === a.id);
      if (!comp) { if (i >= 0) flag.e.splice(i, 1); } else if (i < 0) flag.e.push(freshEntry(a.id, comp));
      else if (flag.e[i].c !== comp) flag.e[i] = freshEntry(a.id, comp);
    }
    const entry = id => flag.e.find(e => e.id === id) ?? null;
    const quest = e => questOf(state.def.components.find(c => c.id === e.c));
    for (const fn of batch) {
      try { fn({ combat, flag, state, entry, quest, after }); } catch (err) { console.error(`${F} | Fabled progress`, err); }
    }
    for (const e of flag.e) {
      const q = quest(e);
      const full = valueOf(e, q) >= q.need;
      if (e.done && !full) e.done = false;
      if (e.done || !full) continue;
      e.done = true;
      if (!e.given) { e.given = true; after.push(() => handlers.reward?.(e.id, e.c)); }
    }
    const segs = segments(state, flag, actors);
    const ready = segs.length > 0 && segs.every(s => s.done);
    if (ready && !flag.told && !flag.used) { flag.told = true; after.push(() => handlers.ready?.()); }
    if (!ready) flag.told = false;
    if (JSON.stringify(flag) !== JSON.stringify(before)) await combat.update({ [`flags.${F}.fabled`]: flag });
    for (const fn of after) { try { await fn(); } catch (err) { console.error(`${F} | Fabled`, err); } }
  }
}

/** Something a member did. Counts it towards their quest (nothing counts while they're down). */
export function addFact(actorId, fact, { round = null, turn = null } = {}) {
  const combat = activeCombat();
  const actor = game.actors.get(actorId);
  if (!combat || !actor || !isConscious(actor)) return;
  const f = { ...fact, round: round ?? combat.round, turn: `${round ?? combat.round}-${turn ?? combat.turn}` };
  return mutate(({ entry, quest }) => {
    const e = entry(actorId);
    if (!e || e.done) return;
    const q = quest(e);
    if (q.type !== "mark") { e.n += countFor(q, f, e.caps); return; }
    if (f.round < e.round) return; // the GM stepped back: this round was already counted
    if (f.round > e.round) { e.round = f.round; e.facts = []; }
    if (f.k === "push") e.facts = e.facts.filter(x => !(x.k === "push" && x.g === f.g && x.t === f.t));
    e.facts.push(f);
    if (e.facts.length > 60) e.facts.shift();
    const key = `r${f.round}`, had = e.marks[key] ?? 0, now = marksFor(q, e.facts);
    if (now > had) { e.n += now - had; e.marks[key] = now; }
  });
}

/** An enemy was moved by a member: distance is measured from where that effect found it. */
export function addPush(actorId, { group, t, from, to, measureFn }) {
  const actor = game.actors.get(actorId);
  if (!actor || !isConscious(actor)) return;
  let d = 0;
  mutate(({ entry, quest }) => {
    const e = entry(actorId);
    if (!e) return;
    const g = (e.push[group] ??= {});
    const rec = (g[t] ??= { x: from.x, y: from.y, d: 0 });
    rec.d = d = Math.round(measureFn({ x: rec.x, y: rec.y }, to));
    if (!e.done && quest(e).type === "mark") setTimeout(() => addFact(actorId, { k: "push", t, d, g: group, own: true }), 0);
  });
}

registerAction("adjust", ({ actorId, d }, user) => {
  const actor = game.actors.get(actorId);
  if (!owns(actor, user)) refuse("That isn't your quest.");
  if (!user.isGM && d > 0 && !isConscious(actor)) refuse(`${actor.name} is down, so the quest can't progress.`);
  return mutate(({ entry, quest }) => {
    const e = entry(actorId);
    if (!e || (e.done && d > 0)) return;
    // Taking away from a finished quest starts from exactly finished, so one press always shows.
    if (e.done) e.n -= valueOf(e, quest(e)) - quest(e).need;
    e.n = Math.max(quest(e).metric === "push" ? -pushTotal(e.push, quest(e).longest) : 0, e.n + d);
  });
});

registerAction("said", ({ actorId, label, n = null }, user) => {
  const actor = game.actors.get(actorId);
  if (!owns(actor, user)) refuse("That isn't your quest.");
  if (!isConscious(actor)) refuse(`${actor.name} is down, so the quest can't progress.`);
  const q = questOf(fabledState()?.def.components.find(c => c.id === fabledState().picks?.[actorId]));
  const b = q?.buttons.find(x => x.label === label);
  if (!b) return;
  if (b.add || b.amount) {
    const add = b.add ?? Math.max(0, Math.min(500, Math.round(Number(n) || 0)));
    return mutate(({ entry }) => { const e = entry(actorId); if (e && !e.done) e.n += add; });
  }
  return addFact(actorId, { k: "said", a: label, own: true });
});

/* -------------------------------------------- */
/*  Setup                                       */
/* -------------------------------------------- */

export function registerFabledState() {
  Hooks.on("updateItem", item => syncItem(item));
  Hooks.on("deleteItem", item => syncItem(item, true));
  Hooks.on("updateCombat", (combat, changes) => {
    if (foundry.utils.hasProperty(changes ?? {}, `flags.${F}.fabled`) || "round" in (changes ?? {})) Hooks.callAll("augments.fabledProgress", combat);
  });
  for (const h of ["deleteCombat", "createCombatant", "deleteCombatant"]) Hooks.on(h, () => Hooks.callAll("augments.fabledProgress", null));
}

export { ownersOf };
