"use strict";

const { isMainThread, parentPort } = require("node:worker_threads");

const PLANET_RESOURCE_MAX_VALUE = 1.21;
const MAX_DISPLAY_QUALITY = 154;
const RESOURCE_LAYER_VERSION = 1;
const RESOURCE_RECORD_VERSION = 2;
const RESOURCE_LAYER_HOTSPOT_MIN = 6;
const RESOURCE_LAYER_HOTSPOT_SPREAD = 4;
const RESOURCE_DEPLETION_RECOVERY_HOURS = 96;
const FILETIME_UNIX_EPOCH_OFFSET = 116444736000000000n;
const RADIUS_DRILL_AREA_MIN = 0.01;
const RADIUS_DRILL_AREA_MAX = 0.05;

const RANKING_SPECIALTIES = ["all", "trade", "industry", "planetary", "security", "piracy", "sovereignty", "exploration", "unassigned"];
const RANKING_METRICS = ["isk", "kills", "skill-points"];
const RANKING_VICTIMS = ["pvp", "npc", "structure", "all-confirmed"];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function normalizeInteger(value, fallback = 0) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? Math.trunc(numericValue) : fallback;
}

function normalizeReal(value, fallback = 0) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : fallback;
}

function normalizePositiveInteger(value) {
  const numericValue = Math.trunc(Number(value));
  return Number.isSafeInteger(numericValue) && numericValue > 0 ? numericValue : 0;
}

function nonnegativeSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function normalizeLongitude(value) {
  const tau = Math.PI * 2;
  const rawValue = normalizeReal(value, 0);
  const wrapped = rawValue % tau;
  return wrapped < 0 ? wrapped + tau : wrapped;
}

function normalizeLatitude(value) {
  return clamp(normalizeReal(value, 0), 0, Math.PI);
}

function normalizeSurfacePoint(latitude, longitude) {
  return {
    latitude: normalizeLatitude(latitude),
    longitude: normalizeLongitude(longitude),
  };
}

function sphericalDistance(left, right) {
  const deltaLongitude = normalizeLongitude(left.longitude - right.longitude);
  const shortestDelta = deltaLongitude > Math.PI
    ? (Math.PI * 2) - deltaLongitude
    : deltaLongitude;
  const cosineDistance = (
    Math.cos(left.latitude) * Math.cos(right.latitude) +
    Math.sin(left.latitude) * Math.sin(right.latitude) * Math.cos(shortestDelta)
  );
  return Math.acos(clamp(cosineDistance, -1, 1));
}

function angularDistance(left, right) {
  const cosine = Math.sin(left.latitude) * Math.sin(right.latitude) +
    Math.cos(left.latitude) * Math.cos(right.latitude) * Math.cos(left.longitude - right.longitude);
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

function stableHash(parts = []) {
  let hash = 2166136261;
  const source = parts.map((part) => String(part)).join(":");
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function hashRatio(parts = []) {
  return stableHash(parts) / 0xffffffff;
}

function filetimeToUnixMs(value, fallbackMs = Date.now()) {
  if (value === null || value === undefined || value === "") {
    return fallbackMs;
  }
  try {
    const filetime = typeof value === "bigint" ? value : BigInt(String(value));
    return Number((filetime - FILETIME_UNIX_EPOCH_OFFSET) / 10000n);
  } catch {
    return fallbackMs;
  }
}

function getDepletionEventFactor(event, nowMs = Date.now()) {
  const expiryMs = filetimeToUnixMs(event && event.expiryTime, nowMs);
  if (nowMs <= expiryMs) {
    return 1;
  }
  const hoursSinceExpiry = Math.max(0, (nowMs - expiryMs) / (60 * 60 * 1000));
  return Math.exp(-hoursSinceExpiry / RESOURCE_DEPLETION_RECOVERY_HOURS);
}

function normalizeHeads(heads = []) {
  return (Array.isArray(heads) ? heads : [])
    .map((head) => (Array.isArray(head) ? head : []))
    .map((head) => [
      normalizeInteger(head[0], 0),
      normalizeReal(head[1], 0),
      normalizeReal(head[2], 0),
    ]);
}

function normalizeResourceLayer(layer = {}) {
  const normalizedLayer = layer && typeof layer === "object" && !Array.isArray(layer) ? { ...layer } : {};
  normalizedLayer.version = normalizeInteger(normalizedLayer.version, 0);
  normalizedLayer.resourceTypeID = normalizeInteger(normalizedLayer.resourceTypeID, 0);
  normalizedLayer.seed = normalizeInteger(normalizedLayer.seed, 0);
  normalizedLayer.quality = normalizeInteger(normalizedLayer.quality, 0);
  normalizedLayer.background = clamp(normalizeReal(normalizedLayer.background, 0), 0, PLANET_RESOURCE_MAX_VALUE);
  normalizedLayer.hotspots = (Array.isArray(normalizedLayer.hotspots) ? normalizedLayer.hotspots : [])
    .map((hotspot) => ({
      latitude: normalizeLatitude(hotspot && hotspot.latitude),
      longitude: normalizeLongitude(hotspot && hotspot.longitude),
      radius: clamp(normalizeReal(hotspot && hotspot.radius, 0.2), 0.01, Math.PI),
      amplitude: clamp(normalizeReal(hotspot && hotspot.amplitude, 0), 0, PLANET_RESOURCE_MAX_VALUE),
    }));
  normalizedLayer.depletionEvents = (Array.isArray(normalizedLayer.depletionEvents) ? normalizedLayer.depletionEvents : [])
    .map((event) => ({
      installTime: event && event.installTime ? String(event.installTime) : null,
      expiryTime: event && event.expiryTime ? String(event.expiryTime) : null,
      headRadius: clamp(
        normalizeReal(event && event.headRadius, RADIUS_DRILL_AREA_MIN),
        RADIUS_DRILL_AREA_MIN,
        RADIUS_DRILL_AREA_MAX,
      ),
      depletionRadius: clamp(normalizeReal(event && event.depletionRadius, 0.15), 0.01, Math.PI),
      strength: clamp(normalizeReal(event && event.strength, 0), 0, PLANET_RESOURCE_MAX_VALUE),
      heads: normalizeHeads(event && event.heads),
    }))
    .filter((event) => event.strength > 0 && event.heads.length > 0);
  return normalizedLayer;
}

function normalizeResourceTypeIDs(resourceTypeIDs = []) {
  return [...new Set(
    (Array.isArray(resourceTypeIDs) ? resourceTypeIDs : [])
      .map((typeID) => normalizeInteger(typeID, 0))
      .filter((typeID) => typeID > 0),
  )].sort((left, right) => left - right);
}

function buildResourceQuality(planetMeta, resourceTypeID, index) {
  const planetID = normalizeInteger(planetMeta && planetMeta.planetID, 0);
  const planetTypeID = normalizeInteger(planetMeta && planetMeta.typeID, 0);
  const security = Number(planetMeta && planetMeta.security);
  const securityBonus = Number.isFinite(security) ? clamp(1 - security, 0, 1.25) * 22 : 10;
  const noise = hashRatio([planetID, planetTypeID, resourceTypeID, "quality"]);
  const spread = 42 + noise * 78 + securityBonus + index * 2.5;
  return Math.round(clamp(spread, 18, MAX_DISPLAY_QUALITY));
}

function buildResourceHotspot(planetMeta, resourceTypeID, quality, index, hotspotIndex) {
  const planetID = normalizeInteger(planetMeta && planetMeta.planetID, 0);
  const planetTypeID = normalizeInteger(planetMeta && planetMeta.typeID, 0);
  const seedParts = [planetID, planetTypeID, resourceTypeID, index, hotspotIndex, "resource-hotspot"];
  const qualityScale = clamp(quality / MAX_DISPLAY_QUALITY, 0.08, 1);
  return {
    latitude: Number((hashRatio([...seedParts, "latitude"]) * Math.PI).toFixed(6)),
    longitude: Number((hashRatio([...seedParts, "longitude"]) * Math.PI * 2).toFixed(6)),
    radius: Number((0.16 + hashRatio([...seedParts, "radius"]) * 0.34).toFixed(6)),
    amplitude: Number(((0.24 + hashRatio([...seedParts, "amplitude"]) * 0.94) * qualityScale).toFixed(6)),
  };
}

function buildResourceLayer(planetMeta, resourceTypeID, quality, index) {
  const planetID = normalizeInteger(planetMeta && planetMeta.planetID, 0);
  const planetTypeID = normalizeInteger(planetMeta && planetMeta.typeID, 0);
  const solarSystemID = normalizeInteger(planetMeta && planetMeta.solarSystemID, 0);
  const seed = stableHash([planetID, planetTypeID, solarSystemID, resourceTypeID, "resource-layer"]);
  const qualityScale = clamp(quality / MAX_DISPLAY_QUALITY, 0.08, 1);
  const hotspotCount = RESOURCE_LAYER_HOTSPOT_MIN +
    Math.floor(hashRatio([seed, "hotspot-count"]) * RESOURCE_LAYER_HOTSPOT_SPREAD);
  const hotspots = [];
  for (let hotspotIndex = 0; hotspotIndex < hotspotCount; hotspotIndex += 1) {
    hotspots.push(buildResourceHotspot(planetMeta, resourceTypeID, quality, index, hotspotIndex));
  }
  return {
    version: RESOURCE_LAYER_VERSION,
    resourceTypeID,
    seed,
    quality,
    background: Number((qualityScale * (0.08 + hashRatio([seed, "background"]) * 0.08)).toFixed(6)),
    hotspots,
    depletionEvents: [],
  };
}

function buildLayerFromPlanetMeta(planetMeta, resourceTypeID, resourceTypeIDs = []) {
  const normalizedTypeIDs = normalizeResourceTypeIDs(
    Array.isArray(resourceTypeIDs) && resourceTypeIDs.length ? resourceTypeIDs : [resourceTypeID],
  );
  const targetID = normalizeInteger(resourceTypeID, 0);
  const index = Math.max(0, normalizedTypeIDs.indexOf(targetID));
  const quality = buildResourceQuality(planetMeta, targetID, index);
  return {
    version: RESOURCE_RECORD_VERSION,
    layer: buildResourceLayer(planetMeta, targetID, quality, index),
  }.layer;
}

function createLayerEvaluator(layer, nowMs, abundanceMultiplier) {
  if (!layer || typeof layer !== "object" || Array.isArray(layer)) {
    return () => 0;
  }
  const normalizedLayer = normalizeResourceLayer(layer);
  const hotspots = normalizedLayer.hotspots.map((hotspot) => ({
    latitude: hotspot.latitude,
    longitude: hotspot.longitude,
    twoRadiusSq: 2 * Math.max(0.01, hotspot.radius) ** 2,
    amplitude: hotspot.amplitude,
  }));
  const activeEvents = [];
  for (const event of normalizedLayer.depletionEvents) {
    const timeFactor = getDepletionEventFactor(event, nowMs);
    if (timeFactor < 0.01) continue;
    const twoRadiusSq = 2 * Math.max(0.01, event.depletionRadius) ** 2;
    const weightedStrength = event.strength * timeFactor;
    const heads = event.heads.map((head) => normalizeSurfacePoint(head[1], head[2]));
    activeEvents.push({ weightedStrength, twoRadiusSq, heads });
  }
  const mult = Number.isFinite(abundanceMultiplier) && abundanceMultiplier > 0 ? abundanceMultiplier : 1;
  return (latitude, longitude) => {
    const point = normalizeSurfacePoint(latitude, longitude);
    let value = normalizedLayer.background;
    for (let i = 0; i < hotspots.length; i += 1) {
      const hotspot = hotspots[i];
      const distance = sphericalDistance(point, hotspot);
      value += hotspot.amplitude * Math.exp(-(distance * distance) / hotspot.twoRadiusSq);
    }
    for (let i = 0; i < activeEvents.length; i += 1) {
      const event = activeEvents[i];
      for (let j = 0; j < event.heads.length; j += 1) {
        const distance = sphericalDistance(point, event.heads[j]);
        value -= event.weightedStrength * Math.exp(-(distance * distance) / event.twoRadiusSq);
      }
    }
    return clamp(value, 0, PLANET_RESOURCE_MAX_VALUE) * mult;
  };
}

function solveColonySpot(evalAt, near = null, maxAngularDistance = 0) {
  let best = { value: -1, latitude: Math.PI / 2, longitude: Math.PI };
  const origin = near && typeof near === "object"
    ? { latitude: Number(near.latitude) || 0, longitude: Number(near.longitude) || 0 }
    : null;
  const maxDist = Math.max(0, Number(maxAngularDistance) || 0);
  const sample = (latitude, longitude) => {
    latitude = Math.min(Math.PI - 0.2, Math.max(0.2, latitude));
    longitude = (longitude + 2 * Math.PI) % (2 * Math.PI);
    const point = { latitude, longitude };
    if (origin && maxDist > 0 && angularDistance(origin, point) > maxDist) return;
    const value = Number(evalAt(latitude, longitude)) || 0;
    if (value > best.value) best = { value, latitude, longitude };
  };
  for (let i = 1; i < 24; i += 1) {
    for (let j = 0; j < 48; j += 1) sample((Math.PI * i) / 24, (2 * Math.PI * j) / 48);
  }
  let step = Math.PI / 24;
  for (let pass = 0; pass < 5; pass += 1) {
    const center = { ...best };
    for (let lat = -1; lat <= 1; lat += 1) {
      for (let lon = -1; lon <= 1; lon += 1) {
        sample(center.latitude + lat * step, center.longitude + lon * step);
      }
    }
    step /= 2;
  }
  if (best.value <= 0 && origin) {
    return solveColonySpot(evalAt, null, 0);
  }
  return best;
}

function colonyFindBestSpot(payload = {}) {
  const layer = payload.layer && typeof payload.layer === "object"
    ? payload.layer
    : payload.planetMeta
      ? buildLayerFromPlanetMeta(payload.planetMeta, payload.resourceTypeID, payload.resourceTypeIDs)
      : null;
  if (!layer) {
    return { value: 0, latitude: Math.PI / 2, longitude: Math.PI };
  }
  const nowMs = normalizeInteger(payload.nowMs, Date.now());
  const abundanceMultiplier = Number(payload.abundanceMultiplier);
  const evalAt = createLayerEvaluator(layer, nowMs, abundanceMultiplier);
  return solveColonySpot(evalAt, payload.near || null, payload.maxAngularDistance || 0);
}

function industryEvaluateCandidates(payload = {}) {
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  const cycleRuns = Math.max(0, Math.trunc(Number(payload.cycleRuns) || 0));
  const maxSpend = Number(payload.maxSpend) || 0;
  const structureFacility = payload.structureFacility === true;
  const rawCap = payload.structureTransportCapacity;
  const transportCap = rawCap === null || rawCap === undefined || !Number.isFinite(Number(rawCap))
    ? Infinity
    : Number(rawCap);
  const planMaxBlueprintIsk = Number.isFinite(Number(payload.planMaxBlueprintIsk))
    ? Number(payload.planMaxBlueprintIsk)
    : 10_000_000;
  const listUndercut = Number.isFinite(Number(payload.listUndercut)) && Number(payload.listUndercut) > 0
    ? Number(payload.listUndercut)
    : 0.98;

  const options = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const blueprintTypeID = normalizePositiveInteger(candidate.blueprintTypeID);
    const productTypeID = normalizePositiveInteger(candidate.productTypeID);
    if (!blueprintTypeID || !productTypeID) continue;
    if (structureFacility && Number(candidate.productCategoryID) === 6) continue;
    const blueprintCost = candidate.blueprintCost === null || candidate.blueprintCost === undefined
      ? null
      : Number(candidate.blueprintCost);
    if (blueprintCost === null || !Number.isFinite(blueprintCost) || blueprintCost > planMaxBlueprintIsk) continue;

    let materialCost = 0;
    let available = true;
    let maxRunsByStock = Infinity;
    for (const material of Array.isArray(candidate.materials) ? candidate.materials : []) {
      const required = Number(material && material.quantity) || 0;
      const have = Math.max(0, Number(material && material.owned) || 0);
      const valuation = Number(material && material.askPrice) || Number(material && material.bidPrice) || 0;
      const offered = Math.max(0, Number(material && material.askQuantity) || 0);
      if (!(required > 0) || !(valuation > 0) || have + offered < required) {
        available = false;
        break;
      }
      materialCost += required * valuation;
      maxRunsByStock = Math.min(maxRunsByStock, Math.floor((have + offered) / required));
    }
    if (!available) continue;

    const perRun = Number(candidate.perRun) || 1;
    const outputVolume = Math.max(0, Number(candidate.productVolume) || 0) * perRun;
    const maxRunsByTransport = structureFacility
      ? (outputVolume > 0 ? Math.floor(transportCap / outputVolume) : 0)
      : Infinity;
    const budget = maxSpend - blueprintCost;
    const maxRunsByBudget = Math.floor(budget / Math.max(1, materialCost * 1.05));
    const manufacturingTime = Number(candidate.manufacturingTime) || 0;
    const competition = Math.max(0, Number(candidate.competition ?? candidate.competingOrderCount) || 0);

    const productOrders = (Array.isArray(candidate.orders) ? candidate.orders : [])
      .filter((entry) => entry && Number(entry.availableUnits) >= Math.max(Number(entry.min_volume) || 1, perRun))
      .sort((left, right) => Number(right.price) - Number(left.price) || Number(left.order_id) - Number(right.order_id));

    const optionCountBefore = options.length;
    if (productOrders.length) {
      for (const order of productOrders.slice(0, 8)) {
        const availableUnits = Number(order.availableUnits) || 0;
        const maxRunsByBid = Math.max(0, Math.floor(availableUnits / perRun));
        const runs = Math.min(cycleRuns, maxRunsByBid, maxRunsByStock, maxRunsByBudget, maxRunsByTransport);
        if (runs < 1 || runs * perRun < Math.max(1, Number(order.min_volume) || 1)) continue;
        const grossRevenue = runs * perRun * Number(order.price);
        const netRevenue = grossRevenue * 0.925;
        const inputCost = runs * materialCost + blueprintCost;
        const profit = netRevenue - inputCost;
        if (profit <= 0) continue;
        const perHour = profit / Math.max(60, manufacturingTime * runs) * 3600;
        options.push({
          blueprintTypeID,
          productTypeID,
          runs,
          profit,
          perHour,
          iskPerHour: perHour,
          inputCost,
          margin: inputCost > 0 ? profit / inputCost : 1,
          competition,
          order: { ...order },
          maxUnits: Math.min(availableUnits, runs * perRun),
        });
      }
    }

    if (options.length === optionCountBefore) {
      let listingReference = Number(candidate.basePrice) || 0;
      const outsideAskPrice = Number(candidate.outsideAskPrice) || 0;
      if (outsideAskPrice > 0) {
        listingReference = outsideAskPrice * listUndercut;
      }
      if (!(listingReference > 0)) continue;
      const runs = Math.min(cycleRuns, maxRunsByStock, maxRunsByBudget, maxRunsByTransport);
      if (runs < 1) continue;
      const estimatedNetRevenue = runs * perRun * listingReference * 0.925;
      const inputCost = runs * materialCost + blueprintCost;
      const estimatedProfit = estimatedNetRevenue - inputCost;
      if (estimatedProfit <= 0) continue;
      const perHour = estimatedProfit / Math.max(60, manufacturingTime * runs) * 3600;
      options.push({
        blueprintTypeID,
        productTypeID,
        runs,
        profit: estimatedProfit,
        perHour,
        iskPerHour: perHour,
        inputCost,
        margin: inputCost > 0 ? estimatedProfit / inputCost : 1,
        competition,
        order: null,
        maxUnits: runs * perRun,
        estimatedListingPrice: listingReference,
      });
    }
  }

  options.sort((left, right) => right.perHour - left.perHour);
  return { options, evaluatedCount: candidates.length };
}

function scoreSellStationsForPackage(needs, offersByType, stationIsJita) {
  const normalizedNeeds = (Array.isArray(needs) ? needs : [])
    .map((need) => ({
      typeID: Math.trunc(Number(need && need.typeID)) || 0,
      quantity: Math.max(1, Math.trunc(Number(need && (need.quantity !== undefined ? need.quantity : need.units))) || 1),
    }))
    .filter((need) => need.typeID > 0);
  const stations = new Map();
  for (const need of normalizedNeeds) {
    const offers = offersByType instanceof Map
      ? offersByType.get(need.typeID)
      : offersByType && (offersByType[need.typeID] || offersByType[String(need.typeID)]);
    const byStation = new Map();
    for (const offer of Array.isArray(offers) ? offers : []) {
      const stationID = Number(offer && offer.stationID) || 0;
      const quantity = Number(offer && offer.quantity) || 0;
      const price = Number(offer && offer.price) || 0;
      if (!stationID || quantity <= 0 || price <= 0) continue;
      if (!byStation.has(stationID)) byStation.set(stationID, []);
      byStation.get(stationID).push({ quantity, price });
    }
    for (const [stationID, stationOffers] of byStation) {
      let remaining = need.quantity;
      let cost = 0;
      let available = 0;
      for (const offer of stationOffers.sort((left, right) => left.price - right.price)) {
        const quantity = Math.min(remaining, offer.quantity);
        if (quantity <= 0) break;
        cost += quantity * offer.price;
        remaining -= quantity;
        available += quantity;
      }
      const entry = stations.get(stationID) || {
        stationID,
        coverage: 0,
        completeTypes: 0,
        totalTypes: normalizedNeeds.length,
        estimatedCost: 0,
        isJita: Boolean(stationIsJita(stationID)),
      };
      entry.coverage += Math.min(available, need.quantity);
      entry.completeTypes += remaining <= 0 ? 1 : 0;
      entry.estimatedCost += cost;
      stations.set(stationID, entry);
    }
  }
  const totalUnits = normalizedNeeds.reduce((sum, need) => sum + need.quantity, 0);
  return [...stations.values()].map((entry) => ({
    ...entry,
    totalUnits,
    complete: entry.completeTypes === entry.totalTypes,
  })).sort((left, right) =>
    Number(right.complete) - Number(left.complete) ||
    Number(left.isJita) - Number(right.isJita) ||
    right.coverage - left.coverage ||
    left.estimatedCost - right.estimatedCost ||
    left.stationID - right.stationID);
}

function tradePrecomputeHubPlans(payload = {}) {
  const demandList = Array.isArray(payload.demand) ? payload.demand : [];
  const offersByType = payload.offersByType || {};
  const restockShare = Number.isFinite(Number(payload.restockShare)) ? Number(payload.restockShare) : 0.5;
  const maxTypesPerRun = Math.max(1, Math.trunc(Number(payload.maxTypesPerRun) || 15));
  const jitaBuyStationID = normalizePositiveInteger(payload.jitaBuyStationID) || 60003760;

  const jitaSet = new Set(
    (Array.isArray(payload.jitaStationIDs) ? payload.jitaStationIDs : []).map(normalizePositiveInteger).filter(Boolean),
  );
  const offersLookup = (typeID) => (
    offersByType instanceof Map
      ? offersByType.get(typeID)
      : offersByType[typeID] || offersByType[String(typeID)]
  ) || [];
  for (const { typeID } of demandList) {
    for (const offer of offersLookup(typeID)) {
      if (offer && offer.isJita === true) {
        const sid = normalizePositiveInteger(offer.stationID);
        if (sid) jitaSet.add(sid);
      }
    }
  }
  const isJita = (stationID) => jitaSet.has(normalizePositiveInteger(stationID));

  const allHubs = (Array.isArray(payload.allHubStationIDs) ? payload.allHubStationIDs : [])
    .map(normalizePositiveInteger)
    .filter(Boolean);
  const singleHub = normalizePositiveInteger(payload.hubStationID);
  const targetHubs = Array.isArray(payload.hubStationIDs) && payload.hubStationIDs.length
    ? payload.hubStationIDs.map(normalizePositiveInteger).filter(Boolean)
    : singleHub
      ? [singleHub]
      : allHubs;
  const knownAllHubs = [...new Set([...allHubs, ...targetHubs])];

  const plansByHub = {};
  for (const hubStationID of targetHubs) {
    if (!hubStationID || isJita(hubStationID)) {
      plansByHub[hubStationID] = null;
      continue;
    }
    const otherHubIDs = new Set(knownAllHubs.filter((id) => id && id !== hubStationID));
    const bySource = new Map();
    for (const entry of demandList) {
      const typeID = normalizePositiveInteger(entry && entry.typeID);
      const target = Number(entry && entry.target) || 0;
      if (!typeID || target <= 0) continue;
      const offers = offersLookup(typeID);
      const hubStock = offers
        .filter((offer) => normalizePositiveInteger(offer && offer.stationID) === hubStationID)
        .reduce((total, offer) => total + (Number(offer && offer.quantity) || 0), 0);
      if (hubStock >= target * restockShare) continue;

      const usable = offers.filter((offer) =>
        Number(offer && offer.price) > 0 &&
        Number(offer && offer.quantity) > 0 &&
        normalizePositiveInteger(offer && offer.stationID) !== hubStationID,
      );
      const seed = usable
        .filter((offer) => isJita(normalizePositiveInteger(offer.stationID)))
        .sort((left, right) => Number(left.price) - Number(right.price))[0] || null;
      const hub = usable
        .filter((offer) => otherHubIDs.has(normalizePositiveInteger(offer.stationID)) &&
          (!seed || Number(offer.price) < Number(seed.price)))
        .sort((left, right) => Number(left.price) - Number(right.price))[0] || null;
      const source = hub || seed;
      if (!source) continue;

      const srcStationID = normalizePositiveInteger(source.stationID);
      const key = isJita(srcStationID) ? "jita" : srcStationID;
      if (!bySource.has(key)) bySource.set(key, { items: [], value: 0 });
      const group = bySource.get(key);
      const quantity = target - hubStock;
      group.items.push({ typeID, quantity, referencePrice: Number(source.price) });
      group.value += quantity * Number(source.price);
    }

    const best = [...bySource.entries()].sort((left, right) => right[1].value - left[1].value)[0];
    if (!best) {
      plansByHub[hubStationID] = null;
      continue;
    }
    const items = best[1].items.slice(0, maxTypesPerRun);
    let sourceStationID = 0;
    if (best[0] === "jita") {
      const needs = items.map(({ typeID, quantity }) => ({ typeID, quantity }));
      const jitaCandidates = scoreSellStationsForPackage(needs, offersByType, isJita)
        .filter((candidate) => candidate.isJita);
      jitaCandidates.sort((left, right) =>
        Number(right.complete) - Number(left.complete) ||
        right.coverage - left.coverage ||
        left.estimatedCost - right.estimatedCost ||
        left.stationID - right.stationID);
      sourceStationID = normalizePositiveInteger(jitaCandidates[0] && jitaCandidates[0].stationID) || jitaBuyStationID;
    } else {
      sourceStationID = normalizePositiveInteger(best[0]);
    }
    plansByHub[hubStationID] = sourceStationID
      ? { hubStationID, sourceStationID, items }
      : null;
  }

  return singleHub && !Array.isArray(payload.hubStationIDs)
    ? { plansByHub, plan: plansByHub[singleHub] ?? null }
    : { plansByHub };
}

function rankingsBuildBoards(payload = {}) {
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  const walletReady = Boolean(payload.walletReady);
  const observedAtIso = String(payload.observedAtIso || new Date().toISOString());

  const wallets = new Map();
  for (const item of Array.isArray(payload.walletsArray) ? payload.walletsArray : []) {
    if (Array.isArray(item)) {
      wallets.set(Number(item[0]), item[1]);
    } else if (item && typeof item === "object") {
      wallets.set(Number(item.characterID), { value: item.value, observedAt: item.observedAt });
    }
  }

  const killScores = new Map();
  for (const item of Array.isArray(payload.killScoresArray) ? payload.killScoresArray : []) {
    if (Array.isArray(item)) {
      killScores.set(Number(item[0]), item[1]);
    } else if (item && typeof item === "object") {
      killScores.set(Number(item.characterID), item.scores || item);
    }
  }

  const boardsMeta = Array.isArray(payload.boardsMeta) && payload.boardsMeta.length
    ? payload.boardsMeta
    : (() => {
        const list = [];
        for (const metric of RANKING_METRICS) {
          for (const specialty of RANKING_SPECIALTIES) {
            for (const victim of metric === "kills" ? RANKING_VICTIMS : [null]) {
              list.push({ metric, specialty, victim });
            }
          }
        }
        return list;
      })();

  const boards = boardsMeta.map((meta) => ({
    metric: meta.metric,
    specialty: meta.specialty,
    victim: meta.victim ?? null,
    coverage: {
      candidateCount: 0,
      visitedCandidates: 0,
      validValueCount: 0,
      unknownValueCount: 0,
      fallbackValueCount: 0,
    },
    top: [],
  }));

  for (let cIndex = 0; cIndex < candidates.length; cIndex += 1) {
    const row = candidates[cIndex];
    if (!row) continue;
    const wallet = wallets.get(row.characterID);
    const money = wallet ? wallet.value : walletReady ? row.rawCash : null;
    const counts = killScores.get(row.characterID) || { pvp: 0, npc: 0, structure: 0, "all-confirmed": 0 };

    for (let bIndex = 0; bIndex < boards.length; bIndex += 1) {
      const board = boards[bIndex];
      const metric = board.metric;
      if (board.specialty !== "all" && board.specialty !== row.specialty) continue;
      board.coverage.candidateCount += 1;
      board.coverage.visitedCandidates += 1;

      const value = metric === "isk"
        ? money
        : metric === "skill-points"
          ? row.sp
          : counts[board.victim];
      if (!nonnegativeSafeInt(value)) {
        board.coverage.unknownValueCount += 1;
        continue;
      }

      const fallback = metric === "isk" && !wallet;
      board.coverage.validValueCount += 1;
      if (fallback) board.coverage.fallbackValueCount += 1;

      const entry = {
        value,
        row,
        fallback,
        observedAt: metric === "isk"
          ? (wallet ? wallet.observedAt : row.characterObservedAt)
          : metric === "skill-points"
            ? row.skillObservedAt
            : observedAtIso,
      };

      const top = board.top;
      let lo = 0;
      let hi = top.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const other = top[mid];
        if (other.value > value || (other.value === value && other.row.characterID < row.characterID)) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      if (lo < 101) {
        top.splice(lo, 0, entry);
        if (top.length > 101) top.pop();
      }
    }
  }

  return { boards };
}

function killSummarySortBoards(payload = {}) {
  const limit = Number.isInteger(payload.limit) && payload.limit > 0 ? payload.limit : 25;
  const pilotsInput = Array.isArray(payload.pilots) ? payload.pilots : [];
  const corpsInput = Array.isArray(payload.corporations) ? payload.corporations : [];
  const shipsInput = Array.isArray(payload.ships) ? payload.ships : [];

  const pilots = [...pilotsInput]
    .sort((a, b) =>
      ((Number(b.kills ?? b.pvpKills) || 0) - (Number(a.kills ?? a.pvpKills) || 0)) ||
      ((Number(a.losses) || 0) - (Number(b.losses) || 0)) ||
      ((Number(a.characterID) || 0) - (Number(b.characterID) || 0)))
    .slice(0, limit);

  const corporations = [...corpsInput]
    .sort((a, b) =>
      ((Number(b.kills) || 0) + (Number(b.losses) || 0) - (Number(a.kills) || 0) - (Number(a.losses) || 0)) ||
      ((Number(a.corporationID) || 0) - (Number(b.corporationID) || 0)))
    .slice(0, limit);

  const ships = [...shipsInput]
    .sort((a, b) =>
      ((Number(b.lost) || 0) - (Number(a.lost) || 0)) ||
      ((Number(a.typeID) || 0) - (Number(b.typeID) || 0)))
    .slice(0, limit);

  return { pilots, corporations, ships };
}

const TASKS = {
  colonyFindBestSpot,
  industryEvaluateCandidates,
  tradePrecomputeHubPlans,
  rankingsBuildBoards,
  killSummarySortBoards,
};

function runTaskSync(task, payload) {
  const handler = TASKS[String(task || "")];
  if (typeof handler !== "function") {
    const error = new Error(`Unknown compute worker task: ${String(task)}`);
    error.code = "COMPUTE_TASK_UNKNOWN";
    throw error;
  }
  return handler(payload);
}

if (!isMainThread && parentPort) {
  parentPort.on("message", (message) => {
    const id = message && message.id;
    try {
      const result = runTaskSync(message && message.task, message && message.payload);
      parentPort.postMessage({ id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: {
          message: String(error && error.message || error || "COMPUTE_WORKER_FAILED"),
          code: error && error.code ? String(error.code) : undefined,
        },
      });
    }
  });
}

module.exports = {
  runTaskSync,
  colonyFindBestSpot,
  industryEvaluateCandidates,
  tradePrecomputeHubPlans,
  rankingsBuildBoards,
  killSummarySortBoards,
};
