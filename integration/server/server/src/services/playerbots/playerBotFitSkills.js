"use strict";

// Honest market-driven career skill progression & Skill Injector consumption.
// No skill points or items are created out of thin air: pilots only consume
// owned Large / Small Skill Injectors in their docked hangar (bought from real
// market sell orders when liquid surplus exceeds their next ship reserve) via
// EveJS's native skillTradingRuntime, then allocate real freeSkillPoints into
// prerequisite-ordered curriculum skills.

const progression = require("./playerBotFitProgression");

const TYPE_LARGE_SKILL_INJECTOR = 40520;
const TYPE_SMALL_SKILL_INJECTOR = 45635;
const TABLE = "playerBots";
const RECORD_PREFIX = "_playerBotSkillEvo_";

const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INJECTOR_WALLET_FLOOR_ISK = 350_000_000;
const MAX_INJECTORS_PER_STOP = 3;
const MAX_INJECTOR_UNIT_PRICE_ISK = 2_500_000_000;

const lastCheckedAt = new Map();
const evoStateCache = new Map();
const inFlightPurchases = new Set();
let repository = null;
const curriculumCache = new Map();

function getRepo() {
  if (!repository) {
    repository = require("../../gameStore/tableRepository")
      .createTableRepository("service:playerbots", { strict: true });
    repository.ensureTable(TABLE);
  }
  return repository;
}

function readEvoState(characterID, now) {
  let cached = evoStateCache.get(characterID);
  if (cached) return cached;
  let stored = null;
  try {
    const res = getRepo().read(TABLE, `/${RECORD_PREFIX}${characterID}`);
    stored = res && res.success && res.data ? res.data.playerBotSkillEvoRecord : null;
  } catch (_) {
    stored = null;
  }
  cached = {
    startedAtMs: Number(stored && stored.startedAtMs) || now,
    injectorsUsed: Math.max(0, Math.trunc(Number(stored && stored.injectorsUsed) || 0)),
    injectorIskSpent: Math.max(0, Number(stored && stored.injectorIskSpent) || 0),
    injectedSpTotal: Math.max(0, Math.trunc(Number(stored && stored.injectedSpTotal) || 0)),
  };
  evoStateCache.set(characterID, cached);
  return cached;
}

function writeEvoState(characterID, state) {
  evoStateCache.set(characterID, state);
  try {
    getRepo().write(TABLE, `/${RECORD_PREFIX}${characterID}`, {
      playerBotSkillEvoRecord: { ...state, updatedAt: new Date().toISOString() },
    });
  } catch (_) { /* best-effort persistence */ }
}

function requiredSkillsRecursive(rootTypeIDs) {
  const fitting = require("../fitting/liveFittingState");
  const ordered = [];
  const bestLevel = new Map();
  const visiting = new Set();

  function visitType(typeID) {
    const numericID = Math.trunc(Number(typeID) || 0);
    if (!numericID || visiting.has(numericID)) return;
    visiting.add(numericID);
    for (let idx = 1; idx <= 6; idx += 1) {
      const skillID = Math.trunc(Number(fitting.getTypeAttributeValue(numericID, `requiredSkill${idx}`)) || 0);
      const reqLvl = Math.max(1, Math.min(5, Math.trunc(Number(fitting.getTypeAttributeValue(numericID, `requiredSkill${idx}Level`)) || 1)));
      if (!skillID) continue;
      visitType(skillID);
      const prev = bestLevel.get(skillID) || 0;
      if (reqLvl > prev) {
        bestLevel.set(skillID, reqLvl);
        ordered.push([skillID, reqLvl]);
      }
    }
    visiting.delete(numericID);
  }

  for (const id of rootTypeIDs) visitType(id);

  const stepPlan = [];
  const emitted = new Map();
  for (const [skillID, targetLvl] of ordered) {
    const start = (emitted.get(skillID) || 0) + 1;
    for (let lvl = start; lvl <= targetLvl; lvl += 1) {
      stepPlan.push([skillID, lvl]);
    }
    if (targetLvl > (emitted.get(skillID) || 0)) emitted.set(skillID, targetLvl);
  }
  return stepPlan;
}

const CORE_SUPPORT_GOALS = Object.freeze([
  [3426, 5], // CPU Management V
  [3413, 5], // Power Grid Management V
  [3318, 4], // Weapon Upgrades IV
  [3449, 4], // Navigation IV
  [3455, 4], // Warp Drive Operation IV
  [3453, 4], // Evasive Maneuvering IV
  [3392, 4], // Mechanics IV
  [3394, 5], // Hull Upgrades V
  [3416, 4], // Shield Operation IV
  [3425, 4], // Shield Upgrades IV
  [3419, 4], // Shield Management IV
  [3429, 4], // Target Management IV
  [3428, 4], // Long Range Targeting IV
  [3436, 5], // Drones V
]);

// A corporation style with a doctrine mix (CONCORD) names the hull a pilot
// should fly: its injected skill points go to that hull's fit first.
function styledCurriculum(bot, specialty) {
  let catalog;
  try { catalog = require("./playerBotFitCatalogRuntime"); } catch (_) { return null; }
  if (typeof catalog.mixHull !== "function" || !catalog.mixHull(bot, specialty)) return null;
  const rung = catalog.styledPick(bot, specialty, {});
  if (!rung) return null;
  const key = `styled:${rung.hullTypeID}:${rung.catalogIndex}`;
  if (curriculumCache.has(key)) return curriculumCache.get(key);
  const steps = [];
  const reached = new Map();
  for (const [skillID, lvl] of [...requiredSkillsRecursive(CORE_SUPPORT_GOALS.map(([id]) => id)), ...CORE_SUPPORT_GOALS,
    ...requiredSkillsRecursive([rung.hullTypeID, ...(rung.moduleTypeIDs || []), ...(rung.droneTypeIDs || []), ...(rung.fighterTypeIDs || []),
      ...(rung.fitCargoPlan || []).map((entry) => entry.typeID)])]) {
    const cur = reached.get(skillID) || 0;
    for (let stepLvl = cur + 1; stepLvl <= lvl; stepLvl += 1) steps.push([skillID, stepLvl]);
    if (lvl > cur) reached.set(skillID, lvl);
  }
  const frozen = Object.freeze(steps);
  if (curriculumCache.size > 128) curriculumCache.clear();
  curriculumCache.set(key, frozen);
  return frozen;
}

function getCurriculumForBot(bot, options = {}) {
  const specialty = String(bot && bot.specialty || "mining");
  if (specialty === "security" || specialty === "piracy") {
    const styled = styledCurriculum(bot, specialty);
    if (styled) return styled;
  }
  const capitalShipsEnabled = Boolean(options.capitalShipsEnabled === true);
  const doctrine = progression.COMBAT_ROLES.includes(specialty) ? progression.doctrineForPilot(bot) : "noncombat";
  const capBranch = capitalShipsEnabled && progression.COMBAT_ROLES.includes(specialty)
    ? progression.capitalBranchForPilot(bot)
    : "none";
  const cacheKey = `${specialty}:${doctrine}:${capBranch}:${Number(bot && bot.raceID) || 1}`;
  if (curriculumCache.has(cacheKey)) return curriculumCache.get(cacheKey);
  if (curriculumCache.size > 128) curriculumCache.clear();

  const catalog = progression.getDoctrineCatalog();
  let rungs = [];
  if (specialty === "security") {
    rungs = catalog.security
      .filter((r) => r.weaponDoctrine === doctrine && (!r.capitalClass || (capitalShipsEnabled && r.capitalBranch === capBranch)))
      .sort((a, b) => (Number(a.weaponTier) || 0) - (Number(b.weaponTier) || 0));
  } else if (specialty === "piracy") {
    rungs = catalog.piracy
      .filter((r) => r.weaponDoctrine === doctrine)
      .sort((a, b) => (Number(a.weaponTier) || 0) - (Number(b.weaponTier) || 0));
  } else {
    rungs = [...catalog.mining];
  }

  const steps = [];
  const reached = new Map();
  const pushSteps = (pairs) => {
    for (const [skillID, lvl] of pairs) {
      const cur = reached.get(skillID) || 0;
      for (let stepLvl = cur + 1; stepLvl <= lvl; stepLvl += 1) {
        steps.push([skillID, stepLvl]);
      }
      if (lvl > cur) reached.set(skillID, lvl);
    }
  };

  let injectedCore = false;
  for (const rung of rungs) {
    if (!injectedCore && (Number(rung.weaponTier || rung.miningTier) || 1) >= 3) {
      pushSteps(requiredSkillsRecursive(CORE_SUPPORT_GOALS.map(([id]) => id)));
      pushSteps(CORE_SUPPORT_GOALS);
      injectedCore = true;
    }
    const itemTypes = [
      rung.hullTypeID,
      ...(rung.moduleTypeIDs || []),
      ...(rung.droneTypeIDs || []),
      ...(rung.fighterTypeIDs || []),
      ...progression.ammunitionTypeIDs(rung),
    ];
    pushSteps(requiredSkillsRecursive(itemTypes));
  }
  if (!injectedCore) {
    pushSteps(CORE_SUPPORT_GOALS);
  }

  const frozen = Object.freeze(steps);
  curriculumCache.set(cacheKey, frozen);
  return frozen;
}

function allocateAvailableSpToSkills(characterID, bot, options = {}) {
  const charState = require("../character/characterState");
  const skillState = require("../skills/skillState");
  const math = require("../skills/training/skillTrainingMath");
  const reg = require("../inventory/itemTypeRegistry");

  const record = charState.getCharacterRecord(characterID);
  if (!record) return { levelsTrained: 0, spAllocated: 0, remainingGoals: 0 };

  let freeSp = Math.max(0, Math.trunc(Number(record.freeSkillPoints) || 0));
  const curriculum = getCurriculumForBot(bot, options);
  const skillMap = skillState.getCharacterBaseSkillMap(characterID, { skipBootstrap: false });

  let remainingGoals = 0;
  const grants = [];
  let spSpent = 0;

  const workingLevels = new Map();
  const workingPoints = new Map();
  for (const [typeID, sk] of skillMap.entries()) {
    const lvl = Math.max(0, Math.trunc(Number(sk.trainedSkillLevel ?? sk.skillLevel) || 0));
    const pts = Math.max(0, Math.trunc(Number(sk.trainedSkillPoints ?? sk.skillPoints) || 0));
    workingLevels.set(Number(typeID), lvl);
    workingPoints.set(Number(typeID), pts);
  }

  for (const [skillID, targetLevel] of curriculum) {
    const currentLvl = workingLevels.get(skillID) || 0;
    if (currentLvl >= targetLevel) continue;
    remainingGoals += 1;
    if (freeSp <= 0) continue;

    const existing = skillMap.get(skillID);
    let rank = Number(existing && existing.skillRank) || 0;
    if (!(rank > 0)) {
      const fit = require("../fitting/liveFittingState");
      rank = Math.max(1, Number(fit.getTypeAttributeValue(skillID, "skillTimeConstant")) || 1);
    }
    const targetPoints = math.getSkillPointsForLevel(rank, targetLevel);
    const currentPoints = workingPoints.get(skillID) || math.getSkillPointsForLevel(rank, currentLvl);
    const neededSp = Math.max(0, targetPoints - currentPoints);

    if (freeSp >= neededSp) {
      freeSp -= neededSp;
      spSpent += neededSp;
      workingLevels.set(skillID, targetLevel);
      workingPoints.set(skillID, targetPoints);
      grants.push({ typeID: skillID, level: targetLevel });
      remainingGoals -= 1;
    } else {
      break;
    }
  }

  if (grants.length > 0) {
    const collapsed = new Map();
    for (const g of grants) collapsed.set(g.typeID, Math.max(collapsed.get(g.typeID) || 0, g.level));
    const finalGrants = [...collapsed.entries()].map(([typeID, level]) => ({
      typeID,
      level,
      name: (reg.resolveItemByTypeID(typeID) || {}).name,
    }));
    skillState.grantCharacterSkillLevels(characterID, finalGrants);
    if (spSpent > 0) {
      charState.updateCharacterRecord(characterID, (rec) => ({
        ...rec,
        freeSkillPoints: Math.max(0, Math.trunc(Number(rec.freeSkillPoints) || 0) - spSpent),
      }));
    }
  }

  return { levelsTrained: grants.length, spAllocated: spSpent, remainingGoals };
}

function consumeHangarInjectors(characterID, stationID, session, evoState) {
  const itemStore = require("../inventory/itemStore");
  const skillTrading = require("../skills/trading/skillTradingRuntime");
  let consumedCount = 0;
  let injectedSp = 0;

  for (const injectorTypeID of [TYPE_LARGE_SKILL_INJECTOR, TYPE_SMALL_SKILL_INJECTOR]) {
    const stacks = itemStore.listCharacterItems(characterID, {
      locationID: Number(stationID),
      flagID: itemStore.ITEM_FLAGS.HANGAR,
      typeID: injectorTypeID,
    }) || [];
    for (const stack of stacks) {
      const qty = Math.min(
        MAX_INJECTORS_PER_STOP - consumedCount,
        Math.max(0, Math.trunc(Number(stack.stacksize ?? stack.quantity ?? (stack.singleton ? 1 : 0)) || 0)),
      );
      if (qty <= 0) break;
      try {
        const sp = skillTrading.injectSkillPoints(characterID, Number(stack.itemID), qty, session);
        if (sp > 0) {
          consumedCount += qty;
          injectedSp += sp;
          evoState.injectorsUsed += qty;
          evoState.injectedSpTotal += sp;
        }
      } catch (_) {
        break;
      }
      if (consumedCount >= MAX_INJECTORS_PER_STOP) break;
    }
    if (consumedCount >= MAX_INJECTORS_PER_STOP) break;
  }
  // New skills can make a docked fighter's fit ready: check it afresh.
  if (injectedSp > 0) {
    try { require("./playerBotOperationRuntime").forgetFitReadiness(characterID); } catch (_) { /* not loaded */ }
  }
  return { consumedCount, injectedSp };
}

function computeInjectorSurplusBudget(bot, balance) {
  if (!(balance > MIN_INJECTOR_WALLET_FLOOR_ISK)) return 0;
  let reserve = MIN_INJECTOR_WALLET_FLOOR_ISK;
  try {
    const ops = require("./playerBotOperationRuntime");
    const role = ["security", "piracy", "trade"].includes(bot && bot.specialty) ? bot.specialty : "mining";
    const nextRung = typeof ops.nextShipUpgrade === "function" ? ops.nextShipUpgrade(bot, role) : null;
    if (nextRung && Number(nextRung.minBalance) > 0) {
      reserve = Math.max(reserve, Number(nextRung.minBalance) * 1.35);
    } else {
      reserve = Math.max(reserve, 500_000_000);
    }
  } catch (_) {}
  const surplus = balance - reserve;
  return surplus > 50_000_000 ? Math.floor(surplus * 0.4) : 0;
}

async function purchaseAndInjectAsync(bot, stationID, budgetIsk, evoState, options = {}) {
  const characterID = Number(bot && bot.characterID) || 0;
  if (!characterID || inFlightPurchases.has(characterID)) return;
  inFlightPurchases.add(characterID);
  try {
    const trade = require("./playerBotTradeRuntime");
    const space = require("./playerBotSpaceRuntime");
    let remainingBudget = budgetIsk;
    let totalBought = 0;

    for (const typeID of [TYPE_LARGE_SKILL_INJECTOR, TYPE_SMALL_SKILL_INJECTOR]) {
      if (totalBought >= MAX_INJECTORS_PER_STOP || remainingBudget < 50_000_000) break;
      const quote = await trade.readQuote(bot.characterName, typeID);
      if (!quote || !quote.success) continue;
      if (quote.bestAsk && Number(quote.bestAsk.price) > 0 && Number(quote.bestAsk.price) <= MAX_INJECTOR_UNIT_PRICE_ISK) {
        const unitPrice = Number(quote.bestAsk.price);
        const affordable = Math.floor(remainingBudget / unitPrice);
        const qty = Math.min(MAX_INJECTORS_PER_STOP - totalBought, Number(quote.bestAsk.quantity) || 1, affordable);
        if (qty > 0) {
          const bought = await trade.buy(bot.characterName, typeID, qty, unitPrice);
          if (bought && bought.success && Number(bought.bought) > 0) {
            const spent = Number(bought.spent ?? bought.observedSpent) || (Number(bought.bought) * unitPrice);
            remainingBudget -= spent;
            totalBought += Number(bought.bought);
            evoState.injectorIskSpent += spent;
          }
        }
      }
    }

    if (totalBought > 0) {
      let session = null;
      try { session = space.getActorSession(bot); } catch (_) { session = null; }
      const dockedNow = Number(session && (session.stationID || session.structureID)) || stationID;
      consumeHangarInjectors(characterID, dockedNow, session, evoState);
      allocateAvailableSpToSkills(characterID, bot, options);
      writeEvoState(characterID, evoState);
    }
  } catch (_) {
    // Non-fatal market or skill-trading hiccup; next docked check retries cleanly.
  } finally {
    inFlightPurchases.delete(characterID);
  }
}

function tickPilotSkillEvolution(bot, options = {}) {
  const characterID = Math.trunc(Number(bot && bot.characterID) || 0);
  if (!characterID) return null;
  const now = Number(options.nowMs) || Date.now();
  if (!options.force && (now - (lastCheckedAt.get(characterID) || 0)) < CHECK_INTERVAL_MS) {
    return null;
  }
  lastCheckedAt.set(characterID, now);

  const charState = require("../character/characterState");
  const readChar = charState.peekCharacterRecord || charState.readSharedCharacterRecord || charState.getCharacterRecord;
  const record = readChar(characterID);
  if (!record) return null;
  const stationID = Number(record.stationID || record.structureID) || 0;
  if (!stationID) return null;

  const evoState = readEvoState(characterID, now);
  let dirty = false;

  let session = null;
  try { session = require("./playerBotSpaceRuntime").getActorSession(bot); } catch (_) { session = null; }

  const consumed = consumeHangarInjectors(characterID, stationID, session, evoState);
  if (consumed.consumedCount > 0) dirty = true;

  const allocated = allocateAvailableSpToSkills(characterID, bot, options);
  if (dirty) writeEvoState(characterID, evoState);

  if (options.skillInjectorsEnabled !== false && allocated.remainingGoals > 0 && !inFlightPurchases.has(characterID)) {
    const balance = Number(require("../account/walletState").getCharacterWallet(characterID)?.balance) || 0;
    const budget = computeInjectorSurplusBudget(bot, balance);
    if (budget >= 80_000_000) {
      void purchaseAndInjectAsync(bot, stationID, budget, evoState, options);
    }
  }

  return {
    levelsTrained: allocated.levelsTrained,
    spAllocated: allocated.spAllocated,
    remainingGoals: allocated.remainingGoals,
    injectorsConsumed: consumed.consumedCount,
  };
}

module.exports = {
  TYPE_LARGE_SKILL_INJECTOR,
  TYPE_SMALL_SKILL_INJECTOR,
  allocateAvailableSpToSkills,
  computeInjectorSurplusBudget,
  consumeHangarInjectors,
  getCurriculumForBot,
  tickPilotSkillEvolution,
  _testing: {
    lastCheckedAt,
    evoStateCache,
    curriculumCache,
  },
};
