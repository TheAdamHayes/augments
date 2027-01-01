/**
 * Watches the fight for everything a Component's quest can ask for and reports it as plain facts
 * ("Bishop hit token X with a ranged attack"). Runs in the active GM's browser, reading the chat
 * cards dnd5e posts and the changes it makes to tokens, hit points and effects.
 */
import { MODULE_ID, SOCKET, registerSocketHandler, isAugment, gmUserIds, escapeHTML as esc } from "./core.js";
import { tokenOf, docOf, centerOf, measure, distance, disposition, hpOf, ranged } from "./triggers.js";
import { leaves } from "./fabled-read.js";
import { activeCombat, members, fabledState, fabledView, addFact, addPush, mutate, isGM, isConscious, say, cardHTML, questOf } from "./fabled.js";

const F = MODULE_ID;
const IMMOBILE = new Set(["grappled", "paralyzed", "petrified", "restrained", "unconscious"]);
const ACTIONS = { dodge: "dodge", help: "help", dash: "dash", disengage: "disengage", hide: "hide" };

/* -------------------------------------------- */
/*  Who and where                               */
/* -------------------------------------------- */

const on = () => isGM() && !!fabledState() && !!activeCombat();
const memberOf = actor => (actor ? members().find(a => a.id === actor.id && !(actor.token && !actor.token.actorLink)) ?? null : null);
export const isCube = token => !!docOf(token)?.flags?.[F]?.cube;
const side = token => Math.sign(disposition(token));
export const isEnemy = (a, b) => !isCube(b) && side(a) * side(b) < 0;
export const isAlly = (a, b) => !isCube(b) && docOf(a) !== docOf(b) && side(a) === side(b);
const alive = token => { const hp = hpOf(docOf(token)?.actor); return !!hp && hp.value > 0; };

/** Distances from a token to every living creature on one side, nearest first. */
function around(token, test) {
  const doc = docOf(token);
  return [...(doc?.parent?.tokens ?? [])].filter(t => test(doc, t) && !t.hidden && alive(t)).map(t => distance(doc, t)).sort((a, b) => a - b);
}
const nearestEnemy = token => around(token, isEnemy)[0] ?? 999;
const isOwnTurn = actor => activeCombat()?.combatant?.actor?.id === actor.id;
const stamp = () => { const c = activeCombat(); return c ? `${c.round}-${c.turn}` : ""; };

/** What each member last did and to whom, to work out who pushed, toppled or hurt something. */
const acts = new Map();
let seq = 0;
function acted(actor, tokens = [], extra = {}) {
  const now = stamp(), old = acts.get(actor.id);
  const targets = new Set(tokens.map(t => docOf(t)?.id).filter(Boolean));
  if (!extra.fresh && old?.stamp === now) for (const t of old.targets) targets.add(t);
  acts.set(actor.id, { seq: extra.fresh || old?.stamp !== now ? ++seq : old.seq, stamp: now, at: Date.now(), targets, ...(extra.save ? { save: extra.save } : old?.stamp === now ? { save: old.save } : {}) });
}
/** The member behind something that just happened to this token, or null. */
function behind(tokenId) {
  const now = stamp();
  const hits = [...acts.entries()].filter(([, a]) => a.stamp === now && a.targets.has(tokenId)).sort((a, b) => b[1].at - a[1].at);
  if (hits.length) return game.actors.get(hits[0][0]);
  return memberOf(activeCombat()?.combatant?.actor);
}

const report = (actor, fact, when) => addFact(actor.id, { own: isOwnTurn(actor), ...fact }, when);

/* -------------------------------------------- */
/*  Chat cards: uses, attacks, saves            */
/* -------------------------------------------- */

const kindOf = m => (["usage", "attack", "save", "damage"].includes(m.type) ? m.type : m.flags?.dnd5e?.roll?.type ?? m.flags?.dnd5e?.messageType ?? null);
function targetsOf(message) {
  const list = message.system?.targets ?? message.flags?.dnd5e?.targets ?? [];
  return list.map(t => {
    const doc = t.token ? fromUuidSync(t.token, { strict: false }) : null;
    const actor = doc?.actor ?? fromUuidSync(t.actor ?? t.uuid, { strict: false });
    const token = doc ?? tokenOf(actor);
    return token ? { token: docOf(token), ac: t.ac ?? null } : null;
  }).filter(Boolean);
}
const activityOf = m => { try { return m.getAssociatedActivity?.() ?? null; } catch (e) { return null; } };
const actorOf = m => { try { return m.getAssociatedActor?.() ?? null; } catch (e) { return null; } };
const speakerToken = (m, actor) => m.getAssociatedToken?.()?.document ?? m.getAssociatedToken?.() ?? tokenOf(actor);
const isSpell = a => a?.isSpell ?? a?.item?.type === "spell";

function onMessage(message) {
  if (!on()) return;
  const kind = kindOf(message);
  const actor = kind && actorOf(message);
  if (!actor) return;
  try {
    if (kind === "usage") onUsage(message, actor);
    else if (kind === "attack") onAttack(message, actor);
    else if (kind === "save") onSave(message, actor);
    else if (kind === "damage") onDamageRoll(message, actor);
  } catch (err) { console.error(`${F} | Fabled tracking`, err); }
}

function onUsage(message, actor) {
  const who = memberOf(actor);
  if (!who) return;
  const act = activityOf(message);
  const item = act?.item ?? message.getAssociatedItem?.() ?? null;
  const me = docOf(speakerToken(message, actor));
  const tokens = targetsOf(message).map(t => t.token);
  const enemies = me ? tokens.filter(t => isEnemy(me, t)) : [];
  const allies = me ? tokens.filter(t => isAlly(me, t)) : [];
  const hostile = ["attack", "damage", "save"].includes(act?.type);
  const self = act?.range?.units === "self" || act?.target?.affects?.type === "self";
  acted(who, enemies, { fresh: true, save: act?.type === "save" ? act : null });
  const word = String(item?.name ?? "").trim().toLowerCase().match(/^(dodge|help|dash|disengage|hide)\b/)?.[1];
  if (word) report(who, { k: "act", a: ACTIONS[word] });
  const react = (message.system?.activation?.type ?? act?.activation?.type) === "reaction";
  if (react) report(who, { k: "react" });
  report(who, {
    k: "use", t: enemies[0]?.id, sp: isSpell(act), aug: isAugment(item), en: enemies.length, al: allies.length, hostile,
    aff: tokens.length > 0 || self || act?.type === "heal", prot: hostile ? 0 : allies.length, react
  });
}

function onAttack(message, actor) {
  const act = activityOf(message);
  const roll = message.rolls?.[0];
  const who = memberOf(actor);
  const me = docOf(speakerToken(message, actor));
  const hits = targetsOf(message);
  const crit = roll?.isCritical === true, fumble = roll?.isFumble === true;
  const mode = String(message.system?.mode ?? roll?.options?.attackMode ?? "");
  const far = mode.startsWith("thrown") || ranged(act);
  const outcome = ac => (crit ? 1 : fumble ? 0 : ac === null || ac === undefined ? null : roll?.total >= ac ? 1 : 0);
  if (who) {
    acted(who, hits.map(h => h.token));
    spend(who, "attack");
    const base = { k: "attack", crit, m: far ? "ranged" : "melee", sp: isSpell(act), near: me ? nearestEnemy(me) : 999 };
    for (const { token, ac } of hits) {
      if (me && !isEnemy(me, token)) continue;
      report(who, { ...base, t: token.id, hit: outcome(ac), d: me ? distance(me, token) : 999, hi: !!me && (me.elevation ?? 0) > (token.elevation ?? 0) });
    }
    if (!hits.length) {
      report(who, { ...base, hit: null });
      if (cares(who, ["hit", "hits", "damage", "target"])) nudge(message, who);
    }
    return;
  }
  // An enemy's attack on someone in the party.
  if (!me || side(me) >= 0) return;
  const at = hits.map(h => ({ who: memberOf(h.token.actor), token: h.token, hit: outcome(h.ac) })).filter(x => x.who);
  for (const x of at) if (x.hit !== null) struck(x.who, x.hit, me);
  if (!hits.length) askWho(me, roll);
}

function struck(who, hit, attacker) {
  const mine = tokenOf(who);
  report(who, { k: hit ? "hitBy" : "missedBy", t: docOf(attacker)?.id, near: mine ? nearestEnemy(mine) : 999 });
}

/** Does this member's open quest care about any of these? */
function cares(who, kinds) {
  const v = fabledView();
  const s = v?.segs.find(x => x.actor.id === who.id);
  if (!s?.quest || s.done || s.down) return false;
  return kinds.includes(s.quest.metric) || [...leaves(s.quest.base), ...leaves(s.quest.bonus)].some(l => kinds.includes(l.k));
}

/** A member rolled an attack with nothing targeted: tell them why it may not count. */
const nudged = new Map();
function nudge(message, who) {
  const user = message.author ?? message.user;
  if (!user || Date.now() - (nudged.get(user.id) ?? 0) < 20000) return;
  nudged.set(user.id, Date.now());
  const text = `${who.name}: target the enemy before you attack so hits count towards your Component's quest.`;
  if (user.id === game.user.id) ui.notifications.info(text);
  else game.socket.emit(SOCKET, { action: "fabledTell", userId: user.id, text });
}
registerSocketHandler("fabledTell", msg => { if (msg.userId === game.user.id) ui.notifications.info(msg.text); });

/** An enemy attacked with nothing targeted, and someone's quest depends on it: ask the GM who it was. */
function askWho(attacker, roll) {
  const watching = members().filter(a => cares(a, ["missedBy", "hitBy"]) || (fabledView()?.segs.find(s => s.actor.id === a.id)?.quest?.taken && !fabledView().segs.find(s => s.actor.id === a.id).done));
  if (!watching.length) return;
  const rows = members().filter(isConscious).map(a => {
    const ac = Number(a.system?.attributes?.ac?.value) || 0;
    const hit = roll?.isCritical ? true : roll?.isFumble ? false : Number(roll?.total) >= ac;
    return `<button type="button" data-fab-act="struck" data-actor="${a.id}" data-hit="${hit ? 1 : 0}" data-by="${esc(attacker.uuid)}">${esc(a.name)} <em>${hit ? "hit" : "missed"}</em></button>`;
  }).join("");
  const c = activeCombat();
  say(cardHTML({ title: `${attacker.name} attacked. Who was the target?`, sub: "Nothing was targeted, and a Component's quest is counting hits or misses",
    body: `<div class="aug-fab-buttons">${rows}<button type="button" data-fab-act="dismiss">Nobody in the party</button></div>` }),
  { always: true, whisper: gmUserIds(), flags: { when: { round: c.round, turn: c.turn } } });
}
export function answerWho(actorId, hit, attackerUuid) {
  const who = game.actors.get(actorId);
  if (who && on()) struck(who, hit, fromUuidSync(attackerUuid, { strict: false }));
}

function onSave(message, actor) {
  const roll = message.rolls?.[0];
  const type = message.system?.type ?? message.flags?.dnd5e?.roll?.type;
  if (type === "death" || !roll) return;
  const who = memberOf(actor);
  let dc = Number(roll.options?.target);
  if (who) {
    if (type !== "concentration" && !(dc > 0)) return;
    if (roll.total >= (dc > 0 ? dc : 10)) report(who, { k: type === "concentration" ? "conc" : "saveOk" });
    return;
  }
  const token = docOf(speakerToken(message, actor));
  if (!token || type === "concentration") return;
  // Whose effect was it? The card it was rolled from, else the last save someone in the party called for.
  let act = activityOf(message);
  let source = memberOf(act?.item?.actor) ?? (message.getOriginatingMessage?.() !== message ? memberOf(actorOf(message.getOriginatingMessage?.())) : null);
  if (!source) {
    const ability = message.system?.ability ?? message.flags?.dnd5e?.roll?.ability;
    const recent = [...acts.entries()].filter(([, a]) => a.save && Date.now() - a.at < 180000 && (!ability || !a.save.save?.ability?.size || a.save.save.ability.has(ability))).sort((a, b) => b[1].at - a[1].at)[0];
    if (!recent) return;
    source = game.actors.get(recent[0]);
    act = recent[1].save;
  }
  if (!source) return;
  const mine = tokenOf(source);
  if (mine && !isEnemy(mine, token)) return;
  if (!(dc > 0)) dc = Number(act?.save?.dc?.value) || 0;
  const fail = dc > 0 && roll.total < dc;
  acted(source, [token]);
  report(source, { k: "save", t: token.id, fail, by: fail ? dc - roll.total : 0, sp: isSpell(act), react: act?.activation?.type === "reaction" });
  // An area spell has no targets when it's cast; the save proves it reached someone.
  if (isSpell(act)) report(source, { k: "use", again: true, t: token.id, sp: true, aug: isAugment(act?.item), en: 1, al: 0, aff: true, hostile: true, prot: 0 });
}

let lastDamage = null;
function onDamageRoll(message, actor) {
  const who = memberOf(actor);
  lastDamage = { id: who?.id ?? null, at: Date.now(), stamp: stamp(), type: message.rolls?.[0]?.options?.type ?? null };
  if (!who) return;
  acted(who, targetsOf(message).map(t => t.token));
  spend(who, "damage");
}

/* -------------------------------------------- */
/*  Damage, healing, dropping to 0              */
/* -------------------------------------------- */

const handled = new Map(); // actor uuid -> time dnd5e told us about this damage
function onApply(actor, amount, options) {
  const msg = options?.originatingMessage ?? options?.origin;
  const data = { uuid: actor.uuid, amount, message: msg?.documentName === "ChatMessage" ? msg.id : null };
  if (isGM()) return applied(data);
  if (actor.isOwner) game.socket.emit(SOCKET, { action: "fabledHurt", ...data });
}
registerSocketHandler("fabledHurt", msg => { if (isGM()) applied(msg); });

function applied({ uuid, amount, message }) {
  handled.set(uuid, Date.now());
  if (!on() || !amount) return;
  const victim = fromUuidSync(uuid, { strict: false });
  const msg = message ? game.messages.get(message) : null;
  const source = msg ? actorOf(msg) : null;
  hurt(victim, amount, source ?? (!msg ? guess(victim) : null), msg?.rolls?.[0]?.options?.type ?? null);
}
/** Damage typed in by hand: the party member who just rolled damage, or whose turn it is. */
function guess(victim) {
  if (lastDamage?.stamp === stamp() && Date.now() - lastDamage.at < 180000) return lastDamage.id ? game.actors.get(lastDamage.id) : null;
  const t = docOf(tokenOf(victim));
  return t ? behind(t.id) : null;
}

const dropped = new Set();
function hurt(victim, amount, source, type) {
  if (!victim) return;
  const token = docOf(tokenOf(victim));
  const target = memberOf(victim), from = memberOf(source);
  if (target && amount > 0) report(target, { k: "hurt", n: amount, near: token ? nearestEnemy(token) : 999 });
  if (!from) return;
  const mine = docOf(tokenOf(from));
  if (amount < 0) { report(from, { k: "heal", n: -amount, t: token?.id }); return; }
  if (!token || !mine || !isEnemy(mine, token)) return;
  acted(from, [token]);
  report(from, { k: "dmg", n: amount, t: token.id, d: distance(mine, token), near: nearestEnemy(mine), type });
  if (hpOf(victim)?.value <= 0 && !dropped.has(victim.uuid)) { dropped.add(victim.uuid); report(from, { k: "kill", t: token.id }); }
}

/** Hit points changed some other way (typed on the sheet, a token bar): count that too. */
function onUpdateActor(actor, changes, options) {
  if (!isGM() || !foundry.utils.hasProperty(changes ?? {}, "system.attributes.hp")) return;
  const now = hpOf(actor), old = options?.[F]?.hp;
  if (now?.value > 0) dropped.delete(actor.uuid);
  if (!now || !old || !activeCombat()) return;
  const lost = old.value + old.temp - now.value - now.temp;
  const who = game.actors.get(actor.id);
  if (lost > 0 && who && !actor.token) spend(who, "hurt");
  if (!lost || !on()) return;
  const before = Date.now();
  setTimeout(() => {
    if (Math.abs((handled.get(actor.uuid) ?? 0) - before) < 1500) return;
    // Temporary hit points wearing off or being granted aren't damage or healing.
    if (old.value === now.value && lost < 0) return;
    hurt(actor, lost, guess(actor), lastDamage?.type ?? null);
  }, 700);
}

/* -------------------------------------------- */
/*  One-use rewards                             */
/* -------------------------------------------- */

/** Rewards like "Advantage on your next attack" go once they've been used. */
function spend(actor, kind) {
  const ids = actor.effects.filter(e => e.flags?.[F]?.fabled?.consume === kind).map(e => e.id);
  if (ids.length) setTimeout(() => actor.deleteEmbeddedDocuments("ActiveEffect", ids.filter(id => actor.effects.has(id))).catch(() => null), 250);
}
const perks = (actor, key) => [...(actor?.effects ?? [])].filter(e => !e.disabled && e.flags?.[F]?.fabled?.[key]);

/** In the roller's browser: Advantage and extra damage from rewards go straight onto the roll. */
function onPreAttack(config) {
  if (!perks(config?.subject?.actor, "adv").length) return;
  for (const r of config.rolls ?? []) (r.options ??= {}).advantage = true;
}
function onPreDamage(config) {
  const act = config?.subject;
  if (!act || act.type === "heal") return;
  for (const e of perks(act.actor, "damage")) config.rolls?.[0]?.parts?.push(String(e.flags[F].fabled.damage));
}

/* -------------------------------------------- */
/*  Conditions and Speed 0                      */
/* -------------------------------------------- */

const roamed = new Map(); // token id -> round it last moved by itself

function onEffect(effect) {
  if (!on()) return;
  const actor = effect.parent?.documentName === "Actor" ? effect.parent : effect.parent?.actor;
  if (!actor || effect.disabled) return;
  const statuses = effect.statuses ?? new Set();
  const who = memberOf(actor);
  if (who) { if (statuses.has("dodging")) report(who, { k: "act", a: "dodge" }); return; }
  const token = docOf(tokenOf(actor));
  if (!token) return;
  let src = null;
  try { const o = effect.origin ? fromUuidSync(effect.origin, { strict: false }) : null; src = memberOf(o?.actor ?? o?.parent?.actor ?? (o?.documentName === "Actor" ? o : o?.item?.actor)); } catch (e) { src = null; }
  src ??= behind(token.id);
  const mine = src && docOf(tokenOf(src));
  if (!mine || !isEnemy(mine, token)) return;
  const prone = statuses.has("prone");
  if (prone) report(src, { k: "prone", t: token.id });
  const changes = effect.system?.changes ?? effect.changes ?? [];
  const stuck = [...statuses].some(s => IMMOBILE.has(s))
    || changes.some(c => /^system\.attributes\.movement\.(?:multiplier|walk|all)$/.test(c.key) && Number(String(c.value).replace(/^\*/, "")) === 0);
  if (stuck) report(src, { k: "speed0", t: token.id, before: roamed.get(token.id) !== activeCombat().round });
  const known = [...statuses].filter(s => CONFIG.DND5E?.conditionTypes?.[s]);
  if (known.length) report(src, { k: "cond", t: token.id });
}

/* -------------------------------------------- */
/*  Movement                                    */
/* -------------------------------------------- */

function onUpdateToken(doc, changes, options, userId) {
  if (!on() || !changes || (!("x" in changes) && !("y" in changes)) || options?.augmentsFabled) return;
  const from = options?.[F]?.from;
  if (!from || isCube(doc)) return;
  const to = centerOf(doc), combat = activeCombat();
  const d = measure(from, to, doc.parent?.grid);
  if (!d) return;
  const who = memberOf(doc.actor);
  if (who) return void report(who, { k: "moved", d: Math.round(d) });
  const ownTurn = combat.combatant?.tokenId === doc.id;
  const shoved = options?.movement?.[doc.id]?.waypoints?.at?.(-1)?.action === "displace" || doc.movement?.passed?.waypoints?.at?.(-1)?.action === "displace";
  const byPlayer = !game.users.get(userId)?.isGM;
  if (ownTurn && !shoved && !byPlayer) { roamed.set(doc.id, combat.round); return; }
  const src = behind(doc.id);
  const mine = src && docOf(tokenOf(src));
  if (!mine || !isEnemy(mine, doc)) return;
  if (!acts.get(src.id) || acts.get(src.id).stamp !== stamp()) acted(src, []);
  addPush(src.id, { group: `${stamp()}-${acts.get(src.id).seq}`, t: doc.id, from, to, measureFn: (a, b) => measure(a, b, doc.parent?.grid) });
}

/* -------------------------------------------- */
/*  Turns                                       */
/* -------------------------------------------- */

const seen = new Set();
const turnHandlers = [];
/** fn(combat) at the start of every turn, in the active GM's browser. */
export const onTurnStart = fn => turnHandlers.push(fn);

function onTurn(combat, prior) {
  if (!isGM() || !combat?.started || combat !== activeCombat()) return;
  const key = `${combat.id}.${combat.round}.${combat.turn}`;
  const back = prior && (prior.round > combat.round || (prior.round === combat.round && (prior.turn ?? -1) > combat.turn));
  if (seen.has(key)) return;
  if (back) { seen.clear(); seen.add(key); return; } // stepped back: don't count that turn as ended
  seen.add(key);
  if (fabledState()) {
    const prev = prior?.combatantId ? combat.combatants.get(prior.combatantId) : null;
    if (prev) endTurn(prev, prior);
    const now = combat.combatant, who = memberOf(now?.actor);
    const token = now?.token ?? (who && docOf(tokenOf(who)));
    mutate(({ entry }) => {
      const e = who && entry(who.id);
      if (e && token) e.at = { ...centerOf(token), s: `${combat.round}-${combat.turn}` };
    });
  }
  for (const fn of turnHandlers) Promise.resolve(fn(combat)).catch(err => console.error(`${F} | Fabled turn`, err));
}

function endTurn(combatant, prior) {
  const who = memberOf(combatant.actor);
  const token = docOf(combatant.token ?? (who && tokenOf(who)));
  if (!who || !token) return;
  const at = activeCombat().flags?.[F]?.fabled?.e?.find(e => e.id === who.id)?.at;
  const from = at?.s === `${prior.round}-${prior.turn}` ? measure(at, centerOf(token), token.parent?.grid) : 999;
  addFact(who.id, { k: "end", own: true, from, en: around(token, isEnemy).slice(0, 8), al: around(token, isAlly).slice(0, 8) }, { round: prior.round, turn: prior.turn });
}

/* -------------------------------------------- */
/*  Setup                                       */
/* -------------------------------------------- */

export function registerFabledTracking() {
  Hooks.on("createChatMessage", onMessage);
  Hooks.on("dnd5e.applyDamage", onApply);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("createActiveEffect", onEffect);
  Hooks.on("updateToken", onUpdateToken);
  Hooks.on("updateCombat", (combat, changes) => {
    if (!changes || (!("turn" in changes) && !("round" in changes))) return;
    const p = combat.previous;
    onTurn(combat, p?.round ? { round: p.round, turn: p.turn, combatantId: p.combatantId } : null);
  });
  Hooks.on("combatTurnChange", (combat, prior) => onTurn(combat, prior?.round ? prior : null));
  Hooks.on("deleteCombat", () => { seen.clear(); acts.clear(); roamed.clear(); dropped.clear(); lastDamage = null; });
  Hooks.on("dnd5e.preRollAttackV2", onPreAttack);
  Hooks.on("dnd5e.preRollDamageV2", onPreDamage);
}

export const _test = { onMessage, onUpdateToken, onEffect, onTurn, applied, acts };
