// World: where pilots are (systems), fleets, wars, structures and
// sovereignty (territory). Killmails have their own page (view-killmails.js).

import { getJSON } from "./api.js";
import { $, esc, num, isk, stat, emptyRow, security, corpLogo, pageHead, icon, notice, verdict, rel, devBlock } from "./ui.js";
import { prefs, setPref } from "./prefs.js";

let killboard = null;
let killboardAt = 0;
let wormholes = null;
let wormholesAt = 0;
let wormholesCorp = "";

function tabs(active) {
  const items = [["systems", "Systems", "map-pin"], ["territory", "Territory", "flag"], ["wormholes", "Wormholes", "link"]];
  return `<nav class="tabs" aria-label="World sections">${items.map(([id, label, iconName]) => `<a href="#world${id === "systems" ? "" : `/${id}`}" class="${id === active ? "active" : ""}"${id === active ? ' aria-current="page"' : ""}>${icon(iconName, { size: 18 })}${label}</a>`).join("")}</nav>`;
}

function systemsHtml(summary) {
  const systems = summary.systems || [];
  const total = Number(summary.roster?.total) || 1;
  const limit = Number(summary.systemCapacity?.autonomousBotsPerSystem) || 0;
  const over = systems.filter((s) => s.overAutonomousLimit);
  return `${limit ? notice(`Per-system limit: <strong>${num(limit)}</strong> autonomous pilots. It stops pilots entering space in a full system and makes the director move residents out when it assigns them work. Seeding places new pilots in their race's starter system without checking it, so starter systems can run over while work is off.${over.length ? ` <strong>${num(over.length)} systems are over the limit now.</strong>` : ""}`, "info") : ""}
  <div class="panel"><div class="panel-head"><div><h2>${icon("map-pin")}${num(systems.length)} systems with pilots</h2><p>Where each pilot was last recorded, docked or in space</p></div></div>
  <div class="table-wrap"><table><thead><tr><th>System</th><th>Security</th><th class="num">Online (Total)</th><th>Share of roster</th><th></th></tr></thead><tbody>
  ${systems.map((s) => `<tr><td><strong>${esc(s.systemName)}</strong><span class="sub mono">${esc(s.systemID)}</span></td><td>${security(s.security)}<td class="num">${num(s.onlineCount)} <span class="muted">(${num(s.botCount)})</span></td>
    <td><span class="bar${s.overAutonomousLimit ? " over" : ""}"><i style="width:${Math.max(2, Math.round(s.botCount * 100 / total))}%"></i></span> <span class="muted">${(s.botCount * 100 / total).toFixed(1)}%</span></td>
    <td>${s.overAutonomousLimit ? `<span class="state warn">${num(s.botCount - limit)} over limit</span>` : ""}</td></tr>`).join("") || emptyRow(5, "No pilot locations yet.")}
  </tbody></table></div></div>`;
}

function territoryHtml(summary) {
  const a = summary.activity || {};
  const t = summary.territory || {};
  const fleets = t.fleets || [];
  const wars = t.wars || [];
  const structures = t.structures || [];
  const sov = t.sovereignty || [];
  const systemName = new Map((summary.systems || []).map((s) => [Number(s.systemID), s.systemName]));
  return `<div class="stats">${stat("Fleets", num(a.fleets), `${num(a.botFleetMembers)} pilots · ${num(a.humanFleetMembers)} humans`, "cyan", "users")}${stat("Wars", num(a.activeWars), "active or ending", "red", "target")}${stat("Structures", num(a.structures), `${num(a.lowPowerStructures)} low power · ${num(a.structuresMissingQuantumCore)} without core`, "amber", "corporations")}${stat("Sovereign systems", num(a.claimedSystems), "", "violet", "flag")}</div>
  <div class="panel"><div class="panel-head"><h2>${icon("users")}Fleets</h2></div><div class="table-wrap"><table><thead><tr><th>Fleet</th><th class="num">Members</th><th class="num">Bots</th><th class="num">Humans</th><th>System</th></tr></thead><tbody>
    ${fleets.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td class="num">${num(f.memberCount)}</td><td class="num">${num(f.botMembers)}</td><td class="num">${num(f.humanMembers)}</td><td>${esc(systemName.get(Number(f.solarSystemID)) || (f.solarSystemID ? `System ${f.solarSystemID}` : "—"))}</td></tr>`).join("") || emptyRow(5, "No active fleets.")}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${icon("target")}Wars</h2></div><div class="table-wrap"><table><thead><tr><th>Attacker</th><th>Defender</th><th>Status</th><th>Type</th></tr></thead><tbody>
    ${wars.map((w) => `<tr><td><strong>${esc(w.declaredByName)}</strong></td><td><strong>${esc(w.againstName)}</strong></td><td><span class="state ${w.status === "active" ? "bad" : w.status === "ending" ? "warn" : "idle"}">${esc(w.status)}</span></td><td>${w.mutual ? "Mutual" : "Declared"}</td></tr>`).join("") || emptyRow(4, "No wars.")}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${icon("corporations")}Upwell structures</h2></div><div class="table-wrap"><table><thead><tr><th>Structure</th><th>System</th><th>Power</th><th>Core</th><th>State</th></tr></thead><tbody>
    ${structures.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.solarSystemName || "—")}</td><td><span class="state ${s.upkeep === "full_power" ? "good" : s.upkeep === "low_power" ? "warn" : "bad"}">${esc(String(s.upkeep).replaceAll("_", " "))}</span></td><td>${s.hasQuantumCore ? "Installed" : '<span class="muted">Missing</span>'}</td><td>${esc(String(s.state).replaceAll("_", " "))}</td></tr>`).join("") || emptyRow(5, "No structures.")}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${icon("flag")}Sovereignty</h2></div><div class="table-wrap"><table><thead><tr><th>System</th><th>Alliance</th></tr></thead><tbody>
    ${sov.map((s) => `<tr><td><strong>${esc(s.solarSystemName)}</strong></td><td>${esc(s.allianceName)}</td></tr>`).join("") || emptyRow(2, "No sovereignty claims.")}</tbody></table></div></div>`;
}

// ---------------------------------------------------------------- wormholes
// A chain map in the manner of wormhole mappers: one corporation's charted
// holes with their signature IDs, type, where they lead, mass and life as last
// seen, every system's class, effect, statics and signatures, and the
// corporation's explorers stranded behind a collapsed hole.

function systemBand(system) {
  if (!system || system.wormholeSpace) return "wspace";
  const sec = Number(system.security);
  if (!Number.isFinite(sec)) return "null";
  return sec >= 0.45 ? "high" : sec > 0 ? "low" : "null";
}

function classLabel(system) {
  if (!system) return "";
  if (system.wormholeSpace) return system.classLabel || (system.wormholeClassID ? `C${system.wormholeClassID}` : "W-space");
  const sec = Number(system.security);
  return Number.isFinite(sec) ? sec.toFixed(1) : "";
}

function staticsText(system) {
  return (system && system.statics || []).map((s) => `${s.code}→${s.leadsTo}`).join(" ");
}

const LIFE = { stable: ["good", "stable"], eol: ["warn", "end of life"], critical: ["bad", "< 1 h left"] };
const MASS = { stable: ["good", "stable"], reduced: ["warn", "reduced"], critical: ["bad", "critical"] };

function lifeCell(l) {
  if (!l.alive) return '<span class="state idle">collapsed</span>';
  const [tone, label] = LIFE[l.lifeStatus] || LIFE.stable;
  const since = l.lifeStatus !== "stable" && l.eolSeenAt ? `since ${new Date(l.eolSeenAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  return `<span class="state ${tone}">${label}</span><span class="sub">${esc([l.lifetimeHours ? `${num(l.lifetimeHours)} h type` : "", since].filter(Boolean).join(" · ") || l.age || "")}</span>`;
}

function massCell(l) {
  const [tone, label] = MASS[l.massStatus] || MASS.stable;
  const share = Number(l.totalMass) > 0 ? ` ${Math.round(100 * Number(l.remainingMass) / Number(l.totalMass))}%` : "";
  return `<span class="state ${tone}">${label}${share}</span><span class="sub">${esc(l.shipSize ? `${l.shipSize} ships` : l.maxShipMass || "")}</span>`;
}

// Columns by hops from known space: column 0 is where the scouts scanned
// from, each wormhole leads one column further out.
function layoutWormholes(systems, links) {
  const byID = new Map(systems.map((s) => [s.systemID, s]));
  const adjacent = new Map();
  for (const link of links) {
    for (const [a, b] of [[link.from, link.to], [link.to, link.from]]) {
      if (!adjacent.has(a)) adjacent.set(a, []);
      adjacent.get(a).push(b);
    }
  }
  const linked = [...adjacent.keys()].filter((id) => byID.has(id));
  const layer = new Map();
  const roots = linked.filter((id) => !byID.get(id).wormholeSpace && links.some((l) => l.from === id && Number(l.depth) === 0));
  const queue = (roots.length ? roots : linked.slice(0, 1)).map((id) => { layer.set(id, 0); return id; });
  const visit = () => {
    while (queue.length) {
      const id = queue.shift();
      for (const next of adjacent.get(id) || []) {
        if (!layer.has(next) && byID.has(next)) { layer.set(next, layer.get(id) + 1); queue.push(next); }
      }
    }
  };
  visit();
  for (const id of linked) if (!layer.has(id)) { layer.set(id, 0); queue.push(id); visit(); }
  const columns = [];
  for (const [id, column] of layer) (columns[column] ||= []).push(id);
  const row = new Map();
  columns.forEach((ids, column) => {
    // Under the parents they hang from, to keep links short.
    const weight = (id) => {
      const parents = (adjacent.get(id) || []).filter((other) => layer.get(other) === column - 1 && row.has(other));
      return parents.length ? parents.reduce((sum, other) => sum + row.get(other), 0) / parents.length : 0;
    };
    ids.sort((a, b) => weight(a) - weight(b) || byID.get(a).name.localeCompare(byID.get(b).name));
    ids.forEach((id, index) => row.set(id, index));
  });
  return { layer, row, columns, byID };
}

function linkClass(l) {
  if (!l.alive) return "wh-link dead";
  return ["wh-link", l.massStatus && l.massStatus !== "stable" ? l.massStatus : "", l.lifeStatus && l.lifeStatus !== "stable" ? "eol" : "", l.shipSize === "Frigate" ? "small" : ""].filter(Boolean).join(" ");
}

function wormholeSvg(data) {
  const links = data.links || [];
  if (!links.length) return "";
  const { layer, row, columns, byID } = layoutWormholes(data.systems || [], links);
  const stranded = new Map();
  for (const s of data.stranded || []) (stranded.get(s.systemID) || stranded.set(s.systemID, []).get(s.systemID)).push(s.name);
  const colW = 230, rowH = 72, padX = 20, padY = 26;
  const rows = Math.max(1, ...columns.map((ids) => (ids || []).length));
  const width = padX * 2 + Math.max(1, columns.length) * colW;
  const height = padY * 2 + rows * rowH;
  const at = (id) => ({ x: padX + 8 + layer.get(id) * colW, y: padY + row.get(id) * rowH });
  const paths = links.filter((l) => layer.has(l.from) && layer.has(l.to)).map((l) => {
    const a = at(l.from), b = at(l.to);
    const mx = (a.x + b.x) / 2;
    const title = [`${l.sigID || "?"} ${l.code || ""} → ${l.leadsTo || ""}`, l.kind, `life ${(LIFE[l.lifeStatus] || LIFE.stable)[1]}`, `mass ${(MASS[l.massStatus] || MASS.stable)[1]}`, l.shipSize ? `${l.shipSize} ships` : "", l.alive ? "" : "collapsed", l.reportedByName ? `by ${l.reportedByName}` : ""].filter(Boolean).join(" · ");
    return `<g><title>${esc(title)}</title><path class="${linkClass(l)}" d="M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}"/>` +
      `<text class="wh-link-code" x="${mx}" y="${(a.y + b.y) / 2 - 5}" text-anchor="middle">${esc(l.typeCode || l.code || "")}</text></g>`;
  }).join("");
  const nodes = [...layer.keys()].map((id) => {
    const s = byID.get(id);
    const { x, y } = at(id);
    const lost = stranded.get(id) || [];
    const detail = [classLabel(s), s.effect, staticsText(s)].filter(Boolean).join(" · ");
    return `<g class="wh-node ${systemBand(s)}${lost.length ? " stranded" : ""}"><title>${esc(`${s.name} (${classLabel(s)})${s.region ? ` · ${s.region}` : ""}${s.effect ? ` · ${s.effect}` : ""}${s.scannedAt ? ` · scanned ${new Date(s.scannedAt).toLocaleString()}` : " · not scanned"}${lost.length ? ` · stranded here: ${lost.join(", ")}` : ""}`)}</title>` +
      `<circle cx="${x}" cy="${y}" r="7"/><text x="${x + 13}" y="${y + 1}">${esc(s.name)}</text>` +
      `<text class="sub" x="${x + 13}" y="${y + 15}">${esc(detail)}</text>` +
      `${lost.length ? `<text class="wh-stranded" x="${x + 13}" y="${y + 29}">⚠ ${esc(lost.join(", "))}</text>` : ""}</g>`;
  }).join("");
  return `<div class="wh-map"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Wormhole network map">${paths}${nodes}</svg></div>
  <div class="wh-legend"><span><i class="high"></i>High-sec</span><span><i class="low"></i>Low-sec</span><span><i class="null"></i>Null-sec</span><span><i class="wspace"></i>Wormhole space</span><span><b class="wh-key reduced"></b>Mass reduced</span><span><b class="wh-key critical"></b>Mass critical</span><span><b class="wh-key eol"></b>End of life</span><span><b class="wh-key small"></b>Frigate hole</span><span><b class="wh-key dead"></b>Collapsed</span></div>`;
}

function signatureList(system) {
  const sigs = system.signatures || [];
  if (!sigs.length) return '<span class="muted">none recorded</span>';
  return sigs.map((sig) => `<span class="nowrap"><span class="mono">${esc(sig.sigID || "???")}</span> ${esc(sig.group)}${sig.label && sig.group !== "Wormhole" ? `: ${esc(sig.label)}` : sig.group === "Wormhole" ? ` ${esc(sig.label)}` : ""}${sig.alive === false ? " (gone)" : ""}</span>`).join("<br>");
}

export function wormholePicker(corporations, selected) {
  const list = (corporations || []).filter((c) => Number(c.botCount) > 0);
  return `<select class="field" data-wh="corp" aria-label="Corporation">${list.map((c) =>
    `<option value="${esc(c.corporationID)}"${String(c.corporationID) === String(selected) ? " selected" : ""}>${esc(c.corporationName || c.corporationID)}</option>`).join("")}</select>`;
}

export function wormholesHtml(data) {
  const stats = data.stats || {};
  const links = data.links || [];
  const systems = data.systems || [];
  const stranded = data.stranded || [];
  const byID = new Map(systems.map((s) => [s.systemID, s]));
  const name = (id) => esc(byID.get(id)?.name || `System ${id}`);
  const alive = links.filter((l) => l.alive).length;
  const explorers = data.explorers || [];
  const head = stranded.length
    ? verdict("warn", `${num(stranded.length)} explorer${stranded.length === 1 ? "" : "s"} stranded`, "A hole collapsed behind them. They scan for a way out, then use a filament; a hole this corporation charts into their system gets them out.")
    : !explorers.length
    ? verdict("idle", "No explorers in this corporation", "Corporations staff exploration through their job mix; give one the \"Chart the unknown\" order to lean into it.")
    : !links.length
    ? verdict("idle", "Nothing charted yet", `${explorers.length} explorer(s) in this corporation. Charted wormholes appear here after their first scan.`)
    : verdict("good", `${num(alive)} open wormhole${alive === 1 ? "" : "s"} charted`, `${num(explorers.length)} explorer(s) report into this corporation's map. Hover a link or system for details.`);
  return `${head}
  <div class="stats">${stat("Wormholes", num(links.length), `${num(alive)} open · ${num(links.length - alive)} collapsed`, "violet", "link")}${stat("Systems scanned", num(stats.systemsScanned), `${num(systems.filter((s) => s.wormholeSpace).length)} in wormhole space`, "cyan", "map-pin")}${stat("Sites hacked", num(stats.sitesHacked), `${num(stats.containersOpened)} containers opened`, "amber", "target")}${stat("Explorers", num(explorers.length), `${num(explorers.reduce((sum, e) => sum + Number(e.filaments || 0), 0))} filaments carried · ${num(stats.strandings)} strandings`, "", "users")}</div>
  ${stranded.length ? `<div class="panel"><div class="panel-head"><h2>${icon("alert")}Stranded explorers</h2></div><div class="table-wrap"><table><thead><tr><th>Pilot</th><th>System</th><th>Since</th><th class="num">Scans</th><th class="num">Filaments</th><th>Where</th></tr></thead><tbody>
    ${stranded.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.systemName)}<span class="sub">${esc(byID.get(s.systemID)?.classLabel || "")}</span></td><td>${esc(rel(s.since))}</td><td class="num">${num(s.scans)}</td><td class="num">${num(s.filaments)}</td><td>${s.inSpace ? '<span class="state warn">in space, can be probed</span>' : '<span class="muted">out of sight</span>'}</td></tr>`).join("")}
  </tbody></table></div></div>` : ""}
  <div class="panel"><div class="panel-head"><div><h2>${icon("link")}Chain map</h2><p>What this corporation's explorers have scanned and scouted; links not seen for a day drop off</p></div></div>
    ${wormholeSvg(data) || '<div class="panel-body muted">No wormholes charted yet.</div>'}</div>
  <div class="panel"><div class="panel-head"><h2>${icon("list")}Connections</h2></div><div class="table-wrap"><table><thead><tr><th>Signature</th><th>From</th><th>To</th><th>Type</th><th>Life</th><th>Mass</th><th>Reported</th></tr></thead><tbody>
    ${links.map((l) => `<tr><td class="mono">${esc(l.sigID || "—")}<span class="sub">${esc(l.farSigID ? `far side ${l.farSigID}` : "")}</span></td><td><strong>${name(l.from)}</strong></td><td>${name(l.to)}<span class="sub">${esc(l.leadsTo || "")}</span></td><td class="mono">${esc(l.typeCode || l.code || "—")}<span class="sub">${esc([l.code && l.code !== l.typeCode ? l.code : "", l.kind].filter(Boolean).join(" · "))}</span></td><td>${lifeCell(l)}</td><td>${massCell(l)}</td><td>${esc(l.reportedByName || "—")}<span class="sub">${esc(rel(l.lastSeenAt))}</span></td></tr>`).join("") || emptyRow(7, "No wormholes charted yet.")}
  </tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${icon("map-pin")}Systems</h2></div><div class="table-wrap"><table><thead><tr><th>System</th><th>Class</th><th>Effect</th><th>Statics</th><th>Signatures</th><th class="num">Unresolved</th><th>Scanned</th></tr></thead><tbody>
    ${[...systems].sort((a, b) => String(b.scannedAt || "").localeCompare(String(a.scannedAt || "")) || a.name.localeCompare(b.name)).map((s) => `<tr><td><strong>${esc(s.name)}</strong><span class="sub">${esc(s.region || "")}</span></td><td>${s.wormholeSpace ? esc(classLabel(s)) : security(s.security)}</td><td>${esc(s.effect || "—")}</td><td class="mono">${esc(staticsText(s) || "—")}</td><td>${signatureList(s)}</td><td class="num">${num(s.unresolved)}</td><td>${s.scannedAt ? `${esc(s.scannedByName || "—")}<span class="sub">${esc(rel(s.scannedAt))}</span>` : '<span class="muted">not scanned</span>'}</td></tr>`).join("") || emptyRow(7, "No systems yet.")}
  </tbody></table></div></div>
  ${devBlock("Raw wormhole map", data)}`;
}

function side(category) {
  const c = String(category || "other").toLowerCase();
  const label = { playerbot: "Playerbot", player: "Capsuleer", npc: "NPC", structure: "Structure" }[c] || "Unknown";
  return `<span class="side ${esc(c)}">${label}</span>`;
}

function shipIcon(typeID) {
  const id = Math.trunc(Number(typeID));
  return id > 0 ? `<img src="/api/ship-render?typeID=${id}&amp;size=64" alt="" loading="lazy">` : "";
}

export function killboardHtml(data) {
  const recent = data.recent || [];
  return `<div class="stats">${stat("Killmails", num(data.total), `${num(data.day)} in 24 h · ${num(data.week)} in 7 days`, "cyan", "target")}${stat("Playerbot losses", num(data.playerbotDeaths), `${num(data.playerbotFinalBlows)} playerbot final blows`, "amber", "ship")}${stat("NPC losses", num(data.npcDeaths), `${num(data.npcFinalBlows)} NPC final blows`, "violet", "shield")}${stat("Capsuleer losses", num(data.playerDeaths), `${num(data.pods)} pods`, "red", "user")}</div>
  <div class="panel"><div class="panel-head"><div><h2>${icon("target")}Latest kills</h2><p>NPCs can fly capsuleer hulls; the side comes from the pilot, not the ship</p></div></div><div class="table-wrap"><table>
    <thead><tr><th>When</th><th>Victim</th><th>Ship</th><th>System</th><th>Final blow</th><th class="num">Lost</th></tr></thead><tbody>
    ${recent.map((k) => `<tr><td class="nowrap">${esc(k.time ? new Date(k.time).toLocaleString() : "—")}</td>
      <td>${side(k.victimCategory)} <strong>${esc(k.victimName)}</strong><span class="sub">${esc(k.victimCorporationName || "")}</span></td>
      <td><div class="kill-ship">${shipIcon(k.victimShipTypeID)}<span>${esc(k.victimShipName)}</span></div></td>
      <td>${esc(k.systemName)}</td>
      <td>${side(k.finalCategory)} <strong>${esc(k.finalName)}</strong><span class="sub">${esc(k.finalCorporationName || "")}</span></td>
      <td class="num">${esc(isk(k.iskLost))}</td></tr>`).join("") || emptyRow(6, "No killmails yet.")}</tbody></table></div></div>
  <div class="grid-2">
    <div class="panel"><div class="panel-head"><h2>${icon("users")}Playerbot pilots</h2></div><div class="table-wrap"><table><thead><tr><th>Pilot</th><th class="num">Kills</th><th class="num">Losses</th></tr></thead><tbody>
      ${(data.pilots || []).map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td class="num">${num(p.kills)}</td><td class="num">${num(p.losses)}</td></tr>`).join("") || emptyRow(3, "None yet.")}</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h2>${icon("corporations")}Corporations</h2></div><div class="table-wrap"><table><thead><tr><th>Corporation</th><th class="num">Kills</th><th class="num">NPC kills</th><th class="num">Losses</th></tr></thead><tbody>
      ${(data.corporations || []).map((c) => `<tr><td>${corpLogo(c.corporationID, 16, "corp-logo inline")}<strong>${esc(c.name)}</strong></td><td class="num">${num(c.kills)}</td><td class="num">${num(c.npcKills)}</td><td class="num">${num(c.losses)}</td></tr>`).join("") || emptyRow(4, "None yet.")}</tbody></table></div></div>
  </div>
  <div class="panel"><div class="panel-head"><h2>${icon("ship")}Most destroyed ships</h2></div><div class="table-wrap"><table><thead><tr><th>Ship</th><th class="num">Lost</th></tr></thead><tbody>
    ${(data.ships || []).map((s) => `<tr><td><div class="kill-ship">${shipIcon(s.typeID)}<span>${esc(s.name)}</span></div></td><td class="num">${num(s.lost)}</td></tr>`).join("") || emptyRow(2, "None yet.")}</tbody></table></div></div>`;
}

export async function render(ctx) {
  if (ctx.param === "killboard") {
    location.hash = "#killmails";
    return;
  }
  const tab = ["territory", "wormholes"].includes(ctx.param) ? ctx.param : "systems";
  ctx.setCrumbs([{ label: "World", href: "#world" }, { label: tab[0].toUpperCase() + tab.slice(1) }]);
  const summary = await ctx.loadSummary(false);
  let body;
  let actions = "";
  if (tab === "killboard") {
    if (!killboard || ctx.fresh || Date.now() - killboardAt > 30_000) {
      killboard = await getJSON("/api/kills");
      killboardAt = Date.now();
    }
    body = killboardHtml(killboard);
  } else if (tab === "wormholes") {
    // One corporation at a time: each sees only what its own explorers charted.
    const corps = (summary.corporations || []).filter((c) => Number(c.botCount) > 0);
    if (!corps.some((c) => String(c.corporationID) === wormholesCorp)) {
      let remembered = "";
      try { remembered = String(prefs().wormholeCorp || ""); } catch (_) { remembered = ""; }
      wormholesCorp = corps.some((c) => String(c.corporationID) === remembered) ? remembered : String(corps[0]?.corporationID || "");
      wormholes = null;
    }
    if (!wormholes || ctx.fresh || Date.now() - wormholesAt > 30_000) {
      wormholes = wormholesCorp ? await getJSON(`/api/wormholes?corp=${encodeURIComponent(wormholesCorp)}`) : { stats: {}, links: [], systems: [], explorers: [], stranded: [] };
      wormholesAt = Date.now();
    }
    actions = wormholePicker(corps, wormholesCorp);
    body = wormholesHtml(wormholes);
  } else {
    body = tab === "territory" ? territoryHtml(summary) : systemsHtml(summary);
  }
  $("view").innerHTML = `${pageHead("world", "World", "Where pilots are, what they hold, and who they fight.", actions)}${tabs(tab)}${body}`;
  $("view").querySelectorAll("img").forEach((img) => img.addEventListener("error", () => { img.hidden = true; }, { once: true }));
  $("view").querySelector('[data-wh="corp"]')?.addEventListener("change", (event) => {
    wormholesCorp = event.target.value;
    try { setPref("wormholeCorp", wormholesCorp); } catch (_) { /* per-viewer only */ }
    wormholes = null;
    void render(ctx);
  });
}
