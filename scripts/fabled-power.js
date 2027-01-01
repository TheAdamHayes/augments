/**
 * What Fabled augments do: a Component's reward, and the Fabled power itself (strikes that repeat in
 * later rounds, raised cubes that lift or move people, party effects).
 * Choices are made in the browser of whoever is choosing; the active GM's browser does the work.
 */
import { MODULE_ID, SOCKET, registerSocketHandler, change, reminderMode, escapeHTML as esc, boldMarkdown } from "./core.js";
import { augmentAbility, durationSeconds } from "./automation.js";
import { tokenOf, docOf, centerOf, measure, distance, hpOf, ownersOf, healActor } from "./triggers.js";
import {
  fabledView, fabledState, activeCombat, members, myCharacters, playerOf, isConscious, isGM, mutate, onProgress,
  registerAction, request, refuse, say, cardHTML, questOf
} from "./fabled.js";
import { isEnemy, isCube, onTurnStart, answerWho } from "./fabled-track.js";
import { chooser, pickOnMap } from "./fabled-choose.js";

const F = MODULE_ID;
const signed = n => (n >= 0 ? `+ ${n}` : `- ${Math.abs(n)}`);
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

/* -------------------------------------------- */
/*  Effects                                     */
/* -------------------------------------------- */

function durationOf(until) {
  if (!until || !Object.keys(until).length) return {};
  return durationSeconds(until);
}

/** Put a labelled effect on someone. part: { label, changes, statuses, until, resist, damage, adv, consume }. */
async function giveEffect(actor, part, { name, img, origin = null, note = "", flags = {} }) {
  const types = part.resist === "all" ? Object.keys(CONFIG.DND5E?.damageTypes ?? {}) : part.resist ?? [];
  const changes = [...(part.changes ?? []).map(([k, t, v]) => change(k, t, v)), ...types.map(t => change("system.traits.dr.value", "add", t))];
  const data = {
    name: `${name}: ${part.label}`, img, transfer: false, disabled: false, origin, changes, statuses: part.statuses ?? [],
    description: note ? `<p>${boldMarkdown(note)}</p>` : "",
    duration: {
      ...durationOf(part.until), startTime: game.time.worldTime,
      combat: game.combat?.id ?? null, startRound: game.combat?.round ?? null, startTurn: game.combat?.turn ?? null
    },
    flags: { [F]: { applied: true, fabled: { ...(part.damage ? { damage: part.damage } : {}), ...(part.adv ? { adv: true } : {}), ...(part.consume ? { consume: part.consume } : {}), ...flags } } }
  };
  const [e] = await actor.createEmbeddedDocuments("ActiveEffect", [data]);
  return e;
}

async function roll(formula, actor = null) {
  const r = new Roll(formula, actor?.getRollData?.() ?? {});
  await r.evaluate();
  return r;
}

/* -------------------------------------------- */
/*  Quest rewards                               */
/* -------------------------------------------- */

const giftLabel = g => (g.g === "healOther" ? `Choose who regains ${g.amount} HP` : g.mode === "teleport" ? `Teleport up to ${g.d} feet` : `Move up to ${g.d} feet`);

/** Carry out a grant on one character. Returns card lines, and choices still to be made (gifts). */
async function grant(actor, parts, { name, img, note, unspent = false }) {
  const lines = [], rolls = [], gifts = [];
  for (const p of parts) {
    if (p.g === "temp" || p.g === "heal") {
      const r = await roll(p.f, actor);
      rolls.push(r);
      await healActor(actor, r.total, p.g === "temp" ? "temphp" : "healing");
      lines.push(`${esc(actor.name)} ${p.g === "temp" ? "gains" : "regains"} <b>${r.total}</b> ${p.g === "temp" ? "temporary HP" : "HP"} (${esc(p.f)}).`);
    } else if (p.g === "fx") {
      await giveEffect(actor, p, { name, img, note, flags: { unspent } });
      lines.push(`${esc(actor.name)}: ${esc(p.label)}.`);
    } else if (p.g === "healOther") {
      const r = await roll(p.f, actor);
      rolls.push(r);
      gifts.push({ id: foundry.utils.randomID(8), g: "healOther", amount: r.total, r: p.r, f: p.f });
    } else if (p.g === "move") {
      gifts.push({ id: foundry.utils.randomID(8), g: "move", d: p.d, mode: p.mode, safe: !!p.safe });
    }
  }
  return { lines, rolls, gifts };
}

const giftButtons = (actor, gifts) => (gifts.length ? `<div class="aug-fab-buttons">${gifts.map(g =>
  `<button type="button" data-fab-act="gift" data-actor="${actor.id}" data-gift="${g.id}"><i class="fas ${g.g === "healOther" ? "fa-heart" : g.mode === "teleport" ? "fa-wand-sparkles" : "fa-person-running"}" inert></i> ${esc(giftLabel(g))}</button>`).join("")}</div>` : "");

/** Keep choices on the combat, and open them straight away for the player concerned. */
function offer(actor, gifts) {
  if (!gifts.length) return;
  mutate(({ entry }) => { entry(actor.id)?.gifts.push(...gifts); }).then(() => {
    const user = playerOf(actor);
    for (const g of gifts) {
      if (!user || user.id === game.user.id) openGift(actor.id, g.id);
      else game.socket.emit(SOCKET, { action: "fabledGift", userId: user.id, actorId: actor.id, gift: g.id });
    }
  });
}

async function giveReward(actorId, compId) {
  const actor = game.actors.get(actorId), def = fabledState()?.def;
  const comp = def?.components.find(c => c.id === compId);
  if (!actor || !comp) return;
  const q = questOf(comp);
  const { lines, rolls, gifts } = await grant(actor, q.reward.parts, { name: comp.name, img: def.img, note: q.rewardText, unspent: true });
  if (q.reward.note) lines.push(`<b>To do by hand:</b> ${esc(q.reward.note)}`);
  const body = `${q.rewardText ? `<p class="aug-fab-quote">${esc(q.rewardText)}</p>` : ""}${lines.length ? `<ul class="aug-fab-lines">${lines.map(l => `<li>${l}</li>`).join("")}</ul>` : ""}${giftButtons(actor, gifts)}`;
  await say(cardHTML({ title: `${comp.name} complete`, sub: `${actor.name}'s quest for ${def.name}`, img: def.img, body }), { always: true, actor, rolls });
  offer(actor, gifts);
}

registerSocketHandler("fabledGift", msg => { if (msg.userId === game.user.id) setTimeout(() => openGift(msg.actorId, msg.gift), 300); });

const giftOf = (actorId, id) => activeCombat()?.flags?.[F]?.fabled?.e?.find(e => e.id === actorId)?.gifts?.find(g => g.id === id) ?? null;

/** In the player's browser: make the choice a reward needs. */
export async function openGift(actorId, id) {
  const actor = game.actors.get(actorId), g = giftOf(actorId, id);
  if (!actor?.isOwner) return;
  if (!g) return ui.notifications.info("That reward has already been used, or the combat is over.");
  const me = docOf(tokenOf(actor));
  if (g.g === "healOther") {
    const options = members().map(a => {
      const t = docOf(tokenOf(a)), far = a === actor ? 0 : distance(me, t), hp = hpOf(a);
      return { id: a.id, label: a.name, img: a.img, hint: `${hp?.value ?? "?"} / ${hp?.max ?? "?"} HP${Number.isFinite(far) && a !== actor ? `, ${Math.round(far)} ft away` : ""}`, disabled: !!me && !!g.r && far > g.r + 0.1 };
    });
    const pick = await chooser({ kicker: "Component reward", title: `Who regains ${g.amount} HP?`, sub: g.r ? `Someone within ${g.r} feet of ${actor.name}` : "", options });
    if (pick) request("claim", { actorId, gift: id, target: pick[0] });
    return;
  }
  if (!me) return ui.notifications.warn(`${actor.name} has no token on the map to move.`);
  const spot = await pickOnMap({ token: me, range: g.d, count: 1, footprint: me, open: true, walls: g.mode !== "teleport", sight: g.mode === "teleport",
    label: `${g.mode === "teleport" ? "Teleport" : "Move"} ${actor.name} up to ${g.d} feet: click an open space` });
  if (spot?.length) request("claim", { actorId, gift: id, x: spot[0].x, y: spot[0].y });
}

registerAction("claim", async ({ actorId, gift, target, x, y }, user) => {
  const actor = game.actors.get(actorId), g = giftOf(actorId, gift);
  if (!actor?.testUserPermission(user, "OWNER") && !user.isGM) refuse("That isn't your reward.");
  if (!g) refuse("That reward has already been used.");
  const me = docOf(tokenOf(actor));
  const def = fabledState().def;
  const comp = def.components.find(c => c.id === fabledState().picks?.[actorId]);
  if (g.g === "healOther") {
    const who = members().find(a => a.id === target);
    if (!who) refuse("Choose someone in the party.");
    if (g.r && me && who !== actor && distance(me, tokenOf(who)) > g.r + 0.1) refuse(`${who.name} is more than ${g.r} feet away.`);
    await dropGift(actorId, gift);
    await healActor(who, g.amount, "healing");
    return say(cardHTML({ title: comp?.name ?? def.name, img: def.img, sub: `${actor.name}'s reward`, body: `<p>${esc(who.name)} regains <b>${g.amount}</b> HP (${esc(g.f)}).</p>` }), { always: true, actor });
  }
  if (!me) refuse(`${actor.name} has no token on the map.`);
  const size = me.parent.grid.size;
  const to = { x: x + (me.width * size) / 2, y: y + (me.height * size) / 2 };
  if (measure(centerOf(me), to, me.parent.grid) > g.d + 0.1) refuse(`That's more than ${g.d} feet away.`);
  await dropGift(actorId, gift);
  await place(me, { x, y }, g.mode === "teleport" ? "blink" : "walk");
});
const dropGift = (actorId, id) => mutate(({ entry }) => { const e = entry(actorId); if (e) e.gifts = e.gifts.filter(g => g.id !== id); });

/** Move a token, ignoring walls and movement costs. The quest trackers don't count these moves. */
async function place(doc, pos, action = "displace") {
  const known = CONFIG.Token?.movement?.actions?.[action] ? action : undefined;
  const opts = { augmentsFabled: true };
  try {
    if (typeof doc.move === "function") {
      const ok = await doc.move({ ...pos, ...(known ? { action: known } : {}) }, { autoRotate: false, showRuler: false, constrainOptions: { ignoreWalls: true, ignoreCost: true }, ...opts });
      const src = doc._source ?? doc;
      if (ok !== false && ["x", "y", "elevation"].every(k => pos[k] === undefined || Math.abs(src[k] - pos[k]) < 1)) return;
    }
  } catch (err) { console.warn(`${F} | move() failed, setting the position instead`, err); }
  await doc.update(pos, { ...opts, teleport: true });
}

/* -------------------------------------------- */
/*  Releasing the power (the player's side)     */
/* -------------------------------------------- */

export async function releaseFlow() {
  const v = fabledView();
  if (!v?.live) return ui.notifications.info("The Fabled power can only be released in combat.");
  if (v.used) return ui.notifications.warn(`${v.def.name} has already been used this combat.`);
  if (!v.ready) return ui.notifications.info("Every Component's quest has to be finished first.");
  if (!game.users.activeGM) return ui.notifications.warn("A GM needs to be online for that.");
  const mine = myCharacters().filter(isConscious);
  if (!mine.length) return ui.notifications.warn("Only a conscious party member can release it.");
  const { power, def } = v;
  // The selected token's character if it's one of yours, else your own. The GM says who when it isn't clear.
  const held = canvas?.tokens?.controlled?.map(t => t.actor?.id) ?? [];
  let actor = mine.find(a => held.includes(a.id)) ?? (game.user.isGM && mine.length > 1 ? null : mine[0]);
  if (!actor) {
    const who = await chooser({ kicker: def.name, title: "Who releases it?", sub: "It uses their save DC and position", options: mine.map(a => ({ id: a.id, label: a.name, img: a.img, hint: `Save DC ${saveDC(a)}` })) });
    if (!who) return;
    actor = mine.find(a => a.id === who[0]);
  }
  const ok = await chooser({ kicker: "Fabled power", title: "Activate this ability?", sub: def.effect, img: def.img, confirm: `Release ${def.name}`,
    note: `${actor.name} releases it${power.cost ? ` as ${/^[aeiou]/.test(power.cost) ? "an" : "a"} ${power.cost}` : ""}. Once per combat for the whole party.` });
  if (!ok) return;
  const me = docOf(tokenOf(actor));
  const payload = [];
  for (const step of power.steps) {
    if (!me) return ui.notifications.warn(`${actor.name} needs a token on the map first.`);
    if (step.k === "raise") {
      const spots = await pickOnMap({ token: me, range: step.r, count: step.max, feet: step.size, overlap: false,
        label: `Place up to ${step.max} ${step.size}-foot ${step.noun}s${step.r ? ` within ${step.r} feet` : ""}` });
      if (!spots?.length) return ui.notifications.info("Cancelled. The power hasn't been used.");
      let aside = [];
      if (step.lift && step.aside) {
        const on = spots.flatMap(s => occupants(me.parent, s, step.size)).filter(t => t.isOwner || !t.hidden);
        if (on.length) {
          const up = await chooser({ kicker: def.name, title: "Who is lifted on top?", sub: "Anyone not ticked is moved safely aside", min: 0, max: on.length, confirm: "Continue",
            picked: on.map(t => t.id), options: on.map(t => ({ id: t.id, label: t.name, img: t.texture?.src, hint: isEnemy(me, t) ? "Enemy" : "Ally" })) });
          if (!up) return ui.notifications.info("Cancelled. The power hasn't been used.");
          aside = on.map(t => t.id).filter(id => !up.includes(id));
        }
      }
      payload.push({ spots, aside });
    } else if (step.pick === "some") {
      const targets = await chooseTargets(me, step, def, step.n);
      if (!targets) return ui.notifications.info("Cancelled. The power hasn't been used.");
      payload.push({ targets });
    } else payload.push({});
  }
  request("release", { actorId: actor.id, payload });
}

/** Living enemies in range that this user can see. */
function enemiesNear(me, r) {
  return [...(me?.parent?.tokens ?? [])].filter(t => isEnemy(me, t) && (game.user.isGM || !t.hidden) && hpOf(t.actor)?.value > 0)
    .map(t => ({ t, d: distance(me, t) })).filter(x => !r || x.d <= r + 0.1).sort((a, b) => a.d - b.d);
}
async function chooseTargets(me, step, def, n, title = null) {
  const list = enemiesNear(me, step.r);
  if (!list.length) { ui.notifications.warn(`No enemy within ${step.r ?? "range"} feet.`); return null; }
  const aimed = new Set([...(game.user.targets ?? [])].map(t => t.id));
  return chooser({ kicker: def.name, title: title ?? (n > 1 ? `Choose up to ${n} enemies` : "Choose an enemy"), sub: step.r ? `Within ${step.r} feet` : "", max: n,
    confirm: n > 1 ? "Strike" : null, picked: list.filter(x => aimed.has(x.t.id)).slice(0, n).map(x => x.t.id),
    options: list.map(({ t, d }) => ({ id: t.id, label: t.name, img: t.texture?.src, hint: `${Math.round(d)} ft away` })) });
}

/** The releaser's augment save DC: 8 + proficiency + augment ability modifier. */
export function saveDC(actor) {
  const a = augmentAbility();
  const key = a === "spellcasting" ? actor.system?.attributes?.spellcasting || "int" : a;
  return 8 + (Number(actor.system?.attributes?.prof) || 0) + (Number(actor.system?.abilities?.[key]?.mod) || 0);
}

/* -------------------------------------------- */
/*  Asking another player                       */
/* -------------------------------------------- */

const waiting = new Map();
/** Show a chooser to one user and wait for the answer. If they're away or don't answer, the GM gets it. */
async function ask(user, spec, kind = null) {
  const local = () => (kind ? kinds[kind]?.(spec) : chooser(spec));
  if (!user || user.id === game.user.id || !user.active) return local();
  const id = foundry.utils.randomID();
  const got = await new Promise(resolve => {
    const t = setTimeout(() => { waiting.delete(id); resolve("late"); }, 90000);
    waiting.set(id, a => { clearTimeout(t); resolve(a); });
    game.socket.emit(SOCKET, { action: "fabledAsk", userId: user.id, id, spec, kind });
  });
  if (got !== "late" && got) return got;
  if (got === "late") ui.notifications.info(`${user.name} didn't answer in time, so it's your choice.`);
  return local();
}
const kinds = {};
registerSocketHandler("fabledAsk", async msg => {
  if (msg.userId !== game.user.id) return;
  const answer = await (msg.kind ? kinds[msg.kind]?.(msg.spec) : chooser(msg.spec));
  game.socket.emit(SOCKET, { action: "fabledAnswer", id: msg.id, answer: answer ?? null });
});
registerSocketHandler("fabledAnswer", msg => { const fn = waiting.get(msg.id); if (fn) { waiting.delete(msg.id); fn(msg.answer); } });

/* -------------------------------------------- */
/*  Releasing the power (the GM's side)         */
/* -------------------------------------------- */

registerAction("release", async ({ actorId, payload }, user) => {
  const v = fabledView();
  const actor = game.actors.get(actorId);
  if (!v?.live || !v.ready) refuse("The Fabled power isn't ready.");
  if (v.used) refuse(`${v.def.name} has already been used this combat.`);
  if (!actor || !members().includes(actor) || !(user.isGM || actor.testUserPermission(user, "OWNER"))) refuse("Choose one of your own characters.");
  if (!isConscious(actor)) refuse("Only a conscious party member can release it.");
  await mutate(({ flag }) => { flag.used = { by: actor.name, actorId, round: v.combat.round }; });
  // Not awaited: it may wait for someone to choose, and other requests shouldn't wait with it.
  runPower(actor, payload ?? [], user).catch(err => { console.error(err); ui.notifications.error(`${v.def.name}: ${err.message}`); });
});

async function runPower(actor, payload, user) {
  const { def, power, combat } = fabledView();
  const me = docOf(tokenOf(actor));
  const ctx = { actor, me, user, def, dc: saveDC(actor) };
  const sections = [], rolls = [], undo = [];
  for (const [i, step] of power.steps.entries()) {
    const choice = payload[i] ?? {};
    const out = step.k === "raise" ? await raise(step, choice, ctx)
      : await strike(step, step.pick === "all" ? enemiesNear(me, step.r).map(x => x.t) : (choice.targets ?? []).map(id => me.parent.tokens.get(id)).filter(Boolean), ctx);
    sections.push(out.html); rolls.push(...out.rolls); undo.push(...out.undo);
    if (step.repeat) {
      const now = combat.combatant;
      await mutate(({ flag }) => flag.sched.push({
        id: foundry.utils.randomID(8), step: i, left: step.repeat, round: combat.round + 1, who: now?.id ?? null, init: Number(now?.initiative ?? 0),
        actorId: actor.id, userId: user.id, dc: ctx.dc, scene: me.parent.id, targets: choice.targets ?? [], n: 2, of: step.repeat + 1
      }));
      sections.push(`<p class="aug-fab-next">It strikes again at this point in the next ${step.repeat > 1 ? `${step.repeat} rounds` : "round"}.</p>`);
    }
  }
  sections.push(await partyEffects(power, def, rolls));
  await postResult(`${actor.name} releases ${def.name}`, def, sections, rolls, undo);
}

/** Give the party what the power grants them. */
async function partyEffects(power, def, rolls) {
  const lines = [];
  for (const p of power.party) {
    for (const a of members()) {
      if (!p.parts.length) { await giveEffect(a, { label: "party effect", until: p.lasts }, { name: def.name, img: def.img, note: p.note, flags: { power: true, withCubes: power.steps.some(s => s.k === "raise") } }); continue; }
      const parts = p.parts.map(x => (x.g === "fx" && p.lasts && !Object.keys(x.until ?? {}).length ? { ...x, until: p.lasts } : x));
      const got = await grant(a, parts, { name: def.name, img: def.img, note: p.note });
      lines.push(...got.lines); rolls.push(...got.rolls);
      if (got.gifts.length) { offer(a, got.gifts); lines.push(giftButtons(a, got.gifts)); }
    }
    if (!p.parts.length) lines.push(esc(p.note));
  }
  const html = lines.length ? `<ul class="aug-fab-lines">${lines.map(l => `<li>${l}</li>`).join("")}</ul>` : "";
  const mode = reminderMode();
  if (power.notes.length && mode === "gm") await say(cardHTML({ title: def.name, sub: "Rules to remember", img: def.img, body: `<ul class="aug-fab-lines">${power.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` }), { key: "notes" });
  const notes = power.notes.length && mode !== "off" && mode !== "gm" ? `<div class="aug-chat-section">Remember</div><ul class="aug-fab-lines">${power.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : "";
  return html + notes;
}

async function postResult(sub, def, sections, rolls, undo) {
  const body = sections.filter(Boolean).join("") + (undo.length ? `<div class="aug-fab-buttons gm-only"><button type="button" data-fab-act="undo"><i class="fas fa-rotate-left" inert></i> Undo damage and effects</button></div>` : "");
  await say(cardHTML({ title: def.name, sub, img: def.img, body }), { always: true, rolls, flags: undo.length ? { undo } : {} });
}

/** Everyone's done: offer the power, or start it if nobody has to set it off. */
async function onReady() {
  const v = fabledView();
  if (!v) return;
  if (v.power.release) {
    return say(cardHTML({ title: `${v.def.name} is ready`, sub: "Every Component's quest is complete", img: v.def.img,
      body: `<p class="aug-fab-quote">${boldMarkdown(v.def.effect)}</p><div class="aug-fab-buttons"><button type="button" class="aug-fab-go" data-fab-act="release"><i class="fas fa-burst" inert></i> Release ${esc(v.def.name)}</button></div>` }), { always: true });
  }
  mutate(({ flag }) => { flag.used = { by: "", auto: true, round: v.combat.round }; });
  const rolls = [];
  const html = await partyEffects(v.power, v.def, rolls);
  return postResult("Every quest is complete, so its effect begins", v.def, [`<p class="aug-fab-quote">${boldMarkdown(v.def.effect)}</p>`, html], rolls, []);
}

/* -------------------------------------------- */
/*  Damage, saves and what a failure does       */
/* -------------------------------------------- */

async function rollSave(target, ability, dc, name = target.name) {
  let total = null;
  try {
    const rolls = await target.rollSavingThrow?.({ ability, target: dc }, { configure: false }, { create: false });
    total = [rolls].flat()[0]?.total ?? null;
  } catch (err) { console.warn(`${F} | Save roll`, err); }
  if (total === null) total = (await roll(`1d20 ${signed(Number(target.system?.abilities?.[ability]?.mod) || 0)}`)).total;
  let saved = total >= dc, note = "";
  const legres = target.system?.resources?.legres;
  if (!saved && Number(legres?.value) > 0) {
    const use = await chooser({ kicker: "Legendary Resistance", title: `${name} failed (${total} against DC ${dc}). Succeed instead?`, sub: `${legres.value} of ${legres.max} left`, img: target.img, confirm: "Use Legendary Resistance", cancel: "Let it fail" });
    if (use) {
      saved = true;
      note = ", Legendary Resistance";
      await target.update("spent" in legres ? { "system.resources.legres.spent": Number(legres.spent) + 1 } : { "system.resources.legres.value": legres.value - 1 });
    }
  }
  return { total, saved, note };
}

/** Roll once, then save, damage and failure effects for each creature. */
async function harm(h, tokens, { actor, def, dc, user }) {
  const rolls = [], undo = [], lines = [], failed = [];
  const dmg = h.dmg ? await roll(h.dmg.f) : null;
  if (dmg) rolls.push(dmg);
  for (const t of tokens) {
    const target = t.actor;
    if (!target) continue;
    const before = hpOf(target);
    const save = h.save ? await rollSave(target, h.save, dc, t.name) : { saved: false, total: null, note: "" };
    const mult = save.saved ? (h.half ? 0.5 : 0) : 1;
    const rec = { uuid: target.uuid, hp: before ? { value: before.value, temp: before.temp } : null, effects: [] };
    let took = null;
    if (dmg && mult) {
      await target.applyDamage([{ value: dmg.total, type: h.dmg.type }], { multiplier: mult });
      const now = hpOf(target);
      took = before && now ? before.value + before.temp - now.value - now.temp : Math.floor(dmg.total * mult);
    }
    const did = [];
    if (!save.saved) {
      failed.push(t);
      const list = [...h.fail];
      if (h.choose?.length) { const c = await chooseDebuff(h.choose, t, { def, user }); if (c) list.push(c); }
      for (const d of list) {
        if (d.textOnly) { did.push(d.label); continue; }
        const e = await giveEffect(target, d, { name: def.name, img: def.img, origin: actor?.uuid ?? null, flags: { power: true } });
        if (e) rec.effects.push(e.uuid);
        did.push(d.label);
      }
    }
    undo.push(rec);
    lines.push(`<li><b>${esc(t.name)}</b>${h.save ? ` <span class="aug-fab-${save.saved ? "ok" : "bad"}">${save.saved ? "saved" : "failed"} (${save.total}${esc(save.note)})</span>` : ""}${took !== null ? `, ${took} damage` : ""}${did.length ? `, ${esc(did.join(", "))}` : ""}${hpOf(target)?.value <= 0 ? ", down" : ""}</li>`);
  }
  const head = [dmg ? `${dmg.total} ${h.dmg.type} (${h.dmg.f})` : "", h.save ? `${CONFIG.DND5E?.abilities?.[h.save]?.label ?? h.save} save DC ${dc}` : ""].filter(Boolean).join(", ");
  return { html: `<div class="aug-chat-section">${esc(head)}</div><ul class="aug-fab-lines">${lines.join("") || "<li>Nobody was hit.</li>"}</ul>`, rolls, undo, failed };
}

/** "On a failure, choose one effect": whoever released it picks. */
async function chooseDebuff(list, token, { def, user }) {
  const resists = [...(token.actor?.system?.traits?.dr?.value ?? [])];
  const options = list.map((d, i) => ({ id: String(i), label: d.label, hint: d.pickResist ? (resists.length ? resists.map(cap).join(", ") : "It has no resistances") : "", disabled: d.pickResist && !resists.length, icon: d.pickResist ? "fa-shield-halved" : /speed/i.test(d.label) ? "fa-shoe-prints" : "fa-shield" }));
  const pick = await ask(user, { kicker: def.name, title: `${token.name} failed its save. Choose one effect`, img: token.texture?.src, options, cancel: null });
  const d = list[Number(pick?.[0])];
  if (!d?.pickResist) return d ?? null;
  let type = resists[0];
  if (resists.length > 1) type = (await ask(user, { kicker: def.name, title: "Suppress which resistance?", options: resists.map(r => ({ id: r, label: cap(r) })), cancel: null }))?.[0] ?? type;
  return { label: `Resistance to ${type} suppressed`, changes: [["system.traits.dr.value", "add", `-${type}`]], until: d.until };
}

async function strike(step, tokens, ctx) { return harm(step.harm, tokens, ctx); }

/* -------------------------------------------- */
/*  Strikes in later rounds                     */
/* -------------------------------------------- */

kinds.target = async ({ actorId, step, def, title }) => chooseTargets(docOf(tokenOf(game.actors.get(actorId))), step, def, 1, title);

async function runSchedule(combat) {
  const list = combat.flags?.[F]?.fabled?.sched ?? [];
  const { round, combatant } = combat;
  const due = list.filter(s => round > s.round || (round === s.round && (combatant?.id === s.who
    || (!combat.combatants.get(s.who) && Number(combatant?.initiative ?? 0) <= s.init))));
  for (const s of due) {
    const v = fabledView();
    const step = v?.power.steps[s.step], actor = game.actors.get(s.actorId);
    if (!step || !actor) continue;
    const scene = game.scenes.get(s.scene), user = game.users.get(s.userId);
    let targets = s.targets.map(id => scene?.tokens.get(id)).filter(t => t && hpOf(t.actor)?.value > 0);
    const lost = s.targets.length - targets.length;
    const me = docOf(tokenOf(actor));
    // Book the next strike first, so nothing can make this one happen twice.
    await mutate(({ flag }) => {
      const x = flag.sched.find(y => y.id === s.id);
      if (!x) return;
      x.left -= 1; x.round = round + 1; x.n += 1;
      if (x.left <= 0) flag.sched = flag.sched.filter(y => y !== x);
    });
    if (lost && step.retarget && me && enemiesNear(me, step.r).length) {
      for (let i = 0; i < lost; i++) {
        const pick = await ask(user, { actorId: actor.id, step: { r: step.r }, def: { name: v.def.name }, title: `Strike ${s.n} of ${s.of}: the last target is gone. Choose a new one` }, "target");
        const t = pick?.[0] && scene.tokens.get(pick[0]);
        if (t && !targets.includes(t)) targets.push(t);
      }
    }
    await mutate(({ flag }) => { const x = flag.sched.find(y => y.id === s.id); if (x) x.targets = targets.map(t => t.id); });
    if (!targets.length) { await say(cardHTML({ title: v.def.name, sub: `Strike ${s.n} of ${s.of}`, img: v.def.img, body: "<p>No target left for this strike.</p>" }), { always: true }); continue; }
    const out = await strike(step, targets, { actor, me, user, def: v.def, dc: s.dc });
    await postResult(`Strike ${s.n} of ${s.of}`, v.def, [out.html], out.rolls, out.undo);
  }
}

/* -------------------------------------------- */
/*  Raised cubes                                */
/* -------------------------------------------- */

const SIZES = [[20, "grg"], [15, "huge"], [10, "lg"], [0, "med"]];
const squares = (scene, feet) => feet / (scene.grid.distance || 5);
const rectOf = (scene, s, feet) => ({ x: s.x, y: s.y, w: squares(scene, feet) * scene.grid.size });
const overlaps = (doc, r, size) => doc.x < r.x + r.w - 1 && doc.x + doc.width * size > r.x + 1 && doc.y < r.y + r.w - 1 && doc.y + doc.height * size > r.y + 1;

/** Creatures standing on the ground a cube rises from. */
export function occupants(scene, spot, feet) {
  const r = rectOf(scene, spot, feet);
  return [...scene.tokens].filter(t => t.actor && !isCube(t) && overlaps(t, r, scene.grid.size) && (Number(t.elevation) || 0) < feet);
}

async function cubeActor(step) {
  const key = `${step.noun}|${step.size}|${step.ac}|${step.hp}`;
  const old = game.actors.find(a => a.flags?.[F]?.cubeKey === key);
  if (old) return old;
  let folder = game.folders.find(f => f.type === "Actor" && f.name === "Augments");
  folder ??= await Folder.create({ name: "Augments", type: "Actor", color: "#4a2a5a" });
  const img = `modules/${F}/styles/cube.svg`;
  const name = step.noun.replace(/\b\w/g, c => c.toUpperCase());
  return (Actor.implementation ?? Actor).create({
    name, type: "npc", img, folder: folder.id,
    system: {
      attributes: { ac: { calc: "flat", flat: step.ac }, hp: { value: step.hp, max: step.hp, formula: "" } },
      traits: { size: SIZES.find(([f]) => step.size >= f)[1] }, details: { type: { value: "construct" }, cr: 0 }
    },
    prototypeToken: { name, actorLink: false, disposition: 0, displayBars: 40, displayName: 30, bar1: { attribute: "attributes.hp" }, texture: { src: img } },
    flags: { [F]: { cubeKey: key } }
  });
}

async function raise(step, { spots = [], aside = [] }, ctx) {
  const scene = ctx.me.parent, grid = scene.grid.size;
  const list = spots.slice(0, step.max).filter(s => !step.r || measure(centerOf(ctx.me), mid(scene, s, step.size), scene.grid) - step.size / 2 <= step.r + 0.1);
  const seated = list.map(s => occupants(scene, s, step.size));
  const everyone = [...new Set(seated.flat())];
  const foes = everyone.filter(t => isEnemy(ctx.me, t));
  const out = step.harm && foes.length ? await harm(step.harm, foes, ctx) : { html: "", rolls: [], undo: [] };
  const base = await cubeActor(step);
  const combat = activeCombat();
  const minutes = step.lasts.units === "round" ? step.lasts.value / 10 : step.lasts.units === "hour" ? step.lasts.value * 60 : step.lasts.value;
  const until = { time: game.time.worldTime + minutes * 60, combat: combat?.id ?? null, round: (combat?.round ?? 0) + Math.round(minutes * 10), turn: combat?.turn ?? 0 };
  const w = squares(scene, step.size);
  const proto = (await base.getTokenDocument({ hidden: false })).toObject();
  delete proto._id;
  const ground = Number(ctx.me.elevation) || 0;
  const made = await scene.createEmbeddedDocuments("Token", list.map(s => ({ ...proto, x: s.x, y: s.y, width: w, height: w, elevation: Math.min(0, ground), sort: -100,
    flags: { ...(proto.flags ?? {}), [F]: { ...(proto.flags?.[F] ?? {}), cube: { size: step.size, pass: step.pass, until, by: ctx.def.name } } } })));
  const lines = [];
  const moved = new Set();
  for (const [i, cube] of made.entries()) {
    for (const t of seated[i]) {
      if (moved.has(t.id)) continue;
      moved.add(t.id);
      if (step.lift && !aside.includes(t.id)) {
        await lift(t, cube, step.size);
        lines.push(`${esc(t.name)} is lifted on top (${step.size} feet up).`);
      } else {
        const spot = openSpace(t, scene);
        if (spot) { await place(t, spot); lines.push(`${esc(t.name)} is moved aside.`); } else lines.push(`${esc(t.name)}: no open space nearby, move it aside by hand.`);
      }
    }
  }
  const html = `<p>${made.length} ${esc(step.noun)}${made.length === 1 ? "" : "s"} raised: AC ${step.ac}, ${step.hp} HP each, for ${step.lasts.value} ${step.lasts.units}${step.lasts.value === 1 ? "" : "s"}.</p>${out.html}${lines.length ? `<div class="aug-chat-section">Occupants</div><ul class="aug-fab-lines">${lines.map(l => `<li>${l}</li>`).join("")}</ul>` : ""}`;
  return { html, rolls: out.rolls, undo: out.undo };
}
const mid = (scene, s, feet) => { const r = rectOf(scene, s, feet); return { x: r.x + r.w / 2, y: r.y + r.w / 2 }; };
const top = cube => (Number(cube.elevation) || 0) + (cube.flags?.[F]?.cube?.size ?? 0);

/** Stand a token on a cube. Its marker stops dnd5e treating it as falling. */
async function lift(token, cube, feet) {
  const grid = token.parent.grid.size, r = { x: cube.x, y: cube.y, w: cube.width * grid };
  const fit = (v, lo, len, size) => (size >= len ? lo + (len - size) / 2 : Math.min(Math.max(v, lo), lo + len - size));
  await giveEffect(token.actor, { label: `On the ${cube.name}`, changes: [["system.traits.ci.value", "add", "falling"]] },
    { name: cube.flags[F].cube.by, img: cube.texture?.src, flags: { onCube: cube.id, token: token.id, up: feet } });
  await place(token, { x: fit(token.x, r.x, r.w, token.width * grid), y: fit(token.y, r.y, r.w, token.height * grid), elevation: top(cube) });
}

const markerOf = token => token.actor?.effects?.find(e => e.flags?.[F]?.fabled?.onCube && e.flags[F].fabled.token === token.id) ?? null;
const riders = (scene, cubeId) => [...scene.tokens].filter(t => markerOf(t)?.flags[F].fabled.onCube === cubeId);

/** Nearest space around the cubes where this token fits. */
function openSpace(token, scene) {
  const size = scene.grid.size, w = token.width, h = token.height;
  const others = [...scene.tokens].filter(t => t !== token && !t.hidden);
  const { sceneX: sx = 0, sceneY: sy = 0, sceneWidth: sw = 1e9, sceneHeight: sh = 1e9 } = scene.dimensions ?? {};
  const free = (x, y) => x >= sx && y >= sy && x + w * size <= sx + sw && y + h * size <= sy + sh
    && !others.some(t => t.x < x + w * size - 1 && t.x + t.width * size > x + 1 && t.y < y + h * size - 1 && t.y + t.height * size > y + 1);
  const from = centerOf(token);
  const clear = (x, y) => {
    try { return !CONFIG.Canvas.polygonBackends.move.testCollision(from, { x: x + (w * size) / 2, y: y + (h * size) / 2 }, { type: "move", mode: "any" }); } catch (e) { return true; }
  };
  let fallback = null;
  for (let ring = 1; ring <= 8; ring++) {
    const spots = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) if (Math.max(Math.abs(i), Math.abs(j)) === ring) spots.push({ x: token.x + i * size, y: token.y + j * size, d: Math.hypot(i, j) });
    for (const s of spots.sort((a, b) => a.d - b.d)) {
      if (!free(s.x, s.y)) continue;
      if (scene !== canvas?.scene || clear(s.x, s.y)) return { x: s.x, y: s.y };
      fallback ??= { x: s.x, y: s.y };
    }
  }
  return fallback;
}

/** Bring everyone on a cube down. fall: it was destroyed under them, so they drop. */
async function empty(cube, { fall = false, scene = cube.parent } = {}) {
  for (const t of riders(scene, cube.id)) {
    const marker = markerOf(t), ground = Number(cube.elevation) || 0, feet = cube.flags?.[F]?.cube?.size ?? 0;
    if (!fall) { await place(t, { elevation: ground }); await marker?.delete(); continue; }
    await marker?.delete();
    // dnd5e 6 can drop it itself (damage card, Prone when the damage is applied).
    try { await t.updateFalling?.(); await t.plummet?.(); } catch (e) { console.warn(`${F} | falling`, e); }
    if ((Number(t._source?.elevation ?? t.elevation) || 0) > ground) {
      await place(t, { elevation: ground });
      const dice = Math.floor(feet / 10);
      if (dice) await say(cardHTML({ title: `${t.name} falls ${feet} feet`, sub: `The ${cube.name} was destroyed`, img: cube.texture?.src, body: `<p>It takes ${dice}d6 bludgeoning damage and lands Prone.</p>` }), { always: true });
    }
  }
}

const allCubes = () => (game.scenes?.contents ?? []).flatMap(s => [...s.tokens].filter(isCube));
export async function removeCubes(list = allCubes()) {
  for (const c of list) { await empty(c); await c.delete(); }
  await endPartyEffect();
}
/** The last cube is gone: so is "members can walk through the cubes". */
async function endPartyEffect() {
  if (allCubes().length) return;
  for (const a of game.actors) {
    const ids = a.type === "character" ? a.effects.filter(e => e.flags?.[F]?.fabled?.withCubes).map(e => e.id) : [];
    if (ids.length) await a.deleteEmbeddedDocuments("ActiveEffect", ids).catch(() => null);
  }
}

async function sweepCubes() {
  if (!isGM()) return;
  const c = activeCombat();
  const over = allCubes().filter(t => {
    const u = t.flags[F].cube.until;
    if (!u) return false;
    if (c && c.id === u.combat) return c.round > u.round || (c.round === u.round && c.turn >= u.turn);
    return game.time.worldTime >= u.time;
  });
  if (!over.length) return;
  const name = over[0].flags[F].cube.by, noun = over[0].name;
  await removeCubes(over);
  await say(cardHTML({ title: name, sub: `The ${noun}${over.length > 1 ? "s sink" : " sinks"} back into the ground` }), { key: "cubes" });
}

/** A cube at 0 hit points breaks. */
const broken = new Set();
async function onCubeHurt(actor) {
  const token = actor.token;
  if (!isGM() || !token || !isCube(token) || (hpOf(actor)?.value ?? 1) > 0 || broken.has(token.id)) return;
  broken.add(token.id);
  await empty(token, { fall: true });
  await token.delete();
  await endPartyEffect();
  await say(cardHTML({ title: `${token.name} destroyed`, sub: token.flags[F].cube.by, img: token.texture?.src }), { key: "cubeDown" });
}

/** Someone on a cube walked: onto the next cube is fine, off the edge is a drop. */
async function onRiderMove(doc, changes, options) {
  if (!isGM() || options?.augmentsFabled || !("x" in changes || "y" in changes)) return;
  const marker = markerOf(doc);
  if (!marker) return;
  const size = doc.parent.grid.size, p = centerOf(doc);
  const under = [...doc.parent.tokens].filter(isCube).find(c => p.x >= c.x && p.x <= c.x + c.width * size && p.y >= c.y && p.y <= c.y + c.height * size);
  if (under) { if (under.id !== marker.flags[F].fabled.onCube) await marker.update({ [`flags.${F}.fabled.onCube`]: under.id }); return; }
  await marker.delete();
  await say(cardHTML({ title: `${doc.name} stepped off the cube`, sub: `${marker.flags[F].fabled.up} feet up`, body: "<p>Lower its token if it climbed or jumped down. Flying creatures can stay where they are.</p>" }),
    { always: true, whisper: game.users.filter(u => u.isGM).map(u => u.id) });
}

/** Party members walk through the cubes; everyone else is blocked by them. */
function cubeBlocking(gridSpace, token, options, found) {
  const scene = canvas?.scene;
  if (!scene || !found || typeof found.add !== "function") return;
  const friend = isPartyToken(token.document);
  const cubes = [...scene.tokens].filter(t => isCube(t) && t.id !== token.id);
  if (!cubes.length) return;
  const at = canvas.grid.getTopLeftPoint(gridSpace), size = scene.grid.size;
  const up = (gridSpace.k ?? 0) * scene.grid.distance;
  for (const c of cubes) {
    const inside = at.x >= c.x - 1 && at.x < c.x + c.width * size - 1 && at.y >= c.y - 1 && at.y < c.y + c.height * size - 1;
    if (!inside || up >= top(c) || up < (Number(c.elevation) || 0)) { if (c.object) found.delete(c.object); continue; }
    if (friend && c.flags[F].cube.pass) found.delete(c.object);
    else if (c.object) found.add(c.object);
  }
}
const isPartyToken = doc => doc?.actor?.type === "character" && doc.actor.hasPlayerOwner;

/* -------------------------------------------- */
/*  Card buttons and the end of combat          */
/* -------------------------------------------- */

export function bindFabledCard(message, html) {
  const root = html instanceof HTMLElement ? html : html?.[0];
  const card = root?.querySelector?.(".aug-fab-card");
  if (!card || card.dataset.fabBound) return;
  card.dataset.fabBound = "1";
  if (!game.user.isGM) card.querySelectorAll(".gm-only").forEach(el => el.remove());
  for (const btn of card.querySelectorAll("[data-fab-act]")) {
    const d = btn.dataset;
    if (d.fabAct === "gift" && !game.actors.get(d.actor)?.isOwner) { btn.disabled = true; continue; }
    btn.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      if (d.fabAct === "release") return releaseFlow();
      if (d.fabAct === "gift") return openGift(d.actor, d.gift);
      if (d.fabAct === "struck") answerWho(d.actor, d.hit === "1", d.by);
      if (d.fabAct === "struck" || d.fabAct === "dismiss") return message.delete();
      if (d.fabAct === "cubes") { await removeCubes(); return message.delete(); }
      if (d.fabAct === "undo") return undoResult(message, btn);
    });
  }
}

async function undoResult(message, btn) {
  const list = message.flags?.[F]?.undo ?? [];
  btn.disabled = true;
  for (const u of list) {
    const actor = await fromUuid(u.uuid).catch(() => null);
    if (!actor) continue;
    if (u.hp) await actor.update({ "system.attributes.hp.value": u.hp.value, "system.attributes.hp.temp": u.hp.temp }, { augmentsFabled: true });
    for (const id of u.effects) await (await fromUuid(id).catch(() => null))?.delete?.();
  }
  await message.update({ [`flags.${F}.undo`]: [], content: message.content.replace(/<div class="aug-fab-buttons gm-only">[\s\S]*?<\/div>/, '<p class="aug-fab-next">Undone by the GM.</p>') });
}

/** Combat over: unspent rewards go, and the GM is offered a clean-up for cubes still standing. */
async function onCombatOver(combat) {
  if (!isGM()) return;
  const ids = (combat.flags?.[F]?.fabled?.e ?? []).map(e => e.id);
  for (const id of ids) {
    const actor = game.actors.get(id);
    const dead = actor?.effects.filter(e => e.flags?.[F]?.fabled?.unspent).map(e => e.id) ?? [];
    if (dead.length) await actor.deleteEmbeddedDocuments("ActiveEffect", dead).catch(() => null);
  }
  const cubes = allCubes();
  if (cubes.length) await say(cardHTML({ title: "Combat over", sub: `${cubes.length} ${cubes[0].name}${cubes.length > 1 ? "s are" : " is"} still standing`, img: cubes[0].texture?.src,
    body: '<p>They go by themselves when their time is up.</p><div class="aug-fab-buttons"><button type="button" data-fab-act="cubes">Remove them now</button></div>' }),
  { always: true, whisper: game.users.filter(u => u.isGM).map(u => u.id) });
}

export function registerFabledPower() {
  onProgress({ reward: giveReward, ready: onReady });
  onTurnStart(runSchedule);
  onTurnStart(() => sweepCubes());
  Hooks.on("updateWorldTime", () => sweepCubes());
  Hooks.on("updateActor", actor => onCubeHurt(actor));
  Hooks.on("updateToken", onRiderMove);
  Hooks.on("deleteToken", (doc, options) => { if (isGM() && isCube(doc) && riders(doc.parent, doc.id).length) empty(doc); });
  Hooks.on("deleteCombat", onCombatOver);
  Hooks.on("renderChatMessageHTML", bindFabledCard);
  Hooks.on("renderChatMessage", bindFabledCard);
  Hooks.on("dnd5e.determineOccupiedGridSpaceBlocking", cubeBlocking);
  Hooks.on("dnd5e.determineOccupiedGridSpaceDifficult", (space, token, options, found) => {
    if (!found || !isPartyToken(token.document)) return;
    for (const t of [...found]) if (isCube(t) && t.document.flags[F].cube.pass) found.delete(t);
  });
}

export const _test = { raise, harm, runSchedule, openSpace, cubeBlocking, sweepCubes, riders, markerOf, giveEffect, grant };
