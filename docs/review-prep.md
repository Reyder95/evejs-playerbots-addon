# Full codebase review: preparation

Prepared 2026-11-30 (night), at commit after `4a8780a`, for an end-to-end
review before publishing. Read with `docs/handoff-ai.md` (state, rules,
decisions) and `CHANGELOG.md` (what changed and why).

## 1. What is being reviewed

| Part | Where | Size |
| --- | --- | --- |
| Playerbots runtime (server overlay) | `integration/server/server/src/services/playerbots/` | 136 files, ~71,600 lines |
| Stock EveJS files the overlay replaces | 58 files under `integration/server/` (list: `integration/manifest.json`, entries with `baseSha256` outside `services/playerbots/`) | merged by hand on each EveJS release |
| Docker add-on (dashboard, brain, step driver, installer) | `addons/playerbots/` | 44 files |
| Windows native package | `windows-native/`, `tools/playerbots/build-windows-native.py` | overlay + history |
| Windows helpers | `tools/playerbots/windows-helpers/` (deployed to `C:\EVE\playerbots-tools\`) | 5 files |
| Tests | `tests/*.cjs` | 83 files, 347 tests (`EVEJS_ROOT=<release + overlay>` for the ones that load stock modules) |

Largest runtime files (review in slices): OperationRuntime 8.2k lines,
DirectorRuntime 3.3k, CombatRuntime 2.8k, IndustryCycleRuntime 2.7k,
StructureRuntime 2.5k, FleetCommandRuntime 2.4k, SpaceRuntime 2.2k,
AutonomyRuntime 2.0k.

## 2. Suggested review order (by how a bot's life flows)

1. **Persistence and scheduling** (everything rests on it): `gameStore/index.js`,
   `gameStore/sqliteStore.js`, `scheduler/durableScheduler*.js`,
   `scheduler/productionSchedulerRuntime.js`, `playerBotAutonomyRuntime.js`,
   `playerBotTaskRuntime.js`, `playerBotDormancyRuntime.js`.
2. **Director and work assignment**: `playerBotDirectorRuntime.js`,
   `playerBotDirectorPlanner.js`, `playerBotDirectorProcess*.js`,
   `playerBotCapacityRuntime.js`, `playerBotConfigurationRuntime.js`.
3. **Fidelity (live vs on paper)**: `playerBotFidelityRuntime.js`,
   `playerBotQuietTravelRuntime.js`, `playerBotSimJobRuntime.js`,
   `playerBotPaperFightRuntime.js`, `playerBotSpaceRuntime.js` (sessions,
   arrivals, idle docking), `playerBotOnlineCurveRuntime.js`.
4. **Jobs**: OperationRuntime (mining, upgrade, sell, relocate, capsule
   recovery, travel), CombatRuntime + CombatStep + FitTactics, IndustryCycle /
   IndustryChain, Trade / TradeRun, Planetary / Colony, AgentMission,
   Structure, WorldSeed.
5. **Combat and threats**: ThreatResponse, MinerDefense (new), FightBack,
   ThreatSighting (new), LocalDefense*, Engagement, FleetCommand / FleetAttack,
   Grievance.
6. **Fits and progression**: FitCatalog, FitPlanner, FitProgression,
   JobHull, Provisioning, Implant.
7. **Chat and brain**: BrainBridge, ChatRuntime, `addons/playerbots/brain/`.
8. **Diagnostics**: PerfLog, Profiler, PerformanceTelemetry, ProcessTree
   (new), TestCommands (`/playerbots test diag`).
9. **Dashboard and API**: AddonApiRuntime, DashboardRuntime,
   `addons/playerbots/dashboard-server.js`, `dashboard/js/*`.
10. **Packaging and install**: `tools/playerbots/build-*.py`,
    `addons/playerbots/install.py`, `playerbots.py`, manifests, Windows helpers.

## 3. Changed tonight: risk register (verify each)

| Change | Risk to check |
| --- | --- |
| `flushTableSync`/`flushTablesSync`/`flushTable(s)Async` deferred (not refused) in a production owner | Any caller that relied on the data being on disk at return (cross-process readers). Only the add-on calls them. |
| `flushTableDurable("playerBots")` returns at once (no wait for the group save) | Crash loses up to ~2 s of bot state; callers that pair a durable save with a scheduler job (job may exist for an operation not yet on disk after a hard kill). `EVEJS_PLAYER_BOTS_WAIT_FOR_SAVES=1` reverts. |
| Scheduler urgent lane (`payload.urgent`, up to 8 extra slots) | Starvation of non-urgent work while many bots are near players; urgent flag goes stale when a player leaves (recomputed on next schedule). |
| Naps hold until the step runs (30 min grace); boot nap until first step | A lost step job leaves a pilot asleep up to 30 min; `stepped` set grows with roster (bounded by roster size). |
| Miner defense (`playerBotMinerDefenseRuntime.js`) | Flee threshold on shield-tanked barges; highsec CONCORD interplay when fighting players; repeated `respond` per hit (cooldown is in ThreatResponse: 5 s). |
| Combat drones only (`isCombatDroneType`) | Unknown type IDs count as combat (deliberate); logistic drones excluded from engage but still launched by logi code paths? (check FleetCommand/LocalDefense launch sites). |
| Threat sighting (`playerBotThreatSightingRuntime.js`) | False flee in low/null from neutral BCs that are harmless; per-scan cost with 25k roster (iterates roster each 8 s scan). |
| Appear at work site (`appearAtWorkSite`) | `jumpSessionToSolarSystem` with `spawnStateOverride` for a docked bot actor session: session/scene attach, ship state, crimewatch, the stage that follows (`mining`, `to-belt`). |
| Director planner throttles on lag, not batch wall time; corp share ordering | CPU spikes when 26 assignments run per 5 s tick; fairness between specialty and corp keys. |
| Roster growth heap guard (75%) | Seeding at 25k: per-pass O(roster) costs in director snapshot, planning roster, botsInSystem index. |
| Brain settings (local container / remote Ollama), runs as root | Settings file holds the remote API key in the brain volume (mode 0600); `user: "0:0"`; Ollama image pinned `ollama/ollama:0.12.6`; GPU profile on hosts without NVIDIA runtime. |
| Local chat: name matching (3+ letters, accents folded), 10 s reply wait | Common words matching short names ("Ian", "Eve"); a bot named in a busy system answers every time (no per-system limit for mentions). |
| Compute threads: cores - 2, max 6 | Memory per worker thread; tasks that fall back to the game thread. |
| Process view (`playerBotProcessTreeRuntime.js`, dashboard Processes) | Cost of building it every 3 s per open dashboard tab (roster scans in `splitWork`, sessions). |
| Diagnostics: slow table save (>250 ms) and slow group save (>5 s) logs | None functional; confirms where the remaining stalls are. |

## 4. Known not verified here

- `/playerbots test spawn sniper`: the cloud copy has no static game data, so
  the fit search could not be run.
- Everything in game (miners fighting, appearing at belts, sightings, chat
  answers, the Processes page with live data, the brain settings against the
  real Ollama). Needs a rebuild on the live server and a play session.
- Throughput claims (director back to ~25 a tick, steps no longer ~10 s): need
  the perf record after the rebuild.

## 5. Not done (decided or deferred)

- Moving route planning and bot decisions into separate threads/containers:
  route planning is synchronous and cached across many call sites; the
  measured stalls were save waits and full-table diffs, not compute. Revisit
  with the Processes page and the slow-save log lines as evidence.
- Combat anomalies (site instances) do not "appear at site"; they fly live.
- Capsule recovery still flies the pod to market when the local station has
  no hull.

## 6. How to run and check

```
EVEJS_ROOT=<workdir>/combined261130 node --test tests/*.test.cjs
python3 tools/playerbots/build-addon-package.py --compat-root <PRISTINE EveJS release>
python3 tools/playerbots/build-windows-native.py
```

Live check after `C:\EVE\playerbots-tools\RebuildPlayerbots.bat` and 20-30
minutes of play, then `PlayerbotsLogs.bat`:
- `_local\playerbots-perf\perf-*.jsonl`: working share rising toward 90% of
  the roster, steps per minute up, lateness down, holding small.
- `_local\playerbots-logs.txt`: `[DATABASE] Slow save of <table>` and
  `Slow group save` lines name what still holds the game loop.
- `/playerbots test diag` in game: brain row (named, replies, too slow),
  threat sighting row.
- Dashboard: Processes page states; Brain page Model server (Test connection).
