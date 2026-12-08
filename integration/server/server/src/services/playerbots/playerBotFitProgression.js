"use strict";

// Multi-doctrine ship progression, local pirate-faction resistance adaptation,
// optional lowsec/nullsec capital eligibility, bankroll replacement reserves,
// and out-of-stock T2-to-T1 module substitution.

const DOCTRINES = Object.freeze(["drone", "missile", "projectile", "hybrid", "laser"]);
const COMBAT_ROLES = Object.freeze(["security", "piracy"]);
const CARGO_FLAG = 5;
const RESTOCK_BELOW = 0.5;

const T = Object.freeze({
  // Subcapital hulls: Drone
  tristan: 593, algos: 32872, vexor: 626, myrmidon: 24700, dominix: 645,
  // Subcapital hulls: Missile
  kestrel: 602, corax: 32876, caracal: 621, drake: 24698, raven: 638,
  // Subcapital hulls: Projectile
  rifter: 587, thrasher: 16242, stabber: 622, rupture: 629, hurricane: 24702, tornado: 4310, maelstrom: 24694,
  // Subcapital hulls: Hybrid
  merlin: 603, cormorant: 16238, moa: 623, ferox: 16227, talos: 4308, rokh: 24688,
  // Subcapital hulls: Amarr Laser (Armor)
  punisher: 597, coercer: 16236, omen: 2006, maller: 624, harbinger: 24696, apocalypse: 642, abaddon: 24692,
  // Tier 6 Faction / Navy hulls
  gila: 17715, vexorNavy: 17843, caracalNavy: 17634, hurricaneFleet: 33157, harbingerNavy: 33155,
  cynabal: 17720, vigilant: 17722, orthrus: 33818, phantasm: 17718,
  ravenNavy: 17636, rattlesnake: 17918, machariel: 17738, nightmare: 17736,
  // Tier 7 T2 HACs & Marauders
  ishtar: 12005, cerberus: 11993, muninn: 12015, zealot: 12003,
  kronos: 28661, golem: 28710, vargur: 28665, paladin: 28659,
  // Tier 8 Capitals: Carriers & Dreadnoughts (disabled by default)
  archon: 23757, chimera: 23915, thanatos: 23911, nidhoggur: 24483,
  revelation: 19720, phoenix: 19726, moros: 19724, naglfar: 19722,
  // Mining hulls
  venture: 32880, procurer: 17480, retriever: 17478, covetor: 17476,
  mackinaw: 22548, skiff: 22546, hulk: 22544, porpoise: 42244, orca: 28606,

  // Weapons: Missiles
  rocketLauncher: 10629, rapidLightLauncher: 1875, heavyLauncher: 501, cruiseLauncher: 13320, xlCruiseLauncher: 32444,
  infernoRocket: 2514, novaRocket: 2516, scourgeRocket: 2512, mjolnirRocket: 2510,
  infernoLightMissile: 211, scourgeLightMissile: 209, novaLightMissile: 213, mjolnirLightMissile: 207,
  infernoHeavyMissile: 208, scourgeHeavyMissile: 207,
  infernoCruiseMissile: 204, infernoXlCruiseMissile: 32440,
  // Weapons: Projectile
  autocannon200: 486, autocannon220: 490, artillery650: 492, artillery1200: 497, dual650Repeating: 495, quad800Repeating: 37289,
  phasedPlasmaS: 184, empS: 182, fusionS: 183,
  phasedPlasmaM: 192, empM: 190,
  phasedPlasmaL: 200, empL: 198, phasedPlasmaXL: 17674,
  // Weapons: Hybrid
  neutronBlaster: 564, electronBlasterLarge: 571, railgun200: 12344, railgun350: 12354, megaNeutronBlaster: 7783, ionSiegeBlaster: 20450, dual1000Railgun: 20448,
  antimatterS: 222, leadS: 218,
  antimatterM: 230, leadM: 226,
  antimatterL: 238, leadL: 234, antimatterXL: 17648, leadXL: 17654,
  // Weapons: Laser & Frequency Crystals
  dualLightPulse: 451, focusedMediumPulse: 456, megaPulse: 462, dualGigaPulse: 20444,
  multifreqS: 246, standardS: 242, radioS: 239,
  multifreqM: 254, standardM: 250, radioM: 247,
  multifreqL: 262, standardL: 258, radioL: 255,
  multifreqXL: 17686, standardXL: 17690, radioXL: 17688,

  // Propulsion, EWAR & Capacitor
  ab1mn: 439, ab10mn: 12056, ab100mn: 12066,
  mwd5mn: 434, mwd50mn: 12052, mwd500mn: 12054,
  scram1: 447, disruptor1: 3242, web1: 526,
  capRecharger1: 1195, capRecharger2: 2032, capPowerRelay1: 1445,

  // Damage & Mining Upgrades
  dda1: 4403, dda2: 4405,
  bcs1: 12274, bcs2: 22291,
  gyro1: 520, gyro2: 519,
  magStab1: 9944, magStab2: 10190,
  heatSink1: 2363, heatSink2: 2364,
  miner1: 483, stripMiner1: 17482, mlu1: 22542, mlu2: 28576,
  expandedCargo2: 1319,

  // Tank: Shield & Armor
  dc1: 2046, dc2: 2048,
  shieldPowerRelay1: 2331,
  smallExtender1: 377, mediumExtender1: 3829, mediumExtender2: 3831, largeExtender1: 3839, largeExtender2: 3841,
  smallShieldBoost1: 399, mediumShieldBoost1: 10836, largeShieldBoost1: 10838, xlShieldBoost1: 10840, capitalShieldBoost1: 20703,
  multiShieldHardener1: 578, multiShieldHardener2: 2281,
  emShieldAmp1: 1808, emShieldAmp2: 2553,
  thermShieldAmp1: 2537, thermShieldAmp2: 2539,
  kinShieldAmp1: 2541, kinShieldAmp2: 2543,
  expShieldAmp1: 2549, expShieldAmp2: 2551,
  smallArmorRep1: 523, smallArmorRep2: 1183, mediumArmorRep1: 3528, largeArmorRep1: 3538, capitalArmorRep1: 20701,
  multiEnergized1: 11267, multiEnergized2: 11269,
  multiCoating1: 1304, multiCoating2: 1306,
  plate400Compact: 11309, plate800Compact: 11317, plate1600Compact: 11325,

  // Drones & Fighters
  acolyte: 2203, hobgoblin: 2454, hornet: 2464, warrior: 2486,
  infiltrator: 2173, hammerhead: 2183, vespa: 15508, valkyrie: 15510,
  praetor: 2193, ogre: 2444, wasp: 1201, berserker: 2476,
  miningDrone1: 10246,
  templar1: 23055, dragonfly1: 23057, firbolg1: 23059, einherji1: 23061,
});

function times(count, typeID) {
  return Array(count).fill(typeID);
}

function stock(typeID, quantity) {
  return [{ typeID, quantity, ammunition: true }];
}

function crystalSet(multifreqID, standardID, radioID, countEach = 8) {
  return [
    { typeID: multifreqID, quantity: countEach, ammunition: true },
    { typeID: standardID, quantity: countEach, ammunition: true },
    { typeID: radioID, quantity: countEach, ammunition: true },
  ];
}

const LIGHT_FLIGHT = Object.freeze([T.acolyte, T.hobgoblin, T.hornet, T.warrior, T.hobgoblin]);
const MEDIUM_FLIGHT = Object.freeze([T.infiltrator, T.hammerhead, T.vespa, T.valkyrie, T.hammerhead]);
const HEAVY_MIX_FLIGHT = Object.freeze([
  T.praetor, T.ogre, T.wasp, T.berserker, T.ogre,
  T.acolyte, T.hobgoblin, T.hornet, T.warrior, T.hobgoblin,
]);

const DRONE_DAMAGE = Object.freeze({
  [T.acolyte]: "em", [T.hobgoblin]: "thermal", [T.hornet]: "kinetic", [T.warrior]: "explosive",
  [T.infiltrator]: "em", [T.hammerhead]: "thermal", [T.vespa]: "kinetic", [T.valkyrie]: "explosive",
  [T.praetor]: "em", [T.ogre]: "thermal", [T.wasp]: "kinetic", [T.berserker]: "explosive",
});

const FIGHTER_DAMAGE = Object.freeze({
  [T.templar1]: "em",
  [T.firbolg1]: "thermal",
  [T.dragonfly1]: "kinetic",
  [T.einherji1]: "explosive",
});

const MODULE_SUBSTITUTIONS = Object.freeze({
  [T.dc2]: [T.dc1],
  [T.dda2]: [T.dda1],
  [T.bcs2]: [T.bcs1],
  [T.gyro2]: [T.gyro1],
  [T.magStab2]: [T.magStab1],
  [T.heatSink2]: [T.heatSink1],
  [T.multiShieldHardener2]: [T.multiShieldHardener1],
  [T.multiEnergized2]: [T.multiEnergized1],
  [T.multiCoating2]: [T.multiCoating1],
  [T.mediumExtender2]: [T.mediumExtender1],
  [T.largeExtender2]: [T.largeExtender1],
  [T.capRecharger2]: [T.capRecharger1],
  [T.emShieldAmp2]: [T.emShieldAmp1],
  [T.thermShieldAmp2]: [T.thermShieldAmp1],
  [T.mlu2]: [T.mlu1],
});

const COMBAT_TIERS = Object.freeze({
  1: { maxSiteDifficulty: 1, maxWaveHostiles: 5, maxWaveThreatScore: 10, maxSiteWaves: 5, minBalance: 10_000_000 },
  2: { maxSiteDifficulty: 2, maxWaveHostiles: 8, maxWaveThreatScore: 16, maxSiteWaves: 6, minBalance: 20_000_000, minEarnedProfit: 15_000_000, bootstrapStarter: true },
  3: { maxSiteDifficulty: 3, maxWaveHostiles: 10, maxWaveThreatScore: 24, maxSiteWaves: 8, minBalance: 60_000_000, minEarnedProfit: 50_000_000, bootstrapStarter: true },
  4: { maxSiteDifficulty: 4, maxWaveHostiles: 14, maxWaveThreatScore: 36, maxSiteWaves: 10, minBalance: 220_000_000, minEarnedProfit: 140_000_000 },
  5: { maxSiteDifficulty: 5, maxWaveHostiles: 20, maxWaveThreatScore: 60, maxSiteWaves: 12, minBalance: 480_000_000, minEarnedProfit: 320_000_000 },
  6: { maxSiteDifficulty: 6, maxWaveHostiles: 26, maxWaveThreatScore: 85, maxSiteWaves: 15, minBalance: 1_100_000_000, minEarnedProfit: 650_000_000, allowCommanderThreats: true },
  7: { maxSiteDifficulty: 7, maxWaveHostiles: 32, maxWaveThreatScore: 120, maxSiteWaves: 18, minBalance: 2_400_000_000, minEarnedProfit: 1_400_000_000, allowCommanderThreats: true },
  8: { maxSiteDifficulty: 8, maxWaveHostiles: 50, maxWaveThreatScore: 220, maxSiteWaves: 24, minBalance: 6_500_000_000, minEarnedProfit: 3_000_000_000, allowCommanderThreats: true, capitalClass: true },
});

const PIRACY_TIERS = Object.freeze({
  1: { minBalance: 10_000_000 },
  2: { minBalance: 22_000_000, minEarnedProfit: 10_000_000 },
  3: { minBalance: 75_000_000, minEarnedProfit: 35_000_000 },
  4: { minBalance: 380_000_000, minEarnedProfit: 160_000_000 },
});

function buildDroneDamageMap(droneTypeIDs = [], fighterTypeIDs = []) {
  const map = {};
  for (const id of droneTypeIDs) {
    if (DRONE_DAMAGE[id]) map[id] = DRONE_DAMAGE[id];
  }
  for (const id of fighterTypeIDs) {
    if (FIGHTER_DAMAGE[id]) map[id] = FIGHTER_DAMAGE[id];
  }
  return map;
}

// Security combat hull definitions per doctrine (Tiers 1..7; Tier 8 Capitals added below).
const SECURITY_LINES = Object.freeze({
  drone: [
    {
      tier: 1, hull: "Tristan", hullTypeID: T.tristan, tankProfile: "shield",
      moduleTypeIDs: [T.ab1mn, T.smallExtender1, T.emShieldAmp1, T.dc1, T.dda1, T.shieldPowerRelay1],
      droneTypeIDs: [...LIGHT_FLIGHT],
    },
    {
      tier: 2, hull: "Algos", hullTypeID: T.algos, tankProfile: "shield",
      moduleTypeIDs: [T.ab1mn, T.smallExtender1, T.multiShieldHardener1, T.dc1, T.dda1, T.dda1],
      droneTypeIDs: [...LIGHT_FLIGHT],
    },
    {
      tier: 3, hull: "Vexor", hullTypeID: T.vexor, tankProfile: "shield",
      moduleTypeIDs: [T.ab10mn, T.mediumShieldBoost1, T.multiShieldHardener1, T.capRecharger1,
        T.dc1, T.dda1, T.dda1, T.capPowerRelay1, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
    },
    {
      tier: 4, hull: "Myrmidon", hullTypeID: T.myrmidon, tankProfile: "armor",
      moduleTypeIDs: [T.ab10mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.mediumArmorRep1, T.dc2, T.multiEnergized1, T.multiEnergized1, T.dda2, T.dda2],
      droneTypeIDs: [...MEDIUM_FLIGHT],
    },
    {
      tier: 5, hull: "Dominix", hullTypeID: T.dominix, tankProfile: "shield",
      moduleTypeIDs: [T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.capRecharger2, T.capRecharger2,
        T.dc2, T.dda2, T.dda2, T.dda2, T.capPowerRelay1, T.capPowerRelay1],
      droneTypeIDs: [...HEAVY_MIX_FLIGHT],
    },
    {
      tier: 6, hull: "Rattlesnake", hullTypeID: T.rattlesnake, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.cruiseLauncher),
        T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.largeExtender2, T.capRecharger2, T.capRecharger2,
        T.dc2, T.dda2, T.dda2, T.bcs2, T.bcs2],
      droneTypeIDs: [...HEAVY_MIX_FLIGHT],
      fitCargoPlan: stock(T.infernoCruiseMissile, 1200),
    },
    {
      tier: 7, hull: "Ishtar", hullTypeID: T.ishtar, tankProfile: "shield",
      moduleTypeIDs: [T.ab10mn, T.mediumShieldBoost1, T.multiShieldHardener2, T.capRecharger2,
        T.dc2, T.dda2, T.dda2, T.dda2, T.capPowerRelay1],
      droneTypeIDs: [...HEAVY_MIX_FLIGHT],
    },
  ],

  missile: [
    {
      tier: 1, hull: "Kestrel", hullTypeID: T.kestrel, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.rocketLauncher), T.ab1mn, T.smallExtender1, T.multiShieldHardener1, T.dc1, T.bcs1],
      fitCargoPlan: stock(T.infernoRocket, 2000),
    },
    {
      tier: 2, hull: "Corax", hullTypeID: T.corax, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.rocketLauncher), T.ab1mn, T.smallExtender1, T.emShieldAmp1, T.thermShieldAmp1, T.dc1, T.bcs1],
      fitCargoPlan: stock(T.infernoRocket, 3500),
    },
    {
      tier: 3, hull: "Caracal", hullTypeID: T.caracal, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.rapidLightLauncher), T.ab10mn, T.mediumExtender1, T.mediumExtender1, T.multiShieldHardener1, T.capRecharger1,
        T.dc1, T.bcs1, T.bcs1, T.shieldPowerRelay1],
      droneTypeIDs: [T.hobgoblin, T.hobgoblin],
      fitCargoPlan: stock(T.infernoLightMissile, 2000),
    },
    {
      tier: 4, hull: "Drake", hullTypeID: T.drake, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.heavyLauncher), T.ab10mn, T.largeExtender1, T.largeExtender1, T.multiShieldHardener2, T.emShieldAmp2, T.thermShieldAmp2,
        T.dc2, T.bcs1, T.bcs1],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.infernoHeavyMissile, 1600),
    },
    {
      tier: 5, hull: "Raven", hullTypeID: T.raven, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.cruiseLauncher), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.largeExtender2, T.capRecharger2, T.capRecharger2,
        T.dc2, T.bcs2, T.bcs2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.infernoCruiseMissile, 1200),
    },
    {
      tier: 6, hull: "Raven Navy Issue", hullTypeID: T.ravenNavy, tankProfile: "shield",
      moduleTypeIDs: [...times(8, T.cruiseLauncher), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.largeExtender2, T.web1, T.capRecharger2,
        T.dc2, T.bcs2, T.bcs2, T.bcs2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.infernoCruiseMissile, 1800),
    },
    {
      tier: 7, hull: "Golem", hullTypeID: T.golem, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.cruiseLauncher), T.ab100mn, T.xlShieldBoost1, T.multiShieldHardener2, T.multiShieldHardener2, T.web1, T.capRecharger2,
        T.dc2, T.bcs2, T.bcs2, T.bcs2],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.infernoCruiseMissile, 1600),
    },
  ],

  projectile: [
    {
      tier: 1, hull: "Rifter", hullTypeID: T.rifter, tankProfile: "shield",
      moduleTypeIDs: [...times(3, T.autocannon200), T.ab1mn, T.smallExtender1, T.emShieldAmp1, T.dc1, T.gyro1],
      fitCargoPlan: stock(T.phasedPlasmaS, 2400),
    },
    {
      tier: 2, hull: "Thrasher", hullTypeID: T.thrasher, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.autocannon200), T.ab1mn, T.smallExtender1, T.web1, T.dc1, T.gyro1],
      fitCargoPlan: stock(T.phasedPlasmaS, 5600),
    },
    {
      tier: 3, hull: "Rupture", hullTypeID: T.rupture, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.artillery650), T.ab10mn, T.mediumExtender2, T.multiShieldHardener1, T.web1,
        T.dc1, T.gyro1, T.gyro1, T.shieldPowerRelay1],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaM, 1400),
    },
    {
      tier: 4, hull: "Hurricane", hullTypeID: T.hurricane, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.artillery650), T.ab10mn, T.largeExtender2, T.multiShieldHardener2, T.web1,
        T.dc2, T.gyro2, T.gyro2, T.shieldPowerRelay1, T.shieldPowerRelay1],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaM, 2000),
    },
    {
      tier: 5, hull: "Maelstrom", hullTypeID: T.maelstrom, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.artillery1200), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2, T.capRecharger2,
        T.dc2, T.gyro2, T.gyro2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaL, 1200),
    },
    {
      tier: 6, hull: "Machariel", hullTypeID: T.machariel, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.dual650Repeating), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2,
        T.dc2, T.gyro2, T.gyro2, T.gyro2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaL, 2800),
    },
    {
      tier: 7, hull: "Vargur", hullTypeID: T.vargur, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.dual650Repeating), T.ab100mn, T.xlShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2,
        T.dc2, T.gyro2, T.gyro2, T.gyro2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaL, 2400),
    },
  ],

  hybrid: [
    {
      tier: 1, hull: "Merlin", hullTypeID: T.merlin, tankProfile: "shield",
      moduleTypeIDs: [...times(3, T.neutronBlaster), T.ab1mn, T.smallExtender1, T.web1, T.dc1, T.magStab1, T.magStab1],
      fitCargoPlan: stock(T.antimatterS, 2600),
    },
    {
      tier: 2, hull: "Cormorant", hullTypeID: T.cormorant, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.neutronBlaster), T.ab1mn, T.smallExtender1, T.web1, T.dc1, T.magStab1],
      fitCargoPlan: stock(T.antimatterS, 6000),
    },
    {
      tier: 3, hull: "Moa", hullTypeID: T.moa, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.railgun200), T.ab10mn, T.mediumExtender2, T.multiShieldHardener1, T.web1, T.capRecharger1,
        T.dc1, T.magStab1, T.magStab1],
      droneTypeIDs: [T.hobgoblin, T.hobgoblin, T.hobgoblin],
      fitCargoPlan: stock(T.antimatterM, 3200),
    },
    {
      tier: 4, hull: "Ferox", hullTypeID: T.ferox, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.railgun200), T.ab10mn, T.largeExtender2, T.multiShieldHardener2, T.web1, T.capRecharger2,
        T.dc2, T.magStab2, T.magStab2, T.capPowerRelay1],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.antimatterM, 3800),
    },
    {
      tier: 5, hull: "Rokh", hullTypeID: T.rokh, tankProfile: "shield",
      moduleTypeIDs: [...times(8, T.railgun350), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2,
        T.dc2, T.magStab2, T.magStab2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.leadL, 3600),
    },
    {
      tier: 6, hull: "Vigilant", hullTypeID: T.vigilant, tankProfile: "armor",
      moduleTypeIDs: [...times(5, T.railgun200), T.ab10mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.mediumArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.magStab2, T.magStab2],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.antimatterM, 3600),
    },
    {
      tier: 7, hull: "Kronos", hullTypeID: T.kronos, tankProfile: "armor",
      moduleTypeIDs: [...times(4, T.megaNeutronBlaster), T.ab100mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.largeArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.magStab2, T.magStab2],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: stock(T.antimatterL, 3200),
    },
  ],

  laser: [
    {
      tier: 1, hull: "Punisher", hullTypeID: T.punisher, tankProfile: "armor",
      moduleTypeIDs: [...times(4, T.dualLightPulse), T.ab1mn, T.capRecharger1,
        T.smallArmorRep1, T.dc1, T.multiEnergized1, T.heatSink1],
      fitCargoPlan: crystalSet(T.multifreqS, T.standardS, T.radioS, 6),
    },
    {
      tier: 2, hull: "Coercer", hullTypeID: T.coercer, tankProfile: "armor",
      moduleTypeIDs: [...times(8, T.dualLightPulse), T.ab1mn, T.capRecharger1,
        T.smallArmorRep1, T.multiEnergized1, T.heatSink1],
      fitCargoPlan: crystalSet(T.multifreqS, T.standardS, T.radioS, 10),
    },
    {
      tier: 3, hull: "Omen", hullTypeID: T.omen, tankProfile: "armor",
      moduleTypeIDs: [...times(5, T.focusedMediumPulse), T.ab10mn, T.capRecharger1, T.capRecharger1,
        T.mediumArmorRep1, T.dc1, T.multiEnergized1, T.multiEnergized1, T.heatSink1],
      droneTypeIDs: [T.acolyte, T.hobgoblin, T.hornet, T.warrior],
      fitCargoPlan: crystalSet(T.multifreqM, T.standardM, T.radioM, 8),
    },
    {
      tier: 4, hull: "Harbinger", hullTypeID: T.harbinger, tankProfile: "armor",
      moduleTypeIDs: [...times(6, T.focusedMediumPulse), T.ab10mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.mediumArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.heatSink2, T.heatSink2],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: crystalSet(T.multifreqM, T.standardM, T.radioM, 10),
    },
    {
      tier: 5, hull: "Apocalypse", hullTypeID: T.apocalypse, tankProfile: "armor",
      moduleTypeIDs: [...times(7, T.megaPulse), T.ab100mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.largeArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.heatSink2, T.heatSink2],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: crystalSet(T.multifreqL, T.standardL, T.radioL, 10),
    },
    {
      tier: 6, hull: "Nightmare", hullTypeID: T.nightmare, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.megaPulse), T.ab100mn, T.largeShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2, T.capRecharger2,
        T.dc2, T.heatSink2, T.heatSink2, T.capPowerRelay1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
      fitCargoPlan: crystalSet(T.multifreqL, T.standardL, T.radioL, 8),
    },
    {
      tier: 7, hull: "Paladin", hullTypeID: T.paladin, tankProfile: "armor",
      moduleTypeIDs: [...times(4, T.megaPulse), T.ab100mn, T.web1, T.capRecharger2, T.capRecharger2,
        T.largeArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.heatSink2, T.heatSink2],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: crystalSet(T.multifreqL, T.standardL, T.radioL, 8),
    },
  ],
});

// Tier 8 Capital options (Carriers & Dreadnoughts) per doctrine; gated behind
// capitalShipsEnabled === true plus lowsec/nullsec capital-dockable stations.
const CAPITAL_RUNGS = Object.freeze({
  drone_carrier: {
    tier: 8, doctrine: "drone", capitalBranch: "carrier", hull: "Thanatos", hullTypeID: T.thanatos, tankProfile: "armor",
    moduleTypeIDs: [T.capRecharger2, T.capRecharger2, T.web1,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.dda2, T.dda2],
    fighterTypeIDs: [...times(6, T.firbolg1), ...times(6, T.templar1), ...times(6, T.dragonfly1), ...times(6, T.einherji1)],
  },
  drone_dread: {
    tier: 8, doctrine: "drone", capitalBranch: "dreadnought", hull: "Moros", hullTypeID: T.moros, tankProfile: "armor",
    moduleTypeIDs: [...times(3, T.ionSiegeBlaster), T.web1, T.capRecharger2, T.capRecharger2,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.magStab2, T.magStab2],
    fitCargoPlan: stock(T.antimatterXL, 1200),
  },
  missile_carrier: {
    tier: 8, doctrine: "missile", capitalBranch: "carrier", hull: "Chimera", hullTypeID: T.chimera, tankProfile: "shield",
    moduleTypeIDs: [T.capitalShieldBoost1, T.multiShieldHardener2, T.multiShieldHardener2, T.capRecharger2, T.capRecharger2,
      T.dc2, T.dda2, T.dda2, T.capPowerRelay1],
    fighterTypeIDs: [...times(6, T.dragonfly1), ...times(6, T.firbolg1), ...times(6, T.templar1), ...times(6, T.einherji1)],
  },
  missile_dread: {
    tier: 8, doctrine: "missile", capitalBranch: "dreadnought", hull: "Phoenix", hullTypeID: T.phoenix, tankProfile: "shield",
    moduleTypeIDs: [...times(3, T.xlCruiseLauncher), T.capitalShieldBoost1, T.multiShieldHardener2, T.multiShieldHardener2, T.web1, T.capRecharger2,
      T.dc2, T.bcs2, T.bcs2, T.capPowerRelay1],
    fitCargoPlan: stock(T.infernoXlCruiseMissile, 900),
  },
  projectile_carrier: {
    tier: 8, doctrine: "projectile", capitalBranch: "carrier", hull: "Nidhoggur", hullTypeID: T.nidhoggur, tankProfile: "shield",
    moduleTypeIDs: [T.capitalShieldBoost1, T.multiShieldHardener2, T.multiShieldHardener2, T.capRecharger2,
      T.dc2, T.dda2, T.dda2, T.capPowerRelay1],
    fighterTypeIDs: [...times(6, T.einherji1), ...times(6, T.firbolg1), ...times(6, T.dragonfly1), ...times(6, T.templar1)],
  },
  projectile_dread: {
    tier: 8, doctrine: "projectile", capitalBranch: "dreadnought", hull: "Naglfar", hullTypeID: T.naglfar, tankProfile: "shield",
    moduleTypeIDs: [...times(3, T.quad800Repeating), T.capitalShieldBoost1, T.multiShieldHardener2, T.web1, T.capRecharger2,
      T.dc2, T.gyro2, T.gyro2, T.capPowerRelay1],
    fitCargoPlan: stock(T.phasedPlasmaXL, 1200),
  },
  hybrid_carrier: {
    tier: 8, doctrine: "hybrid", capitalBranch: "carrier", hull: "Thanatos", hullTypeID: T.thanatos, tankProfile: "armor",
    moduleTypeIDs: [T.capRecharger2, T.capRecharger2, T.web1,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.dda2, T.dda2],
    fighterTypeIDs: [...times(6, T.firbolg1), ...times(6, T.dragonfly1), ...times(6, T.templar1), ...times(6, T.einherji1)],
  },
  hybrid_dread: {
    tier: 8, doctrine: "hybrid", capitalBranch: "dreadnought", hull: "Moros", hullTypeID: T.moros, tankProfile: "armor",
    moduleTypeIDs: [...times(3, T.dual1000Railgun), T.web1, T.capRecharger2, T.capRecharger2,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.magStab2, T.magStab2],
    fitCargoPlan: stock(T.leadXL, 1200),
  },
  laser_carrier: {
    tier: 8, doctrine: "laser", capitalBranch: "carrier", hull: "Archon", hullTypeID: T.archon, tankProfile: "armor",
    moduleTypeIDs: [T.capRecharger2, T.capRecharger2, T.web1,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.dda2, T.dda2],
    fighterTypeIDs: [...times(6, T.templar1), ...times(6, T.firbolg1), ...times(6, T.dragonfly1), ...times(6, T.einherji1)],
  },
  laser_dread: {
    tier: 8, doctrine: "laser", capitalBranch: "dreadnought", hull: "Revelation", hullTypeID: T.revelation, tankProfile: "armor",
    moduleTypeIDs: [...times(3, T.dualGigaPulse), T.web1, T.capRecharger2, T.capRecharger2,
      T.capitalArmorRep1, T.dc2, T.multiEnergized2, T.multiEnergized2, T.heatSink2, T.heatSink2],
    fitCargoPlan: crystalSet(T.multifreqXL, T.standardXL, T.radioXL, 6),
  },
});

// Piracy / PvP roam lines (Tiers 1..4 with tackle: MWD/AB + Scram/Disruptor + Web).
const PIRACY_LINES = Object.freeze({
  drone: [
    {
      tier: 1, hull: "Tristan", hullTypeID: T.tristan, tankProfile: "shield",
      moduleTypeIDs: [T.mwd5mn, T.scram1, T.smallExtender1, T.dc1, T.dda1],
      droneTypeIDs: [...LIGHT_FLIGHT],
    },
    {
      tier: 2, hull: "Algos", hullTypeID: T.algos, tankProfile: "shield",
      moduleTypeIDs: [T.mwd5mn, T.scram1, T.web1, T.dc1, T.dda1, T.dda1],
      droneTypeIDs: [...LIGHT_FLIGHT],
    },
    {
      tier: 3, hull: "Vexor", hullTypeID: T.vexor, tankProfile: "shield",
      moduleTypeIDs: [T.mwd50mn, T.disruptor1, T.web1, T.mediumExtender2, T.dc1, T.dda1, T.dda1],
      droneTypeIDs: [...MEDIUM_FLIGHT],
    },
    {
      tier: 4, hull: "Gila", hullTypeID: T.gila, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.rapidLightLauncher), T.mwd50mn, T.disruptor1, T.web1, T.largeExtender2, T.multiShieldHardener2,
        T.dc2, T.dda2, T.dda2],
      droneTypeIDs: [T.vespa, T.vespa],
      fitCargoPlan: stock(T.infernoLightMissile, 1600),
    },
  ],
  missile: [
    {
      tier: 1, hull: "Kestrel", hullTypeID: T.kestrel, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.rocketLauncher), T.ab1mn, T.scram1, T.web1, T.smallExtender1, T.dc1, T.bcs1],
      fitCargoPlan: stock(T.infernoRocket, 2000),
    },
    {
      tier: 2, hull: "Corax", hullTypeID: T.corax, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.rocketLauncher), T.ab1mn, T.scram1, T.smallExtender1, T.emShieldAmp1, T.dc1],
      fitCargoPlan: stock(T.infernoRocket, 3500),
    },
    {
      tier: 3, hull: "Caracal", hullTypeID: T.caracal, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.rapidLightLauncher), T.mwd50mn, T.disruptor1, T.web1, T.largeExtender1, T.dc1, T.bcs1, T.bcs1],
      droneTypeIDs: [T.warrior, T.warrior],
      fitCargoPlan: stock(T.infernoLightMissile, 1800),
    },
    {
      tier: 4, hull: "Orthrus", hullTypeID: T.orthrus, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.rapidLightLauncher), T.mwd50mn, T.disruptor1, T.scram1, T.largeExtender2, T.multiShieldHardener2,
        T.dc2, T.bcs2, T.bcs2],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.infernoLightMissile, 2000),
    },
  ],
  projectile: [
    {
      tier: 1, hull: "Rifter", hullTypeID: T.rifter, tankProfile: "shield",
      moduleTypeIDs: [...times(3, T.autocannon200), T.ab1mn, T.scram1, T.web1, T.dc1, T.gyro1],
      fitCargoPlan: stock(T.phasedPlasmaS, 2400),
    },
    {
      tier: 2, hull: "Thrasher", hullTypeID: T.thrasher, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.autocannon200), T.ab1mn, T.scram1, T.smallExtender1, T.dc1, T.gyro1],
      fitCargoPlan: stock(T.phasedPlasmaS, 5000),
    },
    {
      tier: 3, hull: "Stabber", hullTypeID: T.stabber, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.autocannon220), T.mwd50mn, T.disruptor1, T.web1, T.mediumExtender2, T.dc1, T.gyro1, T.gyro1],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaM, 2400),
    },
    {
      tier: 4, hull: "Cynabal", hullTypeID: T.cynabal, tankProfile: "shield",
      moduleTypeIDs: [...times(4, T.artillery650), T.mwd50mn, T.disruptor1, T.web1, T.largeExtender2, T.multiShieldHardener2,
        T.dc2, T.gyro2, T.gyro2],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.phasedPlasmaM, 1600),
    },
  ],
  hybrid: [
    {
      tier: 1, hull: "Merlin", hullTypeID: T.merlin, tankProfile: "shield",
      moduleTypeIDs: [...times(3, T.neutronBlaster), T.ab1mn, T.scram1, T.web1, T.smallExtender1, T.dc1, T.magStab1],
      fitCargoPlan: stock(T.antimatterS, 2600),
    },
    {
      tier: 2, hull: "Cormorant", hullTypeID: T.cormorant, tankProfile: "shield",
      moduleTypeIDs: [...times(7, T.neutronBlaster), T.ab1mn, T.scram1, T.web1, T.dc1, T.magStab1],
      fitCargoPlan: stock(T.antimatterS, 5500),
    },
    {
      tier: 3, hull: "Moa", hullTypeID: T.moa, tankProfile: "shield",
      moduleTypeIDs: [...times(5, T.railgun200), T.mwd50mn, T.disruptor1, T.web1, T.mediumExtender2, T.dc1, T.magStab1, T.magStab1],
      droneTypeIDs: [T.warrior, T.warrior, T.warrior],
      fitCargoPlan: stock(T.antimatterM, 3000),
    },
    {
      tier: 4, hull: "Talos", hullTypeID: T.talos, tankProfile: "shield",
      moduleTypeIDs: [...times(6, T.railgun200), T.mwd50mn, T.disruptor1, T.web1, T.mediumExtender2,
        T.dc2, T.magStab2, T.magStab2],
      droneTypeIDs: [...LIGHT_FLIGHT],
      fitCargoPlan: stock(T.antimatterM, 3600),
    },
  ],
  laser: [
    {
      tier: 1, hull: "Punisher", hullTypeID: T.punisher, tankProfile: "armor",
      moduleTypeIDs: [...times(4, T.dualLightPulse), T.ab1mn, T.scram1, T.smallArmorRep1, T.dc1, T.multiEnergized1, T.plate400Compact],
      fitCargoPlan: crystalSet(T.multifreqS, T.standardS, T.radioS, 6),
    },
    {
      tier: 2, hull: "Coercer", hullTypeID: T.coercer, tankProfile: "armor",
      moduleTypeIDs: [...times(8, T.dualLightPulse), T.ab1mn, T.scram1, T.dc1, T.multiEnergized1, T.heatSink1],
      fitCargoPlan: crystalSet(T.multifreqS, T.standardS, T.radioS, 10),
    },
    {
      tier: 3, hull: "Omen", hullTypeID: T.omen, tankProfile: "armor",
      moduleTypeIDs: [...times(5, T.focusedMediumPulse), T.mwd50mn, T.disruptor1, T.web1,
        T.mediumArmorRep1, T.dc1, T.multiEnergized1, T.plate800Compact, T.heatSink1],
      droneTypeIDs: [T.warrior, T.warrior, T.acolyte, T.acolyte],
      fitCargoPlan: crystalSet(T.multifreqM, T.standardM, T.radioM, 8),
    },
    {
      tier: 4, hull: "Phantasm", hullTypeID: T.phantasm, tankProfile: "shield",
      moduleTypeIDs: [...times(3, T.focusedMediumPulse), T.ab10mn, T.disruptor1, T.web1, T.largeExtender2, T.multiShieldHardener2,
        T.dc2, T.heatSink2, T.heatSink2],
      droneTypeIDs: [T.warrior, T.warrior, T.acolyte],
      fitCargoPlan: crystalSet(T.multifreqM, T.standardM, T.radioM, 8),
    },
  ],
});

// Mining specialization branches beyond Venture & Procurer.
const MINING_RUNGS = Object.freeze([
  { name: "Venture", miningBranch: "starter", miningTier: 1, hullTypeID: T.venture, moduleTypeIDs: [T.miner1, T.miner1, T.ab1mn], droneTypeIDs: [], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 600_000 },
  { name: "Retriever", miningBranch: "yield", miningTier: 2, hullTypeID: T.retriever, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.dc1, T.mlu1, T.mlu1], droneTypeIDs: [T.hobgoblin, T.hobgoblin], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 55_000_000, requiredSkills: [[17940, 1]] },
  { name: "Procurer", miningBranch: "tank", miningTier: 2, hullTypeID: T.procurer, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.mediumExtender2, T.multiShieldHardener1, T.dc1, T.mlu1], droneTypeIDs: [...LIGHT_FLIGHT], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 60_000_000, requiredSkills: [[17940, 1]] },
  { name: "Covetor", miningBranch: "fleet", miningTier: 2, hullTypeID: T.covetor, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.dc1, T.mlu1, T.mlu1], droneTypeIDs: [T.hobgoblin, T.hobgoblin], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 60_000_000, requiredSkills: [[17940, 1]] },
  { name: "Mackinaw", miningBranch: "yield", miningTier: 3, hullTypeID: T.mackinaw, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.mediumExtender2, T.multiShieldHardener2, T.dc2, T.mlu2, T.mlu2], droneTypeIDs: [...LIGHT_FLIGHT], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 360_000_000 },
  { name: "Skiff", miningBranch: "tank", miningTier: 3, hullTypeID: T.skiff, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.largeExtender2, T.multiShieldHardener2, T.dc2, T.mlu2], droneTypeIDs: [...LIGHT_FLIGHT], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 360_000_000 },
  { name: "Hulk", miningBranch: "fleet", miningTier: 3, hullTypeID: T.hulk, moduleTypeIDs: [T.stripMiner1, T.stripMiner1, T.mediumExtender2, T.multiShieldHardener2, T.dc2, T.mlu2, T.mlu2], droneTypeIDs: [...LIGHT_FLIGHT], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 380_000_000 },
  { name: "Porpoise", miningBranch: "command", miningTier: 3, hullTypeID: T.porpoise, moduleTypeIDs: [T.ab10mn, T.largeExtender2, T.multiShieldHardener2, T.dc2], droneTypeIDs: [...times(5, T.miningDrone1)], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 220_000_000 },
  { name: "Orca", miningBranch: "command", miningTier: 4, hullTypeID: T.orca, moduleTypeIDs: [T.ab100mn, T.largeExtender2, T.multiShieldHardener2, T.dc2], droneTypeIDs: [...times(5, T.miningDrone1)], fighterTypeIDs: [], cargoTypeIDs: [], minBalance: 1_800_000_000 },
]);

function materializeCombatRung(doctrine, spec, role) {
  const tier = Number(spec.tier) || 1;
  const limits = role === "piracy" ? PIRACY_TIERS[tier] || PIRACY_TIERS[4] : COMBAT_TIERS[tier] || COMBAT_TIERS[5];
  const droneTypeIDs = [...(spec.droneTypeIDs || [])];
  const fighterTypeIDs = [...(spec.fighterTypeIDs || [])];
  const droneDamageTypeByID = buildDroneDamageMap(droneTypeIDs, fighterTypeIDs);
  const droneDamageByName = {};
  for (const [id, dt] of Object.entries(droneDamageTypeByID)) droneDamageByName[String(id)] = dt;
  const base = {
    name: role === "piracy"
      ? `${spec.hull} ${doctrine} piracy fit (tier ${tier})`
      : `${spec.hull} ${doctrine} combat fit (site tier ${tier})`,
    smartAiRung: true,
    weaponDoctrine: doctrine,
    weaponTier: tier,
    tankProfile: spec.tankProfile || "shield",
    capitalClass: Boolean(limits.capitalClass || spec.capitalBranch),
    capitalBranch: spec.capitalBranch || null,
    hullTypeID: spec.hullTypeID,
    moduleTypeIDs: [...(spec.moduleTypeIDs || [])],
    droneTypeIDs,
    fighterTypeIDs,
    cargoTypeIDs: [],
    droneDamageByName,
    droneDamageTypeByID,
    fitCargoPlan: (spec.fitCargoPlan || []).map((entry) => ({ ...entry })),
    minBalance: limits.minBalance,
    ...(limits.minEarnedProfit ? { minEarnedProfit: limits.minEarnedProfit } : {}),
  };
  if (role === "piracy") return Object.freeze(base);
  return Object.freeze({
    ...base,
    maxSiteDifficulty: limits.maxSiteDifficulty,
    maxWaveHostiles: limits.maxWaveHostiles,
    maxWaveThreatScore: limits.maxWaveThreatScore,
    maxSiteWaves: limits.maxSiteWaves,
    ...(limits.bootstrapStarter ? { bootstrapStarter: true } : {}),
    ...(limits.allowCommanderThreats ? { allowCommanderThreats: true } : {}),
  });
}

let cachedCatalog = null;

function getDoctrineCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const security = [];
  for (const doctrine of DOCTRINES) {
    for (const spec of SECURITY_LINES[doctrine] || []) {
      security.push(materializeCombatRung(doctrine, spec, "security"));
    }
    const carrier = CAPITAL_RUNGS[`${doctrine}_carrier`];
    const dread = CAPITAL_RUNGS[`${doctrine}_dread`];
    if (carrier) security.push(materializeCombatRung(doctrine, carrier, "security"));
    if (dread) security.push(materializeCombatRung(doctrine, dread, "security"));
  }
  const piracy = [];
  for (const doctrine of DOCTRINES) {
    for (const spec of PIRACY_LINES[doctrine] || []) {
      piracy.push(materializeCombatRung(doctrine, spec, "piracy"));
    }
  }
  cachedCatalog = Object.freeze({
    security: Object.freeze(security),
    piracy: Object.freeze(piracy),
    mining: Object.freeze(MINING_RUNGS.map((r) => Object.freeze({
      ...r,
      smartAiRung: true,
      droneDamageTypeByID: buildDroneDamageMap(r.droneTypeIDs || [], r.fighterTypeIDs || []),
    }))),
  });
  return cachedCatalog;
}

function normalizeOptions(options) {
  if (typeof options === "boolean") {
    return { smartAiEnabled: options, capitalShipsEnabled: false };
  }
  return {
    smartAiEnabled: options == null || options.smartAiEnabled !== false,
    capitalShipsEnabled: Boolean(options && options.capitalShipsEnabled === true),
  };
}

function mergeRoleRungs(baseRungs = [], role = "mining", options = {}) {
  const opts = normalizeOptions(options);
  if (!opts.smartAiEnabled) return baseRungs;
  const catalog = getDoctrineCatalog();
  if (role === "security") {
    const extras = opts.capitalShipsEnabled
      ? catalog.security
      : catalog.security.filter((r) => !r.capitalClass);
    return [...baseRungs, ...extras];
  }
  if (role === "piracy") {
    return [...baseRungs, ...catalog.piracy];
  }
  if (role === "mining") {
    return [...baseRungs, ...catalog.mining];
  }
  return baseRungs;
}

function getSubcapitalCombatRungs(role = "security") {
  const catalog = getDoctrineCatalog();
  if (role === "security") {
    return catalog.security.filter((r) => !r.capitalClass && (Number(r.weaponTier) || 1) <= 5);
  }
  if (role === "piracy") {
    return catalog.piracy.filter((r) => !r.capitalClass && (Number(r.weaponTier) || 1) <= 4);
  }
  return [];
}

function stableHash32(characterID, salt = 0) {
  let h = (Math.imul(Math.trunc(Number(characterID) || 0), 0x9E3779B1) ^ Math.imul(salt, 0x85EBCA6B)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7FEB352D) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

function doctrineForPilot(bot) {
  const id = Math.trunc(Number(bot && bot.characterID) || 0);
  const raceID = Math.trunc(Number(bot && bot.raceID) || 0);
  const h = stableHash32(id, 17);
  if ((h & 1) === 0) {
    if (raceID === 4) return "laser";
    if (raceID === 2) return "projectile";
    if (raceID === 8) return (h & 2) ? "drone" : "hybrid";
    if (raceID === 1) return (h & 2) ? "missile" : "hybrid";
  }
  return DOCTRINES[h % DOCTRINES.length];
}

function capitalBranchForPilot(bot) {
  return (stableHash32(bot && bot.characterID, 88) & 1) === 0 ? "carrier" : "dreadnought";
}

function readPilotSystemSecurity(bot) {
  try {
    const charState = require("../character/characterState");
    const readChar = charState.peekCharacterRecord || charState.readSharedCharacterRecord || charState.getCharacterRecord;
    const record = readChar(Number(bot && bot.characterID) || 0) || {};
    const systemID = Number(record.solarSystemID) || 0;
    if (!systemID) return { systemID: 0, security: 1.0, dockedID: 0 };
    const worldData = require("../../space/worldData");
    const sys = worldData.getSolarSystemByID(systemID) || {};
    const sec = Number.isFinite(Number(sys.security)) ? Number(sys.security) : 1.0;
    const dockedID = Number(record.stationID || record.structureID) || 0;
    return { systemID, security: sec, dockedID };
  } catch (_) {
    return { systemID: 0, security: 1.0, dockedID: 0 };
  }
}

// The answer depends only on the pilot's home system and station; it was
// worked out for every candidate fit of every pilot (structure docking checks
// read every structure's fitted modules): 23% of the main thread (6 Dec
// profile). Remembered for five minutes per system and station.
const capitalEnvCache = new Map();
const CAPITAL_ENV_MS = 5 * 60_000;

function isCapitalEligibleEnvironment(bot) {
  try {
    const loc = readPilotSystemSecurity(bot);
    let checkSystemID = loc.systemID;
    let homeStationID = loc.dockedID;
    try {
      const homeRuntime = require("./playerBotHomeBaseRuntime");
      if (typeof homeRuntime.resolveHomeBase === "function") {
        const home = homeRuntime.resolveHomeBase(bot);
        if (home && Number(home.systemID) > 0) {
          checkSystemID = Number(home.systemID);
          homeStationID = Number(home.stationID || home.structureID) || homeStationID;
        }
      }
    } catch (_) { /* optional home runtime */ }
    if (!checkSystemID) return false;
    const cacheKey = `${checkSystemID}:${homeStationID || 0}`;
    const cached = capitalEnvCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CAPITAL_ENV_MS) return cached.ok;
    const ok = capitalEnvironmentFor(checkSystemID, homeStationID);
    if (capitalEnvCache.size > 20_000) capitalEnvCache.clear();
    capitalEnvCache.set(cacheKey, { at: Date.now(), ok });
    return ok;
  } catch (_) {
    return false;
  }
}

function capitalEnvironmentFor(checkSystemID, homeStationID) {
  try {
    const worldData = require("../../space/worldData");
    const sys = worldData.getSolarSystemByID(checkSystemID) || {};
    if (!Number.isFinite(Number(sys.security)) || Number(sys.security) >= 0.45) {
      return false;
    }
    const stations = worldData.getStationsForSystem(checkSystemID) || [];
    if (stations.length > 0) {
      if (!homeStationID) return true;
      if (stations.some((s) => Number(s.stationID || s.itemID) === homeStationID)) return true;
    }
    const structureState = require("../structure/structureState");
    const structures = worldData.getStructuresForSystem(checkSystemID) || [];
    const testCapHull = T.thanatos;
    for (const st of structures) {
      if (!st || st.destroyedAt || st.unanchoring) continue;
      if (homeStationID && Number(st.structureID || st.itemID) !== homeStationID) continue;
      const dockCheck = structureState.canShipTypeDockAtStructure(testCapHull, st);
      if (dockCheck && dockCheck.success) return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function adaptRungToLocalFaction(rung, bot) {
  if (!rung || !rung.smartAiRung || rung.tankProfile !== "shield") return rung;
  try {
    const loc = readPilotSystemSecurity(bot);
    if (!loc.systemID) return rung;
    const piratePolicy = require("../../space/npc/pirateFactionPolicy");
    const info = piratePolicy.resolvePirateFactionForSystem(loc.systemID);
    const key = String(info && (info.factionKey || info.factionName) || "").toLowerCase();
    let pair = null;
    if (key.includes("gurista") || key.includes("serpent")) {
      pair = [
        [T.emShieldAmp1, T.kinShieldAmp1],
        [T.emShieldAmp2, T.kinShieldAmp2],
      ];
    } else if (key.includes("angel")) {
      pair = [
        [T.emShieldAmp1, T.expShieldAmp1],
        [T.thermShieldAmp1, T.kinShieldAmp1],
        [T.emShieldAmp2, T.expShieldAmp2],
        [T.thermShieldAmp2, T.kinShieldAmp2],
      ];
    }
    if (!pair) return rung;
    let changed = false;
    const nextModules = rung.moduleTypeIDs.map((modID) => {
      for (const [fromID, toID] of pair) {
        if (Number(modID) === fromID) {
          changed = true;
          return toID;
        }
      }
      return modID;
    });
    return changed ? { ...rung, moduleTypeIDs: nextModules } : rung;
  } catch (_) {
    return rung;
  }
}

function applyBankrollReserve(rung, bot, role) {
  if (!rung || !rung.smartAiRung) return rung;
  const tier = Number(rung.weaponTier || rung.miningTier || rung.tier) || 1;
  if (tier <= 2) return rung;
  const loc = readPilotSystemSecurity(bot);
  const riskySpace = loc.security < 0.45 || role === "piracy" || rung.capitalClass === true;
  const multiplier = rung.capitalClass ? 1.5 : riskySpace ? 1.65 : 1.15;
  const adjustedMin = Math.round(Number(rung.minBalance || 0) * multiplier);
  return adjustedMin > Number(rung.minBalance || 0)
    ? { ...rung, minBalance: adjustedMin }
    : rung;
}

function selectPilotLadder(resolvedLadder, bot, role, currentHullTypeID, options = {}) {
  if (!Array.isArray(resolvedLadder) || !bot) return resolvedLadder;
  const opts = normalizeOptions(options);
  if (!opts.smartAiEnabled) {
    return resolvedLadder.filter((rung) => !rung.smartAiRung);
  }

  const currentHull = Number(currentHullTypeID) || 0;
  const currentExisting = resolvedLadder.find((r) => Number(r.hullTypeID) === currentHull) || null;
  const catalog = getDoctrineCatalog();

  if (COMBAT_ROLES.includes(role)) {
    const doctrine = doctrineForPilot(bot);
    const capBranch = capitalBranchForPilot(bot);
    const capAllowed = opts.capitalShipsEnabled && role === "security" && isCapitalEligibleEnvironment(bot);
    const sourcePool = role === "piracy" ? catalog.piracy : catalog.security;
    const line = sourcePool
      .filter((r) => r.weaponDoctrine === doctrine)
      .filter((r) => !r.capitalClass || (capAllowed && r.capitalBranch === capBranch))
      .sort((a, b) => (Number(a.weaponTier) || 0) - (Number(b.weaponTier) || 0))
      .map((r) => applyBankrollReserve(adaptRungToLocalFaction(r, bot), bot, role));

    if (!line.length) return resolvedLadder.filter((r) => !r.smartAiRung);
    if (!currentExisting) return line;
    if (line.some((r) => Number(r.hullTypeID) === currentHull)) {
      return line.map((r) => (Number(r.hullTypeID) === currentHull ? { ...r, minBalance: currentExisting.minBalance } : r));
    }
    const existingTier = Number(currentExisting.weaponTier || currentExisting.maxSiteDifficulty) || 1;
    const ahead = line
      .filter((r) => (Number(r.weaponTier) || 1) >= existingTier)
      .map((r, idx) => (idx === 0 && Number(r.weaponTier) === existingTier ? { ...r, minEarnedProfit: 0 } : r));
    return [currentExisting, ...ahead];
  }

  if (role === "mining") {
    const loc = readPilotSystemSecurity(bot);
    const hash = stableHash32(bot.characterID, 31);
    const preferredBranch = loc.security < 0.5
      ? "tank"
      : (hash % 8 === 0)
        ? "command"
        : (hash % 3 === 0 ? "fleet" : "yield");
    const line = catalog.mining.filter((r) => {
      if (r.miningBranch === "starter") return true;
      if (preferredBranch === "command") {
        return (r.miningBranch === "yield" && r.miningTier === 2) || r.miningBranch === "command";
      }
      return r.miningBranch === preferredBranch;
    }).sort((a, b) => (Number(a.miningTier) || 0) - (Number(b.miningTier) || 0))
      .map((r) => applyBankrollReserve(r, bot, role));

    if (!line.length) return resolvedLadder.filter((r) => !r.smartAiRung);
    if (currentExisting && !line.some((r) => Number(r.hullTypeID) === currentHull)) {
      const curTier = Number(currentExisting.miningTier) || (currentHull === T.procurer ? 2 : 1);
      return [currentExisting, ...line.filter((r) => (Number(r.miningTier) || 1) > curTier)];
    }
    return line;
  }

  return resolvedLadder.filter((r) => !r.smartAiRung);
}

function ammunitionTypeIDs(rung) {
  return (rung && Array.isArray(rung.fitCargoPlan) ? rung.fitCargoPlan : [])
    .filter((entry) => entry && entry.ammunition === true)
    .map((entry) => Number(entry.typeID))
    .filter((id) => id > 0);
}

function readCargoItems(characterID, shipID) {
  const ownerID = Number(characterID) || 0;
  const locationID = Number(shipID) || 0;
  if (!ownerID || !locationID) return [];
  const itemStore = require("../inventory/itemStore");
  if (typeof itemStore.listContainerItems === "function" && typeof itemStore.getItemMutationVersion === "function") {
    return (itemStore.listContainerItems(ownerID, locationID, CARGO_FLAG, null) || [])
      .filter((item) => item && Number(item.ownerID) === ownerID);
  }
  return itemStore.listCharacterItems(ownerID, { locationID, flagID: CARGO_FLAG }) || [];
}

function itemUnits(item) {
  if (!item) return 0;
  if (Number(item.singleton) > 0) return 1;
  const units = Number(item.stacksize ?? item.quantity);
  return Number.isFinite(units) && units > 0 ? Math.trunc(units) : 0;
}

function needsAmmunitionOrFighters(bot, rung, shipID) {
  if (!rung || !bot || !shipID) return false;
  const plan = (Array.isArray(rung.fitCargoPlan) ? rung.fitCargoPlan : [])
    .filter((entry) => entry && entry.ammunition === true);
  if (plan.length) {
    const isLaser = rung.weaponDoctrine === "laser";
    const cargoItems = readCargoItems(bot.characterID, shipID);
    const unitsByType = new Map();
    for (const item of cargoItems) {
      if (!item) continue;
      const t = Number(item.typeID);
      unitsByType.set(t, (unitsByType.get(t) || 0) + itemUnits(item));
    }
    if (isLaser) {
      try {
        const fitting = require("../fitting/liveFittingState");
        const loaded = typeof fitting.getLoadedChargeItems === "function"
          ? fitting.getLoadedChargeItems(bot.characterID, shipID) || []
          : [];
        for (const ch of loaded) {
          if (ch) unitsByType.set(Number(ch.typeID), (unitsByType.get(Number(ch.typeID)) || 0) + itemUnits(ch));
        }
      } catch (_) {}
      if (plan.every((entry) => (unitsByType.get(Number(entry.typeID)) || 0) >= 1)) {
        return false;
      }
    }
    let planned = 0;
    let aboard = 0;
    for (const entry of plan) {
      planned += Number(entry.quantity) || 0;
      aboard += unitsByType.get(Number(entry.typeID)) || 0;
    }
    if (aboard < planned * RESTOCK_BELOW) return true;
  }

  if (Array.isArray(rung.fighterTypeIDs) && rung.fighterTypeIDs.length > 0) {
    try {
      const itemStore = require("../inventory/itemStore");
      const allOnShip = itemStore.listCharacterItems(bot.characterID, { locationID: Number(shipID) }) || [];
      let totalFighters = 0;
      for (const item of allOnShip) {
        if (item && Number(item.categoryID) === 87) totalFighters += itemUnits(item);
      }
      const charState = require("../character/characterState");
      const readChar = charState.peekCharacterRecord || charState.readSharedCharacterRecord || charState.getCharacterRecord;
      const charRecord = readChar(bot.characterID) || {};
      if (!charRecord.stationID && !charRecord.structureID && Number(charRecord.solarSystemID) > 0) {
        const scene = require("../../space/runtime").scenes.get(Number(charRecord.solarSystemID));
        if (scene && scene.dynamicEntities instanceof Map) {
          for (const ent of scene.dynamicEntities.values()) {
            if (ent && Number(ent.categoryID) === 87 && Number(ent.controllerID) === Number(shipID)) {
              totalFighters += Math.max(1, Number(ent.squadronSize) || 1);
            }
          }
        }
      }
      if (totalFighters < Math.ceil(rung.fighterTypeIDs.length * 0.5)) return true;
    } catch (_) {}
  }
  return false;
}

// The Tech I module of the same kind, for any Tech II or faction module the
// market has none of ("Nanofiber Internal Structure II" -> "... I", "Caldari
// Navy Small Shield Extender" -> "Small Shield Extender I"): the same group,
// published, ending in " I", and the longest shared tail of the name. Found
// once per type.
const techOneCache = new Map();
// Published "... I" modules by group, built once (one copy of the type list,
// not one per unsold module).
let techOneByGroup = null;
function techOneGroups(registry) {
  if (techOneByGroup) return techOneByGroup;
  techOneByGroup = new Map();
  for (const candidate of registry.listItemTypes() || []) {
    const name = String(candidate.name || "");
    if (candidate.published === false || !/ I$/.test(name) || /Blueprint/.test(name)) continue;
    const groupID = Number(candidate.groupID) || 0;
    if (!techOneByGroup.has(groupID)) techOneByGroup.set(groupID, []);
    techOneByGroup.get(groupID).push({ typeID: Number(candidate.typeID), name });
  }
  return techOneByGroup;
}
function techOneVariant(typeID) {
  const id = Number(typeID) || 0;
  if (techOneCache.has(id)) return techOneCache.get(id);
  let found = 0;
  try {
    const registry = require("../inventory/itemTypeRegistry");
    const type = registry.resolveItemByTypeID(id);
    const name = String((type && (type.name || type.typeName)) || "");
    const groupID = Number(type && type.groupID) || 0;
    if (name && groupID && !/ I$/.test(name)) {
      const words = name.replace(/ (II|III|IV)$/, "").split(/\s+/);
      let best = null;
      for (const candidate of techOneGroups(registry).get(groupID) || []) {
        if (candidate.typeID === id) continue;
        const other = candidate.name;
        const otherWords = other.replace(/ I$/, "").split(/\s+/);
        let shared = 0;
        while (shared < words.length && shared < otherWords.length && words[words.length - 1 - shared] === otherWords[otherWords.length - 1 - shared]) shared += 1;
        const exact = shared === otherWords.length;
        const score = shared * 10 + (exact ? 5 : 0) - Math.abs(otherWords.length - shared);
        if (shared > 0 && (!best || score > best.score)) best = { id: Number(candidate.typeID), score };
      }
      found = best ? best.id : 0;
    }
  } catch (_) { found = 0; }
  if (techOneCache.size > 2000) techOneCache.clear();
  techOneCache.set(id, found);
  return found;
}

function substituteUnavailableModule(operation, unavailableTypeID) {
  if (!operation || !Array.isArray(operation.moduleTypeIDs)) return 0;
  const fallbacks = MODULE_SUBSTITUTIONS[Number(unavailableTypeID)] || [techOneVariant(unavailableTypeID)].filter(Boolean);
  if (!fallbacks || !fallbacks.length) return 0;
  const replacementID = fallbacks[0];
  let replaced = 0;
  operation.moduleTypeIDs = operation.moduleTypeIDs.map((id) => {
    if (Number(id) === Number(unavailableTypeID)) {
      replaced += 1;
      return replacementID;
    }
    return id;
  });
  return replaced > 0 ? replacementID : 0;
}

module.exports = {
  DOCTRINES,
  COMBAT_ROLES,
  T,
  MODULE_SUBSTITUTIONS,
  ammunitionTypeIDs,
  capitalBranchForPilot,
  doctrineForPilot,
  getDoctrineCatalog,
  getSmartCatalog: getDoctrineCatalog,
  getSubcapitalCombatRungs,
  isCapitalEligibleEnvironment,
  mergeRoleRungs,
  needsAmmunitionOrFighters,
  selectPilotLadder,
  substituteUnavailableModule,
  techOneVariant,
};
