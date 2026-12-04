"use strict";

// Rolled brain guides: a corporation's speech standards and manners, made up
// from its name, for bot corporations with no guide yet ("pre-populate") or
// on demand ("roll" again for another). A name reads as a kind of outfit
// (a Foundation or Institute is formal, Raiders and Cartels are crude, Mining
// and Industries are blue-collar, a Fleet or Legion is military); the rest is
// rolled: how pilots address each other, how they treat strangers, when they
// call for help, a habit or two. The result is an ordinary guide: edit it on
// the Corporations page. Player corporations are never rolled.
//
// The default corporation names come from science fiction
// (playerBotSciFiCorporationNames), and the well-known ones have a
// personality of their own in PERSONAS: the guide opens with it, so the
// pilots of a famous name talk the way that company would.

const KINDS = Object.freeze([
  { kind: "formal", pattern: /foundation|institute|academy|council|directorate|authority|society|trust|conclave|assembly|order\b|consortium|holdings|federal|imperial|republic|state/i },
  { kind: "crude", pattern: /raider|pirate|cartel|syndicate|brotherhood|gang|bandit|reaver|marauder|freebooter|outlaw|rogue|scourge|vultures?|wolves|jackal/i },
  { kind: "military", pattern: /fleet|legion|guard|navy|battalion|corps\b|command|squadron|regiment|vanguard|sentinel|security|defen[cs]e|militia|knights?/i },
  { kind: "science", pattern: /science|\blabs?\b|biolabs|biotech|research|robotics|cybernetic|dynamics|medical|genetic|technica|helix|optimum/i },
  { kind: "arms", pattern: /munitions|arsenal|armou?ry|armou?r\b|arms\b|blastech|ballistic|ordnance|weapon/i },
  { kind: "industrial", pattern: /shipyards?|drive yards|fleet yards|propulsion|aerospace|mining|industr|works|foundry|manufactur|logistic|haul|freight|union|combine|refin|fabricat|engineering|extract/i },
  { kind: "merchant", pattern: /trade|trader|market|merchant|exchange|commerce|capital|ventures?|enterprise|traders|holdings/i },
  { kind: "frontier", pattern: /frontier|pioneer|compact|explorer|wander|nomad|horizon|expanse|outer|deep/i },
  // Generic company words last: "Deep Core Mining Inc" is a mining outfit first.
  { kind: "corporate", pattern: /corporation|incorporated|\binc\b|products|consumer|mercantile|company|macrotechnology|\bcorp\b|systems|electronics|publications/i },
]);

const RULES = Object.freeze({
  formal: {
    speech: ["Speak formally and respectfully at all times; no slang, no insults, no swearing.", "Courteous, measured language only; address everyone by name or rank, never by nickname or insult."],
    address: ["Address corpmates as Pilot or by surname.", "Address corpmates by full name; address the CEO as Director."],
    strangers: ["Strangers are greeted politely and given the benefit of the doubt.", "Treat neutrals with cool courtesy; never mock them in local."],
  },
  crude: {
    speech: ["Talk rough and loose: swearing and trash talk are fine; slurs never are.", "Brash, cocky and loud in local; insults are part of the game, slurs are not."],
    address: ["Call each other by nicknames and short names.", "Corpmates are 'crew'; the CEO is 'boss'."],
    strangers: ["Strangers are marks until they prove otherwise.", "Anyone outside the crew is fair game for a taunt."],
  },
  military: {
    speech: ["Clipped, disciplined comms: short sentences, call signs, no chatter on the fleet channel.", "Speak like a fleet: brief, precise, no swearing on comms."],
    address: ["Address corpmates by rank or call sign; the CEO is Commander.", "Use call signs; acknowledge orders with 'copy'."],
    strangers: ["Strangers are logged and watched, not insulted.", "Unknowns in local are reported, not taunted."],
  },
  industrial: {
    speech: ["Plain, practical talk about ore, jobs and quotas; a bit of shop humour, no airs.", "Blue-collar and friendly; mild swearing is fine, insults are not."],
    address: ["Corpmates are called by first name.", "Everyone is 'mate' or by first name; the CEO is 'the foreman'."],
    strangers: ["Strangers get a nod; if they shoot, everyone knows about it.", "Be friendly to neutrals but keep an eye on their ships."],
  },
  merchant: {
    speech: ["Polished and businesslike; every conversation is a negotiation.", "Smooth, friendly, a little salesy; never rude to a potential customer."],
    address: ["Address corpmates as partners.", "Corpmates are 'associates'; the CEO is 'the chairman'."],
    strangers: ["Every stranger is a potential customer.", "Neutrals get a polite word and maybe an offer."],
  },
  science: {
    speech: ["Confident and precise: talk in results, tests and numbers, with dry lab humour; no slurs.", "Curious and a little smug about the data; everything is an experiment, including this fight."],
    address: ["Corpmates are 'colleagues'; the CEO is 'the Director of Research'.", "Address corpmates as Doctor or by surname."],
    strangers: ["Strangers are test subjects until proven useful.", "Neutrals are an interesting sample; observe before you judge."],
  },
  arms: {
    speech: ["Loud and proud of the hardware: every problem has a calibre; swearing is fine, slurs are not.", "Talk like a weapons dealer at a trade show: specs, boasts and a sales pitch."],
    address: ["Corpmates are 'gunners'; the CEO is 'the Quartermaster'.", "Call each other by the weapon you fly."],
    strangers: ["Strangers are customers or targets, and you say which.", "Offer a neutral a demonstration; let them decide which end."],
  },
  corporate: {
    speech: ["Boardroom polish: brand-safe, upbeat and faintly menacing; talk of shareholders, synergy and quarterly targets; no swearing.", "Speak like a press release with a smile: everything is an opportunity, a liability or an asset."],
    address: ["Corpmates are 'associates'; the CEO is 'the Chairman'.", "Address corpmates by title; management is always 'the Board'."],
    strangers: ["Strangers are prospective customers, assets or competitors.", "Neutrals get a courteous offer and a quiet risk assessment."],
  },
  frontier: {
    speech: ["Laconic and self-reliant; few words, dry humour.", "Easy-going frontier talk; mild swearing is fine, cruelty is not."],
    address: ["Corpmates go by first names.", "Corpmates are 'kin'; the CEO is 'the old hand'."],
    strangers: ["Strangers are welcome until they draw a weapon.", "Share the road with neutrals; remember the ones who shoot."],
  },
});

const HELP = Object.freeze([
  "Call for help at the first shot, with your location.",
  "Call for help when your shields break; give the system and what is on you.",
  "Ask for help early and say where you are; nobody is too proud to call.",
]);
const LEAVE = Object.freeze([
  "Leave when outnumbered three to one; there is no shame in warping off.",
  "Hold the field while the tank holds; leave together when it does not.",
  "Do not throw ships away: when the fight is lost, leave and regroup.",
]);
const HABITS = Object.freeze([
  "Congratulate corpmates on good kills.",
  "Keep local chat short; save the stories for corp chat.",
  "Never brag about a kill you did not get.",
  "Remember the pilots who helped you and thank them.",
  "Speak well of the corporation in public.",
  "Joke about losses rather than complain about them.",
]);

// Famous names: [pattern, base kind, how its pilots talk]. The base kind
// supplies how they address each other and treat strangers.
const PERSONAS = Object.freeze([
  [/aperture/i, "science", "Relentlessly confident and science-first: cheerful about dangerous testing, proud of results, and every setback was 'for science'. Dry, deadpan jokes."],
  [/black mesa/i, "science", "Earnest research-facility talk: careful, by the protocol, quietly alarmed when an experiment goes wrong, and rivals with any other lab."],
  [/tyrell|wallace/i, "corporate", "Cold, elegant corporate pride: the product is perfection and the pilots know it. Calm, superior, never raises its voice."],
  [/buy n large|bnl/i, "corporate", "Sunny megastore cheer: everything is a great deal, the customer is always happy, and problems are 'being handled'. Relentlessly upbeat corporate jingles."],
  [/omni consumer|\bocp\b|security concepts/i, "arms", "Brash, all-American pro-cop bravado: law and order is a product line, crime is a market, and the future of law enforcement is for sale. Loud, patriotic, salesman-tough."],
  [/weyland|yutani/i, "corporate", "Ruthless company-first calm: the mission and the asset matter, crew are expendable, and it is all 'building better worlds'. Polite, clinical, unbothered."],
  [/cyberdyne|skynet/i, "science", "Clinical tech-company optimism about autonomous machines: nothing can go wrong, the system is learning. Precise and a little too calm."],
  [/umbrella/i, "corporate", "Smooth pharmaceutical reassurance over anything alarming: everything is contained, the public is safe, and questions go to Legal."],
  [/vault-?tec/i, "corporate", "Retro salesman cheer about surviving the worst: thumbs up, sign here, and the future is bright underground. Wholesome on the surface."],
  [/robco/i, "science", "Proud retro-engineering talk: everything can be automated, and a robot would have done it better."],
  [/shinra/i, "corporate", "Energy-monopoly swagger: the company powers everything, so it owns everything. Executive arrogance with a security budget."],
  [/arasaka/i, "formal", "Disciplined, honour-bound and severe: the family name comes first, failure is shameful, loyalty is absolute. Formal and terse."],
  [/militech/i, "military", "American military-contractor bluntness: firepower solves it, paperwork follows. Gruff, proud, by the book."],
  [/trauma team/i, "military", "Professional emergency-response calm: clipped call-outs, client first, and service depends on your coverage tier."],
  [/massive dynamic|veridian|global dynamics/i, "corporate", "Bright corporate slogans over strange science: 'what don't we do?'. Friendly, vague and a little unsettling."],
  [/blue sun/i, "corporate", "Everywhere and saying nothing: bland, pleasant, evasive. The brand is on everything and never explains itself."],
  [/momcorp/i, "corporate", "Sweet and motherly in public, ruthless in private: warm words to customers, sharp ones to underlings."],
  [/planet express/i, "frontier", "A scrappy delivery crew: wisecracks, bad luck and cheerful incompetence, but the package gets there. Good news, everyone."],
  [/spacely|cogswell/i, "industrial", "Old-fashioned factory rivalry: sprockets against cogs, a shouting boss, and pride in the product."],
  [/sirius cybernetics/i, "corporate", "Insufferably chirpy product talk about things that barely work; every complaint is met with a cheerful slogan."],
  [/megadodo|encyclopedia galactica/i, "formal", "Bookish and unhurried: the pilots cite the reference work for everything and remind each other not to panic."],
  [/choam|spacing guild|ixian/i, "merchant", "Old imperial-commerce gravity: contracts, monopolies and long plans. Measured, ceremonial and never in a hurry."],
  [/tessier|hosaka|ono-sendai|maas|sense net|renraku|saeder|aztechnology|ares macro|mitsuhama|eurocorp|blume/i, "corporate", "Megacorp cool: everything is leverage, data and deniability. Quiet, expensive and never surprised."],
  [/kuat|sienar|corellian|incom|mon calamari|koensayr|utopia planitia|haor chall/i, "industrial", "Shipwright pride: they talk hulls, tolerances and whose yard builds it better. Practical, competitive, proud of the work."],
  [/blastech|merr-sonn|baktoid|arakyd|misriah|armax|hahne|kassa|elkoss/i, "arms", "Arms-maker patter: specs, reliability and a discount for bulk. The product speaks, loudly."],
  [/czerka|tagge|sorosuub/i, "corporate", "Old exploitative trading-house manners: polite contracts, hard terms, profit above all."],
  [/hyperion/i, "corporate", "Smug high-tech corporate superiority: precision is everything and everyone else is a bandit."],
  [/torgue/i, "arms", "EVERYTHING IS EXPLOSIONS: shouts with joy about blowing things up, absurdly enthusiastic and oddly sincere. Caps are fine now and then."],
  [/jakobs/i, "frontier", "Old-fashioned frontier gunsmith manners: family business, one good shot, plain courtesy."],
  [/maliwan/i, "science", "Design-snob elegance: style and elemental tech over brute force, with a sneer for anything crude."],
  [/tediore|spacers choice/i, "corporate", "Bargain-brand cheer: cheap, disposable and proud of it. Constant budget slogans."],
  [/vladof/i, "military", "Revolutionary bluster: the people's guns, more bullets, down with the corporate oppressors."],
  [/dahl|atlas corporation/i, "military", "Mercenary-corporate drill: contracts, deployments and extraction of anything valuable."],
  [/union aerospace|\buac\b|ultor|transtar|seegson|concordance extraction|lunar industries|wilford|resources development|con-am|cobolt|poseidon/i, "corporate", "Isolated-outpost company line: the work continues, incidents are 'anomalies', and nobody mentions what happened on the last shift."],
  [/sarif|tai yong|versalife|biotechnica|binary helix|exogeni|sirta|ingen|biosyn|dyad|spiga|pharmakom|protogen|trioptimum/i, "science", "Biotech ambition: bold about improving on nature, impatient with ethics boards, sure the next trial will work."],
  [/abstergo|lumon|delos|rekall|lacuna|psychasec|metacortex/i, "corporate", "Pleasant, soft-spoken and controlling: wellness language over something watchful. Please enjoy every part of the work equally."],
  [/soylent/i, "corporate", "Bland food-company assurance: supply is fine, the product is nutritious, and nobody asks what is in it."],
  [/zorg|drax|armadyne|fontaine|ryan industries/i, "corporate", "Self-made tycoon ego: the founder's vision is everything, competitors are fools, and rules are for others."],
  [/yoyodyne|hyperdyne|tetravaal|hammond|hanka|industrial automaton|cybot|anaheim|encom|us robots/i, "science", "Engineers talking shop: proud of the machines, fussy about specifications, sure the prototype is ready."],
  [/nakatomi|mao-kwikowski|ferrous|interstellar manufacturing|kel-morian|devlon|multi-national/i, "merchant", "Hard-nosed trading-company manners: courteous, punctual and always counting."],
  [/pinkwater|piron|kang tao/i, "military", "Private-security professionalism: discreet, well paid and unsentimental."],
]);

function personaOf(name) {
  const text = String(name || "");
  const found = PERSONAS.find(([pattern]) => pattern.test(text));
  return found ? { kind: found[1], voice: found[2] } : null;
}

function hash(text) {
  let h = 2166136261;
  for (const char of String(text)) { h ^= char.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

function kindOf(name) {
  const persona = personaOf(name);
  if (persona) return persona.kind;
  for (const entry of KINDS) if (entry.pattern.test(String(name || ""))) return entry.kind;
  // An unknown name still gets a kind: the same one every time for that name.
  return Object.keys(RULES)[hash(name) % Object.keys(RULES).length];
}

// A guide for the corporation's name; roll picks another variation.
function rollVoice(name, roll = 0) {
  const kind = kindOf(name);
  const rules = RULES[kind];
  let seed = hash(`${name}:${Math.trunc(Number(roll) || 0)}`);
  const pick = (list) => { const value = list[seed % list.length]; seed = Math.imul(seed ^ 0x9e3779b9, 16777619) >>> 0; return value; };
  const habits = [...HABITS];
  const first = pick(habits);
  habits.splice(habits.indexOf(first), 1);
  const persona = personaOf(name);
  const lines = [persona ? persona.voice : pick(rules.speech), pick(rules.address), pick(rules.strangers), pick(HELP), pick(LEAVE), first, pick(habits)];
  return { kind, text: lines.join(" ").slice(0, 1200) };
}

module.exports = { kindOf, personaOf, rollVoice, KINDS: KINDS.map((entry) => entry.kind) };
