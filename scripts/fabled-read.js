/**
 * Reading Fabled augments. Pure text in, plain data out (no Foundry), so it can be tested in Node.
 *
 *  parseAugmentBlocks  "# Name / Augment, Fabled / ## Components / ### ..." -> { fabled, rows, rest }
 *  readQuest           a Component's effect text -> what to count, how many, and the reward
 *  readPower           the Fabled effect text -> steps the module can run, party effects and notes
 *  marksFor / countFor do this round's facts earn marks / how much does one fact add?
 */

const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };
// Longest first, so "an" isn't read as "a" and "six" isn't cut from "sixteen".
const NUM = `(\\d+|${Object.keys(WORDS).sort((a, b) => b.length - a.length).join("|")})\\b`;
const num = s => (s === undefined || s === null ? null : WORDS[String(s).toLowerCase()] ?? Number(s));
const ABIL = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };
const TYPES = "acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder";
const CONDITIONS = "blinded|charmed|deafened|frightened|grappled|incapacitated|paralyzed|poisoned|prone|restrained|stunned";

/** Bold markers, curly quotes and odd spacing removed. */
export const plain = t => String(t ?? "").replace(/\*+/g, "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ").trim();
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const sentences = t => plain(t).split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
export const slug = s => plain(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "component";

/* -------------------------------------------- */
/*  The pasted format                           */
/* -------------------------------------------- */

const KIND_LINE = /^augment\s*[,·|-]\s*(\w+)$/i;

/**
 * Pull "# Name / Augment, Rarity" blocks out of pasted text. Anything else (tables, loose rows) is
 * handed back in `rest` for the table reader.
 */
export function parseAugmentBlocks(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const rest = [], blocks = [];
  let cur = null;
  const nextText = i => { for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return lines[j].trim(); return ""; };
  for (let i = 0; i < lines.length; i++) {
    const h1 = lines[i].trim().match(/^#\s+(.+)$/);
    if (h1) {
      const kind = plain(nextText(i)).match(KIND_LINE);
      cur = kind ? { name: plain(h1[1]), rarity: kind[1].toLowerCase(), lines: [] } : null;
      if (cur) { blocks.push(cur); continue; }
    }
    if (cur) cur.lines.push(lines[i]); else rest.push(lines[i]);
  }
  const fabled = [], rows = [];
  for (const b of blocks) {
    const at = b.lines.findIndex(l => /^##\s+components?\b/i.test(l.trim()));
    const head = readFields((at < 0 ? b.lines : b.lines.slice(0, at)).filter(l => !KIND_LINE.test(plain(l))));
    const entry = { name: b.name, rarity: b.rarity, physical: head.physical, activation: head.activation ?? "", effect: head.effect ?? "", unlock: head.unlock ?? head["unlock mechanism"] ?? "" };
    if (b.rarity !== "fabled") { rows.push(entry); continue; }
    const comps = [];
    for (const l of at < 0 ? [] : b.lines.slice(at + 1)) {
      const h = l.trim().match(/^###\s+(.+)$/);
      if (h) comps.push({ name: plain(h[1]), lines: [] });
      else comps.at(-1)?.lines.push(l);
    }
    entry.components = withIds(comps.map(c => {
      const f = readFields(c.lines);
      return { name: c.name, type: questType(f["quest type"], f.effect), text: f.physical, effect: f.effect ?? "" };
    }));
    fabled.push(entry);
  }
  return { fabled, rows, rest: rest.join("\n") };
}

const questType = (t, effect) => (/mark/i.test(t ?? "") || (!t && /\bearn \w+ marks\b/i.test(plain(effect))) ? "mark" : "general");

/** Give every Component a steady id made from its name, so picks survive a re-import. */
export function withIds(list) {
  const seen = new Set();
  return list.map(c => {
    let id = c.id || slug(c.name), n = 2;
    while (seen.has(id)) id = `${slug(c.name)}-${n++}`;
    seen.add(id);
    return { id, name: c.name, type: c.type === "mark" ? "mark" : "general", text: c.text ?? "", effect: c.effect ?? "" };
  });
}

/** "*flavour*", "**Label.** text" and text on the lines below a label. */
function readFields(lines) {
  const out = { physical: "" };
  let label = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const l = line.match(/^\*\*([A-Za-z ]{3,24}?)[.:]\*\*\s*(.*)$/) ?? line.match(/^(Activation|Effect|Quest Type|Unlock(?: Mechanism)?)[.:]\s*(.*)$/);
    if (l) {
      label = l[1].trim().toLowerCase();
      out[label] = l[2] ?? "";
      continue;
    }
    if (!label || label === "quest type") {
      // The flavour line sits before the first label, or just after "Quest Type."
      if (!out.physical) out.physical = line.replace(/^\*+|\*+$/g, "").trim();
      continue;
    }
    out[label] = `${out[label]}${out[label] ? (/^[|\-•]/.test(line) ? "\n" : "\n\n") : ""}${line}`;
  }
  return out;
}

/** The same format back out, for copying and for the editor. */
export function fabledToMarkdown(f) {
  const parts = [`# ${f.name}`, "Augment, Fabled", ""];
  if (f.physical) parts.push(`*${f.physical}*`, "");
  if (f.activation) parts.push("**Activation.**", "", f.activation, "");
  parts.push("**Effect.**", "", f.effect ?? "", "", "## Components");
  for (const c of f.components ?? []) {
    parts.push("", `### ${c.name}`, "", `**Quest Type.** ${c.type === "mark" ? "Mark" : "General"}`, "");
    if (c.text) parts.push(`*${c.text}*`, "");
    parts.push("**Effect.**", "", c.effect);
  }
  return parts.join("\n");
}

/**
 * Table rows: a "Component" row belongs to the Fabled named in its description
 * ("The Grand Rendering · Component 1 of 5. Flavour"), or to the Fabled row above it.
 */
export function groupFabledRows(rows) {
  const normal = [], fabled = [], orphans = [];
  const byName = new Map();
  let last = null;
  for (const r of rows) {
    if (r.rarity === "fabled") {
      last = { name: r.name, rarity: "fabled", physical: r.physical ?? "", activation: r.activation ?? "", effect: r.effect ?? "", unlock: r.unlock ?? "", components: [] };
      byName.set(r.name.toLowerCase(), last);
      fabled.push(last);
    } else if (/^component\b/i.test(plain(r.tierText))) {
      const m = plain(r.physical).match(/^(.+?)\s*[·|-]\s*Component \d+ of \d+\.?\s*(.*)$/i);
      const owner = (m && byName.get(m[1].toLowerCase())) ?? last;
      if (!owner) { orphans.push(r.name); continue; }
      owner.components.push({ name: r.name, type: questType(/mark/i.test(r.tierText) ? "mark" : "", r.effect), text: m ? m[2] : r.physical, effect: r.effect });
    } else normal.push(r);
  }
  for (const f of fabled) f.components = withIds(f.components);
  return { normal, fabled, orphans };
}

/* -------------------------------------------- */
/*  Mark conditions                             */
/* -------------------------------------------- */

const ENEMY = "(?:(?:an?|the|that|one|any) )?(?:standing |other )?(?:enemy|creature|foe|target)";
const IT = `(it|them|one|${ENEMY})`;

/** One recognisable thing a player can do. btn: also offer a button (Foundry can't always see it). */
const ATOMS = [
  [/^end your turn within (\d+) feet of where you (?:started|began)(?: it| your turn| that turn)?$/, m => ({ k: "endNearStart", r: +m[1] })],
  [new RegExp(`^end your turn within (\\d+) feet of (?:at least )?${NUM}(?: or more)? (enem(?:y|ies)|all(?:y|ies)|members?)$`), m => ({ k: "endNear", r: +m[1], n: num(m[2]), who: /^enem/.test(m[3]) ? "enemy" : "ally" })],
  [/^end your turn (?:with no enem(?:y|ies) within|more than|at least) (\d+) feet(?: (?:away )?(?:from|of) .+| of you)?$/, m => ({ k: "endFar", r: +m[1] })],
  [new RegExp(`^(?:(?:make|take|use) )?(?:an? |the )?attack(?:ing)?(?: action)?(?: ${ENEMY})?$`), () => ({ k: "attack" })],
  [/^cast(?:ing)? an? (?:\w+ )?spell that affects (?:a|an|one|at least one) (?:creature|enemy|ally)$/, () => ({ k: "spell", affects: true })],
  [/^cast(?:ing)? an? (?:levell?ed |damaging )?spell(?: with a spell slot)?$/, () => ({ k: "spell" })],
  [/^(?:take the )?dodg(?:e|ing)(?: action)?$/, () => ({ k: "act", a: "dodge", label: "Dodged", btn: true })],
  [/^(?:take the )?(dash|disengag|hid)(?:e|ing)?(?: action)?$/, m => { const a = { dash: "dash", disengag: "disengage", hid: "hide" }[m[1]]; return { k: "act", a, label: { dash: "Dashed", disengage: "Disengaged", hide: "Hid" }[a], btn: true }; }],
  [/^(?:aid|help|assist|support)(?:ing)? (?:an?|that|another|one) (?:ally|member)$/, () => ({ k: "aid", label: "Aided an ally", btn: true })],
  [/^(?:stay(?:ing)? in (?:one|the same) space|(?:do not|don't|not) move|remain(?:ing)? still)$/, () => ({ k: "still" })],
  [/^(?:have )?(?:an?|one|any) (?:enemy(?:'s)? )?attack (?:against you )?miss(?:es)?(?: you)?$/, () => ({ k: "missedBy" })],
  [/^(?:are|get|be) hit by (?:an? )?(?:enemy attack|enemy|attack)$|^take a hit$/, () => ({ k: "hitBy" })],
  [/^maintain(?:ing)? concentration (?:through|after taking|when you take|while taking) damage$/, () => ({ k: "conc" })],
  [/^(?:pass|succeed on|make|win) an? concentration (?:save|saving throw|check)$/, () => ({ k: "conc" })],
  [/^(?:pass|succeed on|make) an? (?:save|saving throw)$/, () => ({ k: "saveOk" })],
  [/^(?:land|score) an? critical hit(?: (?:on|against) (.+))?$/, m => ({ k: "hit", crit: true, same: /^(?:it|them|that\b)/.test(m[1] ?? "") })],
  [/^hit(?:ting)?(?: (?:an enemy|a creature|one|it))? with an? (?:(spell|ranged|melee)(?: weapon)?(?: attack)?|attack)(?: from higher ground)?$/, m => ({ k: "hit", ...(m[1] === "spell" ? { sp: true } : m[1] ? { m: m[1] } : {}), ...(/higher ground/.test(m[0]) ? { hi: true } : {}), same: /^hit(?:ting)? it\b/.test(m[0]) })],
  [/^(?:hit(?:ting)?|strike) (?:one|an enemy|it|a creature) (?:in melee|at range)$/, m => ({ k: "hit", m: /melee/.test(m[0]) ? "melee" : "ranged", same: / it /.test(m[0]) })],
  [/^(?:land a hit|hit(?:ting)?(?: (?:an enemy|a creature|one))?)(?: from higher ground)?$/, m => ({ k: "hit", ...(/higher/.test(m[0]) ? { hi: true } : {}) })],
  [new RegExp(`^knock(?:ing)? ${IT} prone$`), m => ({ k: "prone", same: /^(?:it|them)$/.test(m[1]) })],
  [/^(?:reduce|set|drop) (?:an?|the|one) (?:creature|enemy|target)'s speed to 0( before it moves)?$/, m => ({ k: "speed0", before: !!m[1] })],
  [new RegExp(`^(?:force|push|pull|shove|move) ${IT}(?: to move)?(?: at least)?(?: (\\d+) feet)?$`), m => ({ k: "push", n: +(m[2] ?? 1), same: /^(?:it|them)$/.test(m[1]) })],
  [/^(?:target|affect) an enemy with an? (?:attack|spell|augment)(?:(?:,| or|, or)? (?:an? )?(?:attack|spell|augment))*$/, m => ({ k: "target", with: ["attack", "spell", "augment"].filter(w => m[0].includes(w)) })],
  [/^prevent (?:at least )?(\d+) (?:or more )?damage to (?:an?|another|one) (?:ally|member)$/, m => ({ k: "prevent", n: +m[1], label: `Prevented ${m[1]}+ damage to an ally`, btn: true })],
  [new RegExp(`^(?:protect|shield|aid|help) ${NUM}(?: or more)? (?:allies|members) with one effect$`), m => ({ k: "protect", n: num(m[1]), label: `Protected ${m[1]} allies with one effect`, btn: true })],
  [/^(?:reduce (?:an enemy|a creature|one) to 0 (?:hp|hit points)|(?:kill|defeat|drop|slay|down) an? (?:enemy|creature))$/, () => ({ k: "kill" })],
  [/^deal (?:at least )?(?:(\d+) (?:or more )?)?damage(?: to (?:an|one) enemy)?$/, m => ({ k: "dmg", n: +(m[1] ?? 1) })],
  [/^(?:(?:heal|restore (?:hp|hit points) to) an? (?:ally|member|creature)|restore (?:hp|hit points))$/, () => ({ k: "heal" })],
  [/^take (?:at least )?(?:(\d+) )?damage$/, m => ({ k: "hurt", n: +(m[1] ?? 1) })],
  [/^move (?:at least )?(\d+) feet$/, m => ({ k: "moved", n: +m[1] })],
  [/^use (?:your|a) reaction$/, () => ({ k: "react" })],
  [/^(?:force|make) an enemy (?:to )?(?:make|fail) an? (?:save|saving throw)$/, m => ({ k: "save", fail: /fail/.test(m[0]) })],
  [new RegExp(`^(?:inflict|impose|apply) (?:a condition|${CONDITIONS})(?: on (?:an enemy|a creature|it))?$`), () => ({ k: "cond" })]
];

function atom(text) {
  const t = text.toLowerCase().replace(/^(?:(?:you|also|either|then)\s+)+/, "").replace(/[.,;]+$/, "").trim();
  for (const [re, make] of ATOMS) { const m = t.match(re); if (m) return { ...make(m), text: cap(t) }; }
  return null;
}

const manual = t => { const label = cap(t.replace(/^(?:(?:you|also)\s+)+/i, "").trim()); return { k: "manual", label, text: label, btn: true }; };

/** "A or B", "A, B or C", "A and then B", "end your turn there after A, B or C" -> a small tree. */
export function readCondition(text) {
  const t = plain(text).replace(/[.;]+$/, "").replace(/^(?:(?:you|also)\s+)+/i, "").trim();
  const whole = atom(t);
  if (whole) return whole;
  const after = t.match(/^(end your turn .+?) after (.+)$/i);
  if (after) return { all: [readCondition(after[1]), { ...readCondition(after[2]), own: true }] };
  const ands = t.split(/,?\s+and (?:then )?/i);
  if (ands.length > 1) return { all: ands.map(readCondition), seq: /\band then\b/i.test(t) };
  const bits = t.split(/,\s*(?:or\s+)?|\s+or\s+/i).filter(Boolean);
  if (bits.length > 1) {
    const any = [];
    for (let i = 0; i < bits.length;) {
      // Longest run that reads as one thing ("target an enemy with an attack, spell or augment").
      let hit = null, used = 1;
      for (let j = bits.length; j > i && !hit; j--) { hit = atom(bits.slice(i, j).join(" or ")); used = j - i; }
      any.push(hit ?? manual(bits[i]));
      i += hit ? used : 1;
    }
    return { any };
  }
  return manual(t);
}

/** Every leaf of a condition tree. */
export const leaves = c => (!c ? [] : c.all ? c.all.flatMap(leaves) : c.any ? c.any.flatMap(leaves) : [c]);

/** The facts of this round that satisfy one leaf. */
function leafHits(a, facts, own) {
  const ok = f => {
    if (own && !f.own) return false;
    if (f.k === "said") return !!a.label && f.a === a.label;
    switch (a.k) {
      case "attack": return f.k === "attack";
      case "hit": return f.k === "attack" && f.hit === 1 && (!a.crit || !!f.crit) && (!a.sp || !!f.sp) && (!a.m || f.m === a.m) && (!a.hi || !!f.hi);
      case "spell": return f.k === "use" && !!f.sp && (!a.affects || !!f.aff);
      case "act": return f.k === "act" && f.a === a.a;
      case "aid": return (f.k === "act" && f.a === "help") || (f.k === "use" && f.al > 0 && !f.hostile);
      case "protect": return f.k === "use" && (f.prot ?? 0) >= a.n;
      case "target": return (a.with.includes("attack") && f.k === "attack" && !!f.t)
        || (f.k === "use" && f.en > 0 && ((a.with.includes("spell") && !!f.sp) || (a.with.includes("augment") && !!f.aug)));
      case "saveOk": return f.k === "saveOk" || f.k === "conc";
      case "push": return f.k === "push" && f.d >= a.n;
      case "speed0": return f.k === "speed0" && (!a.before || !!f.before);
      case "dmg": case "hurt": return f.k === a.k && f.n >= a.n;
      case "save": return f.k === "save" && (!a.fail || !!f.fail);
      case "endNear": return f.k === "end" && ((a.who === "enemy" ? f.en : f.al) ?? []).filter(d => d <= a.r + 0.1).length >= a.n;
      case "endFar": return f.k === "end" && !(f.en ?? []).some(d => d < a.r);
      case "endNearStart": return f.k === "end" && f.from <= a.r + 0.1;
      case "conc": case "missedBy": case "hitBy": case "prone": case "kill": case "heal": case "react": case "cond": return f.k === a.k;
      default: return false;
    }
  };
  if (a.k === "moved") { const mv = facts.filter(f => f.k === "moved"); return mv.reduce((n, f) => n + f.d, 0) >= a.n ? mv.slice(-1) : []; }
  if (a.k === "still") return facts.some(f => f.k === "moved" && f.d > 0) ? [] : facts.filter(f => f.k === "end");
  return facts.filter(ok);
}

/** The facts that satisfy a condition, or null. */
export function matchCondition(cond, facts, own = false) {
  if (!cond) return null;
  own = own || !!cond.own;
  if (cond.any) {
    const hits = cond.any.map(c => matchCondition(c, facts, own)).filter(Boolean);
    return hits.length ? hits.flat() : null;
  }
  if (cond.all) {
    // "knock an enemy Prone and land a critical hit on it": both on the same creature.
    const same = cond.all.some(c => c.same);
    const pools = same ? [...new Set(facts.map(f => f.t).filter(Boolean))].map(t => facts.filter(f => f.t === t || f.k === "said")) : [facts];
    for (const pool of pools) {
      const got = cond.all.map(c => matchCondition(c, pool, own));
      if (got.some(g => !g)) continue;
      if (cond.seq && got.length === 2) {
        const at = f => facts.indexOf(f);
        if (!got[0].some(x => got[1].some(y => at(y) > at(x)))) continue;
      }
      return got.flat();
    }
    return null;
  }
  const hits = leafHits(cond, facts, own);
  return hits.length ? hits : null;
}

/**
 * Marks earned this round: 0, 1 or 2. A second mark for passing a Concentration save needs its own
 * save when the first mark was also earned by one.
 */
export function marksFor(quest, facts) {
  if (!matchCondition(quest.base, facts)) return 0;
  if (!quest.bonus) return 1;
  const second = matchCondition(quest.bonus, facts);
  if (!second) return 1;
  const conc = facts.filter(f => f.k === "conc");
  if (conc.length === 1 && second.every(f => f === conc[0]) && !matchCondition(quest.base, facts.filter(f => f !== conc[0]))) return 1;
  return 2;
}

/* -------------------------------------------- */
/*  Quests                                      */
/* -------------------------------------------- */

const goalOf = (metric, need, extra = {}) => ({ metric, need, ...extra });
const GOALS = [
  [new RegExp(`\\bland or take a (?:combined |total of )?${NUM} hits\\b`), m => goalOf("hits", num(m[1]), { taken: true })],
  [new RegExp(`\\bland ${NUM} (critical )?(melee |ranged |spell )?hits\\b`), m => goalOf("hits", num(m[1]), { ...(m[2] ? { crit: true } : {}), ...(m[3] ? (m[3].trim() === "spell" ? { sp: true } : { m: m[3].trim() }) : {}) })],
  [new RegExp(`\\btake ${NUM} hits\\b`), m => goalOf("hits", num(m[1]), { taken: true, only: true })],
  [new RegExp(`\\bhit ${NUM} different (?:enemies|creatures)\\b`), m => goalOf("hits", num(m[1]), { different: true })],
  [/\bdeal (\d+) (?:total )?(?:(\w+) )?damage\b/, m => goalOf("damage", +m[1], new RegExp(`^(?:${TYPES})$`).test(m[2] ?? "") ? { dtype: m[2] } : {})],
  [/\btake (\d+) (?:total )?damage\b/, m => goalOf("hurt", +m[1])],
  [/\b(?:restore|heal)(?: a total of)? (\d+) (?:total )?(?:hp|hit points)\b/, m => goalOf("heal", +m[1])],
  [/\bprevent (\d+) (?:total )?damage\b/, m => goalOf("prevent", +m[1], { amount: "Damage prevented" })],
  [new RegExp(`\\b(?:make|force) (?:enemies|an enemy) (?:to )?fail ${NUM} (?:saving throws|saves)\\b`), m => goalOf("saves", num(m[1]), { failOnly: true })],
  [new RegExp(`\\b(?:force|cause) ${NUM} (?:enemy |failed )*(?:saving throws|saves)\\b`), m => goalOf("saves", num(m[1]), /failed/.test(m[0]) ? { failOnly: true } : {})],
  [/\b(?:force|make) enemies (?:to )?move (?:a total of )?(\d+) feet\b|\b(?:push|pull|move) enemies (?:a total of )?(\d+) feet\b/, m => goalOf("push", +(m[1] ?? m[2]), { amount: "Feet moved" })],
  [/\bmove (?:a total of )?(\d+) feet\b/, m => goalOf("moved", +m[1])],
  [new RegExp(`\\bcast ${NUM} (?:\\w+ )?spells\\b`), m => goalOf("spells", num(m[1]))],
  [new RegExp(`\\b(?:reduce|drop|bring|kill|defeat|slay) ${NUM} enemies\\b`), m => goalOf("kills", num(m[1]))],
  [new RegExp(`\\bknock ${NUM} (?:standing )?enemies prone\\b`), m => goalOf("prone", num(m[1]))],
  [new RegExp(`\\b(?:impose|inflict|apply) ${NUM} conditions\\b`), m => goalOf("conds", num(m[1]))],
  [new RegExp(`\\b(?:succeed on|pass) ${NUM} (?:saving throws|saves)\\b`), m => goalOf("savesOk", num(m[1]))],
  [new RegExp(`\\bhave ${NUM} (?:enemy )?attacks miss you\\b`), m => goalOf("missed", num(m[1]))],
  [new RegExp(`\\btarget ${NUM} different enemies\\b`), m => goalOf("targets", num(m[1]))]
];

/** A Component's effect text -> { type, need, base, bonus, metric..., buttons, rewardText, reward, auto }. */
export function readQuest(effect, type = "general") {
  const text = plain(effect);
  const cut = text.search(/\bon completion,?\s/i);
  const quest = (cut < 0 ? text : text.slice(0, cut)).trim();
  const rewardText = cut < 0 ? "" : cap(text.slice(cut).replace(/^on completion,?\s*/i, "").trim());
  const out = { type: "general", need: 1, questText: quest, rewardText, reward: readGrant(rewardText), buttons: [], partial: [] };

  const earn = quest.match(new RegExp(`\\bearn ${NUM} marks\\b`, "i"));
  const base = quest.match(/\bonce per round,?\s+(?:you )?gain (?:1|one|a)(?: mark)? (?:if|when|whenever) (.+?)\.(?=\s|$)/i);
  if ((type === "mark" || earn) && base) {
    const bonus = quest.match(/\bgain (?:1 more|one more|a second|another|an extra|an additional)(?: mark)?(?: that round| this round)?(?: only)? (?:if|when) (.+?)\.(?=\s|$)/i);
    Object.assign(out, { type: "mark", need: earn ? num(earn[1]) : 4, base: readCondition(base[1]), bonus: bonus ? readCondition(bonus[1]) : null });
    const all = [...leaves(out.base), ...leaves(out.bonus)];
    const hand = l => l.k === "manual" || l.k === "prevent";
    for (const l of all) if (l.btn && !out.buttons.some(b => b.label === l.label)) out.buttons.push({ label: l.label, auto: !hand(l) });
    out.partial = all.filter(hand).map(l => l.label);
    out.auto = all.every(hand) ? "none" : out.partial.length ? "some" : "all";
    return out;
  }

  const low = quest.toLowerCase();
  let goal = null;
  for (const [re, make] of GOALS) { const m = low.match(re); if (m) { goal = make(m); break; } }
  if (!goal) {
    const n = low.match(/\b(\d+)\b/);
    return Object.assign(out, { metric: "manual", need: n ? +n[1] : 1, auto: "none", partial: [quest] });
  }
  Object.assign(out, goal);
  let m;
  if ((m = low.match(/\bwhile (?:you are |you're )?within (\d+) feet of an enemy\b/))) out.near = +m[1];
  if ((m = low.match(/\b(?:hits|damage|hit) (?:to|against|on) (?:enemies|creatures|targets) within (\d+) feet(?: of you)?\b/))) out.within = +m[1];
  if ((m = low.match(/\bcounting (?:at most|up to|no more than) (\d+) per (target per turn|target|turn|hit|attack|round)\b/))) out.cap = { n: +m[1], per: m[2] };
  if (/\bcritical hits? counts? (?:twice|double|as two)\b/.test(low)) out.critTwice = true;
  if (/\bfailures? counts? (?:twice|double)\b|\bcount a failure twice\b/.test(low)) {
    out.failTwice = true;
    const by = low.match(/\bmisses the dc by (?:at least )?(\d+)/);
    if (by) out.failBy = +by[1];
    if (/\bspell you cast as a reaction\b/.test(low)) out.failReact = true;
  }
  if ((m = low.match(/\bknocking an? (?:standing )?enemy prone counts as (\d+)/))) out.proneAs = +m[1];
  out.longest = /\bmoves several enemies\b|\bcount the longest\b/.test(low);
  const tw = low.match(/\b(?:a|an|each|any) (hit you intercept[^.]*?) counts? (?:twice|double|as two)\b/);
  if (tw) out.buttons.push({ label: "Intercepted a hit for an ally", add: 2 });
  if (out.amount) out.buttons.push({ label: out.amount, amount: true, auto: out.metric !== "prevent" });
  out.partial = [...(tw ? ["Intercepted a hit for an ally"] : []), ...(out.metric === "prevent" ? ["Damage prevented"] : [])];
  out.auto = out.metric === "prevent" ? "none" : out.partial.length ? "some" : "all";
  return out;
}

/**
 * How much one fact adds to a general quest. caps: a plain object kept with the player's progress
 * (running totals per target and turn). Returns a number (0 = doesn't count).
 */
export function countFor(q, f, caps = {}) {
  const near = !q.near || (f.near ?? Infinity) <= q.near + 0.1;
  switch (q.metric) {
    case "hits": {
      const landed = f.k === "attack" && f.hit === 1 && !q.only;
      const taken = f.k === "hitBy" && q.taken;
      if (!(landed || taken) || !near) return 0;
      if (landed && ((q.within && !(f.d <= q.within + 0.1)) || (q.crit && !f.crit) || (q.m && f.m !== q.m) || (q.sp && !f.sp))) return 0;
      if (q.different) { if (!f.t || caps[`t:${f.t}`]) return 0; caps[`t:${f.t}`] = 1; }
      return q.critTwice && f.crit ? 2 : 1;
    }
    case "targets": {
      if (f.k !== "attack" || !f.t || caps[`t:${f.t}`]) return 0;
      caps[`t:${f.t}`] = 1;
      return 1;
    }
    case "damage": {
      if (f.k !== "dmg" || !near || (q.within && !(f.d <= q.within + 0.1)) || (q.dtype && f.type && f.type !== q.dtype)) return 0;
      if (!q.cap) return f.n;
      const key = { "target per turn": `${f.t}@${f.turn}`, target: f.t, turn: `@${f.turn}`, round: `r${f.round}` }[q.cap.per];
      if (!key) return Math.min(f.n, q.cap.n);
      const had = caps[key] ?? 0, add = Math.max(0, Math.min(f.n, q.cap.n - had));
      caps[key] = had + add;
      return add;
    }
    case "hurt": return f.k === "hurt" && near ? f.n : 0;
    case "heal": return f.k === "heal" ? f.n : 0;
    case "moved": return f.k === "moved" && f.own ? f.d : 0;
    case "saves": {
      if (f.k !== "save" || (q.failOnly && !f.fail)) return 0;
      const twice = q.failTwice && f.fail && ((!q.failBy && !q.failReact) || (q.failBy && f.by >= q.failBy) || (q.failReact && f.sp && f.react));
      return twice ? 2 : 1;
    }
    case "spells": return f.k === "use" && f.sp && !f.again ? 1 : 0;
    case "kills": return f.k === "kill" ? 1 : 0;
    case "conds": return f.k === "cond" ? 1 : 0;
    case "prone": return f.k === "prone" ? 1 : 0;
    case "savesOk": return f.k === "saveOk" || f.k === "conc" ? 1 : 0;
    case "missed": return f.k === "missedBy" ? 1 : 0;
    case "push": return f.k === "prone" && q.proneAs ? q.proneAs : 0; // distance itself is totalled from positions
    default: return 0;
  }
}

/** Feet of forced movement so far: per effect, the furthest any one enemy ended up moving (or all of them). */
export function pushTotal(push = {}, longest = true) {
  return Object.values(push).reduce((n, group) => {
    const ds = Object.values(group).map(x => x.d ?? 0);
    return n + (longest ? Math.max(0, ...ds) : ds.reduce((a, b) => a + b, 0));
  }, 0);
}

/** A short plain-English line: what is counted and what needs a button. */
export function questSummary(q) {
  const unit = { damage: " damage", hurt: " damage taken", heal: " HP restored", push: " feet", moved: " feet", prevent: " damage prevented",
    hits: " hits", saves: " enemy saves", spells: " spells", kills: " enemies down" }[q.metric] ?? "";
  const goal = q.type === "mark" ? `${q.need} marks, up to ${q.bonus ? 2 : 1} a round` : `${q.need}${unit}`;
  const how = q.auto === "all" ? "counted automatically" : q.auto === "none" ? "counted with a button" : `mostly automatic; button for: ${q.partial.join(", ")}`;
  return `${goal}, ${how}`;
}

/* -------------------------------------------- */
/*  Rewards and party buffs                     */
/* -------------------------------------------- */

function untilOf(t) {
  if (/\buntil (?:the )?(?:start of (?:your|their|its) next turn|(?:your|their|its) next turn (?:starts?|begins?))\b/i.test(t)) return { expiry: "targetStart" };
  if (/\buntil (?:the )?(?:end of (?:your|their|its) next turn|(?:your|their|its) next turn ends?)\b/i.test(t)) return { expiry: "targetEnd" };
  if (/\buntil (?:your|their|its) next turn\b/i.test(t)) return { expiry: "targetStart" };
  const m = t.match(/\bfor (\d+|one|a) (round|minute|hour)s?\b/i);
  return m ? { value: num(m[1]), units: m[2].toLowerCase() } : {};
}
const fml = s => s.replace(/\bPB\b/gi, "@prof").replace(/\s+/g, " ").trim();
const DICE = "(\\d+d\\d+(?:\\s*\\+\\s*(?:\\d+|PB))?|\\d+|PB)";

/**
 * "gain 2d8 temporary HP", "regain 2d8 HP", "+2 AC until your next turn starts", "teleport up to 10
 * feet"... -> parts the module can carry out. Anything it can't read stays as `note` text.
 */
export function readGrant(text) {
  const t = plain(text), low = t.toLowerCase(), parts = [];
  if (!t) return { parts, note: "" };
  const until = untilOf(t);
  const fx = (label, changes, extra = {}) => parts.push({ g: "fx", label, changes, until, ...extra });
  const find = re => low.match(re);
  let m;
  if ((m = t.match(new RegExp(`\\b(?:gains?|gets?) ${DICE} (?:temporary|temp) (?:HP|hit points)`, "i")))) parts.push({ g: "temp", f: fml(m[1]) });
  if ((m = t.match(new RegExp(`\\b(?:restores?|heals?|gives?) ${DICE} (?:HP|hit points) to (?:an?|one|another) (?:other )?(?:member|ally|creature)(?: (?:you (?:can )?see )?within (\\d+) feet)?`, "i")))) parts.push({ g: "healOther", f: fml(m[1]), r: m[2] ? +m[2] : null });
  else if ((m = t.match(new RegExp(`\\b(?:regains?|restores?|heals?|recovers?) ${DICE} (?:HP|hit points)`, "i")))) parts.push({ g: "heal", f: fml(m[1]) });
  if ((m = find(/\+(\d+) (?:bonus )?(?:to )?ac\b/) ?? find(/\bac (?:increases|rises) by (\d+)/))) fx(`+${m[1]} AC`, [["system.attributes.ac.bonus", "add", `+${m[1]}`]]);
  const terrain = /\bignores? difficult terrain\b/.test(low);
  const ground = ["system.attributes.movement.ignoredDifficultTerrain", "add", "all"];
  if ((m = find(/\b(\d+) feet of speed\b/) ?? find(/\+(\d+) feet (?:to )?(?:your )?speed\b/) ?? find(/\bspeed increases by (\d+) feet\b/))) {
    fx(`+${m[1]} ft Speed${terrain ? ", ignores difficult terrain" : ""}`, [["system.attributes.movement.bonus", "add", `+${m[1]}`], ...(terrain ? [ground] : [])]);
  } else if (terrain) fx("Ignores difficult terrain", [ground]);
  if (/\bresistance to (?:the )?next (?:instance of )?damage\b/.test(low)) fx("Resistance to the next damage", [], { resist: "all", consume: "hurt" });
  else if ((m = find(new RegExp(`\\bresistance to (all|(?:${TYPES})(?:(?:, and|,| and) (?:${TYPES}))*) damage\\b`)))) fx(`Resistance to ${m[1]} damage`, [], { resist: m[1] === "all" ? "all" : m[1].match(new RegExp(TYPES, "g")) });
  if ((m = find(/\b(?:add|deal) (?:an extra )?(\d+d\d+)(?: extra)? (?:\w+ )?damage (?:to|on|with) your next (?:damage roll|attack|hit)\b/))) fx(`+${m[1]} on your next damage roll`, [], { damage: m[1], consume: "damage" });
  if (/\badvantage on (?:your|the) next attack(?: roll)?\b/.test(low)) fx("Advantage on your next attack", [], { adv: true, consume: "attack" });
  else if (/\badvantage on (?:all )?attack rolls\b/.test(low)) fx("Advantage on attacks", [], { adv: true });
  if ((m = find(/\+(\d*d\d+|\d+) (?:bonus )?(?:to|on) (?:all )?(?:saving throws|saves)\b/))) fx(`+${m[1]} to saves`, [["system.rolls.ability.save.bonus", "add", `+${m[1]}`]]);
  if ((m = find(/\bteleports? (?:up to )?(\d+) feet\b/))) parts.push({ g: "move", d: +m[1], mode: "teleport" });
  else if ((m = find(/\bmoves? (?:up to )?(\d+) feet\b/))) parts.push({ g: "move", d: +m[1], mode: "walk", safe: /without provoking/.test(low) });
  for (const c of low.matchAll(new RegExp(`\\bimmun(?:e|ity) to (?:being |the )?(${CONDITIONS})\\b`, "g"))) fx(`Immune to ${c[1]}`, [["system.traits.ci.value", "add", c[1]]]);
  return { parts, note: parts.length ? "" : t };
}

/* -------------------------------------------- */
/*  The Fabled power                            */
/* -------------------------------------------- */

/** One thing done to an enemy: "set Speed to 0", "reduce AC by 3", "Restrained"... */
export function readDebuff(clause) {
  const t = plain(clause), low = t.toLowerCase(), until = untilOf(t);
  let m;
  const label = cap(t.replace(/\s*\b(?:until|for \d+ (?:round|minute)s?)\b.*$/i, "").replace(/[.,;]+$/, "").trim());
  if (/\bspeed (?:is |to |becomes |of )*(?:0|zero)\b/.test(low)) return { label: "Speed 0", changes: [["system.attributes.movement.multiplier", "override", "0"]], until };
  if ((m = low.match(/\b(?:reduce|lower) (?:its |their )?ac by (\d+)\b/) ?? low.match(/[-−](\d+) ac\b/))) return { label: `−${m[1]} AC`, changes: [["system.attributes.ac.bonus", "add", `-${m[1]}`]], until };
  if (/\bsuppress (?:one|a) (?:damage )?resistance\b/.test(low)) return { label: "Suppress a resistance", changes: [], until, pickResist: true };
  if ((m = low.match(/\bspeed (?:is )?(?:reduced |lowered )?by (\d+)/))) return { label: `−${m[1]} ft Speed`, changes: [["system.attributes.movement.bonus", "add", `-${m[1]}`]], until };
  const conds = [...low.matchAll(new RegExp(`\\b(${CONDITIONS})\\b`, "g"))].map(x => x[1]);
  if (conds.length) return { label: conds.map(cap).join(", "), changes: [], statuses: [...new Set(conds)], until };
  return { label, changes: [], until, textOnly: true };
}

const MINUTE = { value: 1, units: "minute" };

/**
 * The Fabled effect text -> what happens when it's released.
 *  release: a player sets it off. Otherwise it starts by itself once every quest is done.
 */
export function readPower(effect, activation = "") {
  const text = plain(effect), low = text.toLowerCase(), act = plain(activation).toLowerCase();
  const out = { text, steps: [], party: [], notes: [], release: true, cost: "" };
  const used = new Set();
  const list = sentences(text);
  const use = re => { for (const s of list) if (re.test(s)) used.add(s); };

  const dmg = low.match(new RegExp(`(\\d+d\\d+(?:\\s*\\+\\s*\\d+)?) (${TYPES}) damage`));
  const save = low.match(new RegExp(`\\b(${Object.keys(ABIL).join("|")}) (?:save|saving throw)`));
  const range = low.match(/\bwithin (\d+) feet\b/);
  const harm = {
    dmg: dmg ? { f: dmg[1], type: dmg[2] } : null, save: save ? ABIL[save[1]] : null,
    half: /\bhalves\b|\bhalf (?:as much|the damage|damage)\b|\bfor half\b/.test(low), fail: [], choose: null
  };
  if (dmg) use(/\d+d\d+.* damage/i);
  if (save) use(/\b(?:save|saving throw)\b/i);

  // "On a failure, choose one effect for 1 round. Suppress one damage resistance, reduce AC by 3 or set Speed to 0."
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const ch = s.match(/\bchoose one(?: effect| of the following)?\b(.*)$/i);
    if (ch && /\bon a fail/i.test(s)) {
      const until = untilOf(s), inline = /:\s*\S/.test(ch[1]);
      const body = inline ? ch[1].split(":").slice(1).join(":") : list[i + 1] ?? "";
      const opts = body.replace(/\.+$/, "").split(/,\s*(?:or\s+)?|\s+or\s+/i).filter(Boolean).map(readDebuff);
      if (opts.length > 1) {
        harm.choose = opts.map(o => ({ ...o, until: Object.keys(o.until).length ? o.until : until }));
        used.add(s);
        if (!inline) used.add(list[i + 1]);
        continue;
      }
    }
    const f = s.match(/^(?:on a fail(?:ure|ed save)?,?\s+|(?:enemies|creatures|targets|those|each enemy|a creature|an enemy) (?:that|who) fail(?:ed|s)?(?: the save)? (?:(?:have|are|has|is|gains?|becomes?) )?)(.+)$/i);
    if (f && save) { harm.fail.push(readDebuff(f[1])); used.add(s); }
  }

  // "Raise up to six 15-foot stone cubes from ground within 120 feet for 1 minute."
  const raise = text.match(new RegExp(`\\b(?:raise|summon|create|place|conjure|erect|form)s? (?:up to )?${NUM} (\\d+)-foot(?:[- ](?:wide|square|tall|cube))*\\s+((?:\\w+ )?)(cube|block|pillar|column|monolith|statue|obelisk)s?\\b`, "i"));
  if (raise) {
    const s = list.find(x => x.includes(raise[0]));
    used.add(s);
    const lasts = untilOf(s).units ? untilOf(s) : MINUTE;
    const stats = text.match(/\bAC (\d+) and (\d+) (?:HP|hit points)\b/i);
    if (stats) use(/\bAC \d+ and \d+/i);
    const lift = list.find(x => /\blift occupants?\b/i.test(x));
    if (lift) used.add(lift);
    const pass = list.find(x => /\bmembers? can (?:walk|move|pass) through\b/i.test(x));
    if (pass) { used.add(pass); out.party.push({ parts: [], note: pass, lasts }); }
    out.steps.push({
      k: "raise", max: num(raise[1]), size: +raise[2], noun: `${raise[3]}${raise[4]}`.trim().toLowerCase(), r: range ? +range[1] : null, lasts,
      ac: stats ? +stats[1] : 15, hp: stats ? +stats[2] : 30, lift: !!lift, aside: !!lift && /\baside\b/i.test(lift), pass: !!pass,
      harm: harm.dmg || harm.fail.length || harm.choose ? harm : null
    });
  } else if (harm.dmg || harm.fail.length || harm.choose) {
    const one = low.match(new RegExp(`\\bchoose (?:up to )?${NUM} (?:enem(?:y|ies)|creatures?|targets?)`));
    const all = /\b(?:each|every|all) enem(?:y|ies)\b/.test(low);
    if (one) use(/^choose (?:up to )?\w+ (?:enem|creature|target)/i);
    const again = low.match(new RegExp(`\\bsame point in (?:each of )?the next (?:${NUM} )?rounds?\\b`));
    const retarget = list.find(x => /\bchoose a new (?:target|enemy)\b/i.test(x));
    if (retarget) used.add(retarget);
    out.steps.push({ k: "strike", pick: all && !one ? "all" : "some", n: one ? num(one[1]) : 1, r: range ? +range[1] : null, harm, repeat: again ? num(again[1]) ?? 1 : 0, retarget: !!retarget });
  }

  // What the party itself gains: "Members gain +2 AC for 1 minute", "Each member regains 4d8 HP".
  for (const s of list) {
    if (used.has(s) || !/\b(?:members?|the (?:whole )?party|everyone|allies|each of you|you all)\b/i.test(s)) continue;
    const grant = readGrant(s);
    if (grant.parts.length) { out.party.push({ ...grant, note: s, lasts: untilOf(s).units ? untilOf(s) : null }); used.add(s); }
  }
  out.notes = list.filter(s => !used.has(s));

  // Who sets it off. The Activation text wins; without one, a power that needs choices is released by hand.
  if (out.steps.length) out.release = true;
  else if (act) out.release = /\b(?:can|may)\b[^.]*\b(?:release|activate|use|trigger|unleash|cast)\b|\bas an? (?:action|bonus action|reaction)\b/.test(act) && !/\b(?:automatically|by itself)\b/.test(act);
  else out.release = /\bas an? (?:action|bonus action|reaction)\b|\bchoose\b/.test(low);
  const cost = `${act} ${low}`.match(/\b(?:as|takes?|uses?) an? (bonus action|action|reaction)\b/);
  out.cost = cost && !/\bwithout an action\b/.test(act) ? cost[1] : "";
  return out;
}

/** Plain lines saying what releasing the power does. */
export function powerSummary(p) {
  const harm = h => (!h ? [] : [
    h.dmg ? `Rolls ${h.dmg.f} ${h.dmg.type}${h.save ? ` (${h.save.toUpperCase()} save${h.half ? " for half" : ""})` : ""} and applies it` : h.save ? `Rolls ${h.save.toUpperCase()} saves` : "",
    h.fail.length ? `On a failure: ${h.fail.map(f => f.label).join(", ")}` : "",
    h.choose ? `On a failure, asks you to choose: ${h.choose.map(f => f.label).join(", ")}` : ""
  ].filter(Boolean));
  const out = [];
  for (const s of p.steps) {
    if (s.k === "raise") out.push(`Places up to ${s.max} ${s.size}-foot ${s.noun}s on the map (AC ${s.ac}, ${s.hp} HP each)`, ...harm(s.harm), ...(s.lift ? [`Lifts occupants${s.aside ? " or moves them aside" : ""}`] : []), ...(s.pass ? ["Members can walk through; others can't"] : []));
    else out.push(`${s.pick === "all" ? "Hits every enemy" : s.n > 1 ? `You choose ${s.n} enemies` : "You choose an enemy"}${s.r ? ` within ${s.r} feet` : ""}`, ...harm(s.harm), ...(s.repeat ? [`Repeats at the same point in the next ${s.repeat} round${s.repeat > 1 ? "s" : ""}${s.retarget ? ", asking for a new target if the first is dead" : ""}`] : []));
  }
  for (const x of p.party) out.push(x.parts.length ? `Party gains: ${x.note}` : `Party effect: ${x.note}`);
  for (const n of p.notes) out.push(`Shown as a reminder: ${n}`);
  out.push(p.release ? "Any conscious member releases it, once per combat" : "Starts by itself when every quest is done");
  return out;
}
