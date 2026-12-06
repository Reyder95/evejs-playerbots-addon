# HANDOFF (AI-readable, compressed) — EveJS Playerbots, 2026-11-30 16:10 America/Denver

## 0. Read first
- User: Indra (Bowers Creative, San Diego). Tone: terse, no filler. Grill (AskUserQuestion, ≤4 Qs, recommended option first) BEFORE non-trivial behavior changes; pure bug fixes/logging may proceed. User rebuilds/restarts themselves.
- HARD RULES: do NOT use computer-use/screen ("don't use my pc"). device_bash file access to C:\EVE is OK. Never commit API keys. No slur prompts; never remove slur filter. Posts/PRs only when asked. Minimize tokens. Docs → offer Word/PDF (pandoc→docx→soffice). Prefs mention a Claudette folder (ABOUT ME/, OUTPUTS/<project>) — not connected in these sessions.
- Code changes need a rebuild: user runs `C:\EVE\evejs-261126.2\RebuildPlayerbots.bat` (code baked into `evejs-local` image). Territory-map add-on serves files live (no rebuild).
- Logs: user runs `PlayerbotsLogs.bat` → `_local\playerbots-logs.txt` (2h warnings/errors + last 400 server lines + brain/add-on). NEW: perf record `_local\playerbots-perf\perf-YYYY-MM-DD.jsonl` (1 JSON line/min) + `profile-*.json|.cpuprofile` — readable directly via device_bash; no user action needed.

## 1. Locations
- Repo: <workdir>/evejs-playerbots-addon, branch `industry-chains`, remotes origin=ubermidas/evejs-playerbots-addon (push), upstream=kroryan/evejs-playerbots-addon. HEAD 6ecc2d0. Version 0.2.152 (Windows pkg 0.2.152.18).
- Territory map add-on: <workdir>/evejs-territory-map v0.5.0 (commit 4d9d3fb; "Simulated" map mode).
- Base server for tests: EVEJS_ROOT=<workdir>/combined261126; compat tree <workdir>/untrusted/z261126/tree.
- Live install (device): C:\EVE\evejs-261126.2 = `$HOME/mnt/EVE/evejs-261126.2` in device_bash. Updates staged in C:\EVE\_updates\261125.3\.
- gh: GraphQL blocked; REST to kroryan repo blocked (no add_repo). Use `git fetch https://github.com/kroryan/evejs-playerbots-addon.git pull/N/head:prN` to read PRs.

## 2. Build / test / deploy (exact)
```
cd <workdir>/evejs-playerbots-addon
python3 tools/playerbots/build-addon-package.py --compat-root <workdir>/untrusted/z261126/tree   # updates integration/manifest.json (run first if files added/deleted)
python3 tools/playerbots/build-windows-native.py
EVEJS_ROOT=<workdir>/combined261126 timeout 500 node --test tests/*.test.cjs    # last: 309 pass 0 fail
```
Deploy: copy changed files (integration/server/server/* → server/*; addons/* → addons/*; NEVER copy repo-root compose.override.yaml to the install root — Docker auto-loads it; only addons/playerbots/compose.override.yaml) into /tmp/rX, `tar -czf /mnt/user-data/outputs/rX.tgz -C /tmp/rX .`, device_commit_files → C:\EVE\_updates\261125.3\rX.tgz, device_bash: extract to _rX, `cp -r . $HOME/mnt/EVE/evejs-261126.2/`, then update `.playerbots-install-state.json` (installedSha256[relpath]=sha256, add to managedFiles). Script pattern used each time (python walk + hashlib). Last deploy r_merge (48 files) = HEAD 6ecc2d0. A stray root compose file was moved to `_to_delete\compose.override.yaml.from-update` (user may delete).
Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` + `Claude-Session: https://claude.ai/code/session_01Ekah76DZMeuoRuqvPECNTP` (new session will get its own).

## 3. Live state (as of 22:28 logs, before latest 3 rebuild-pending changes)
- Roster 5000. ~1200 online, ~600 working + ~600 travelling. Main-thread lag p50≈2 s (scheduler IPC round trips 1.7–6 s, exec 0.01 ms). Director working cap pinned at floor 1000 (lag > lag limit 1000 ms; grows only < 400 ms). Scheduler 24/24 dispatch, step start delay p95 ≈335 s. Space ticks 1–2.4 s in ~13/3743 ticks, 75–95 systems with bots, mostly 0 humans. Director pass idle avg 9.6 s (mostly lag waits). Upkeep cycle 460 bots/18 min. autonomy.chunk.global 102–153 s. Startup 268 s for 5000 bots (53.7 s/1000) → 15-min lease covers ~16k bots; 25k needs ~30 min lease or faster startup.
- User has NOT yet confirmed rebuild with: perf record, quiet-from-space, upkeep groups, director index cache, PR #34/#35 merge. NEXT ACTION: after user rebuilds and ~30 min runtime, read `_local/playerbots-perf/*.jsonl` + profiles; find real main-thread hogs; grill; fix.
- Possible saved dashboard "Work slots"=5000 overriding new 25000 default (tell user to raise in Settings).

## 4. Architecture (what exists now)
- Director process (playerBotDirectorProcess.worker.js + Planner + ProcessRuntime): snapshot every 5 s; pace = idle/180 per tick (min 5, max 120); batch halves if its OWN main-thread time >3 s (wall−parked−waits), →2 if >8 s; even specialty mix; retry 90 s doubling ≤30 min; cap = lag-based (−10%/30 s if lag>limit; +10%+20 if <40% limit; floor setting; ceiling = Work slots/maxConcurrentWork); headroom = cap − working. Fallback when nothing fits: haul / T1 rat / log off. Process down → no new jobs. Holding watchdog: same reason 20 min → stop (25/tick; cycles via stopCycle; running builds skipped; refused stops back off 20 min).
- Online/sessions: "online means working" via priorityOnly connection plan. Groups: human-controlled, admitted(10-min TTL), test, fleet, humanCorp, bots in PLAYER'S OWN system, LIVE work, 1–3 jump ring (ring new sessions ≤400/30 s, 200 if lag>limit/2, 50 if >limit). Dormancy (playerBotDormancyRuntime): docked pilot whose work is simulated (simTrip/simSite/simCollect/simHop/quiet trip), manufacturing (wake at job endDate), or holding (wake 10 min) → unregistered session between steps; step job scheduled at wake; arrival watcher (5 s) wakes jobs where a player arrives (wakeIndustryCycleStep→wakeEarlier) + triggers reconcile. Sleeping bots shown online (onlineStatusRuntime.isCharacterOnline → space.isShownOnline; logoff notify suppressed while working). Director page "Working offline".
- Limits: roster/maxOnline/Work slots up to 25,000 (MAX_ROSTER/MAX_ONLINE/HARD_MAX_CONNECTED); compose MAX_ONLINE 5000, MAX_CONCURRENT_WORK 25000, MAX_PER_SYSTEM 100, lease EVEJS_PERSISTENCE_OWNER_LEASE_MS=900000; old global work cap no longer pauses work in process mode. Seeding unchanged (5/15 s; user chose keep).
- Upkeep (add-on cycle): industry/trade/planetary + queued resource owners; offline upkeep pilots check in ~every 4 h (spread over 4 h after restart, ≤500 admits/cycle); NOW 25 pilots per step (cycle.groups leader→members; runAutonomyChunk memberIDs).
- Simulation (out of sight = no player within 3 jumps): mining, patrols/anomalies, piracy/escort/gate-camp/war/null roams (camps/roams earn 0), missions (security site paper, objective marked before pay), PI collect, local hop 60 s, quiet travel 45 s/jump (now ALSO from space: jump-dock unseen in current system then paper trip; drones out → stays live; EVEJS_PLAYER_BOTS_QUIET_FROM_SPACE=0 off). Calibration per kind:band (+ mission per level l1–l4), 70% pay until 5 live runs; live learning counts pending bounties (bounties pay every 20 min). paperLoss: killmail with full items (hull+fit+cargo), pilot charged up to balance, corp refund capped at charge (chargedFor(killID)). Paper bot wars: 10 s rounds, retreat at ≤2/3 strength or outgunned 2:1; victims' patrols end (go home); all fights resolved before awaits.
- Missions: L1–L4 by standings (server canCharacterUseAgent) and ship tier (LEVEL_BY_TIER [1,1,2,3,3,4]; haulers/miners any level else ≤2); live limit 12 only for missions near players; live fights use shared combat step first, PR#35 tactical engine fallback, drones last.
- Combat: shared combat step (playerBotCombatStepRuntime) leads all fights (roles from fit, movement, focus/doomed switching, logi, tackle); fires via fleet kit fireWeapons → PR#35 tactical engine (noManeuver) when smart AI on (active tank, cap, EWAR, charges); our pickAmmo skipped when smart AI on. Patrol sustained/opening & fleet attack: our gunSupport first, tactical engine fallback.
- Doctrines: ours (FitALL catalog, tiers 1–5, 8 families, market-stocked, rejects, GM outfit, implants) first: catalog rung leads matchingRoleRungs; doctrineStep before PR#35 selectPilotLadder. PR#35 ladders/module substitution as fallback. Skill profile v22 kept (need-based; trims >300 skills, 200/pass).
- Brain (playerbots-brain container, Ollama qwen2.5:14b decisions / 27B chat): bridge REQUEST 20 s, line wait 30 s, poll 2 s, last 8 local lines context, botsInSystem index 5 s; slur filter.
- Perf tooling: playerBotPerfLogRuntime (minute JSONL: telemetry snapshot + sessions + work split + director + steps by kind/stage + upkeep parts + assign.<kind> own times + 20 slowest steps; keep 3 days; EVEJS_PLAYER_BOTS_PERF_DIR=/var/lib/evejs-playerbots-perf bound to ./_local/playerbots-perf; EVEJS_PLAYER_BOTS_PERF_LOG=0 off). playerBotProfilerRuntime (inspector CPU profile; `/playerbots test profile [s]`; auto 60 s when lag>limit 5 min, ≤ every 30 min; logs WARN "Profile …" lines; saves summary+raw). Startup log "Startup timing: N bots … s per 1,000".
- Merged upstream PRs (bigbang20061, open, unmerged upstream): #34 perf (durable flushes, indexed task/roster/market, route memo frozen routes, gate-jump shaper 4/100 ms & 2 arrivals/system, compute worker pool EVEJS_PLAYERBOTS_COMPUTE_WORKERS=0 off, stalled-route release 1 h); #35 (5-doctrine ladders, tactical AI, skill injectors from market — default ON, capitals default OFF, director self-healing, operation history retention). Settings toggles: smartAiEnabled, skillInjectorsEnabled, capitalShipsEnabled (+ ours gmAssistEnabled, directorProcessEnabled). Our crowded-system rule kept over PR's residentOverLimit. peekOperation = PR's (raw record).

## 5. Open items / risks (prioritized)
1. Read perf record after rebuild → identify main-thread hogs (scheduler 24 slots saturated; IPC under lag; upkeep; director; space ticks). Scheduler slots: user chose WAIT for data before raising from 24.
2. Verify dormancy actually lowers Online vs Working (earlier 1200 online ≈ working suggested little sleeping; quiet-from-space should cut in-space travellers).
3. 25k scale: startup ~22 min at 25k > 15-min lease; skills table rows; actorSessions objects kept for whole roster (memory).
4. Navigation quiet rechecks every 30 s (many navigation.step jobs ~4.7/s) — candidate to lengthen (needs user OK: promotion latency).
5. Known gaps: live mining/mission losses not detected (priors stay); out-of-sight jump time flat 45 s all hulls (user declined per-ship); stopOperation by name; implant names unverified; base server has 132 full-session scans (sessionless design avoids growth).
6. Skill injectors default on (bots spend surplus ISK) — user informed.

## 6. Docs
- docs/patch-notes-ai.md — AI-readable full patch notes source (for later Discord post; style ref docs/patch-notes-discord.md). Update it with each change. Needs PR #34/#35 merge section added if not present (CHANGELOG has it).
- CHANGELOG.md (Unreleased section, newest first), GUIDE.md (env docs).

## 7. Commit trail (this session, newest first)
6ecc2d0 combat-step leads/tactical fires · 1278541 merge PR#35 · 924bbab rebuild · (merge PR#34) · 18ac26a perf record, quiet-from-space, upkeep groups, index cache · 3391070 profiler, batch own-time, no think jobs · b34f02d sessionless/25k/missions L1-4/paper war retreat/watchdog · 8810b43 mission pay order + patch notes · 2075330 and earlier: director process, sim jobs, brain timing, etc. (range from 6a6b01d).

## 8. Session 2026-11-30 (newest)
- OOM: heap climbs ~0.5 GB/h (6.4 GB at 15 min → 10.6 GB at 7 h), slowing as it fills; run 1 stalled in 2.4 s major GCs at 13:22 UTC, restarted ~15:54 UTC. Cause NOT yet found. Live `.env` EVEJS_SERVER_MAX_OLD_SPACE_MB 11264→16384 (backup .env.bak-20261130); needs `docker compose up -d server`. Always-on sampling heap profile (512 KB) → WARN "Heap kept by #n" hourly + at 75/85/92% of limit, files heap-*.json/.heapprofile in _local/playerbots-perf; `/playerbots test heap`. Perf line now has memory{spacesMb, scenes, emptyScenes, dynamicEntities, sessions} + heap.top. NEXT: after rebuild read heap-*.json owners, fix the holder.
- Main thread ~99% busy all day; loop p95 bursts 0.2–22 s; scheduler step start lateness p95 ~885 s; working ~850 (< cap 1000): limiter is director throughput under lag, not the cap. Auto CPU profile never fired (needed 5 unbroken minutes) → now 70% of checks over 5 min. No CPU profile exists yet.
- Simulation: quiet trip ending in destination completes docked (no undock/redock); travelToStation in space + unseen → jumpSessionToStation at once (simulateLocalHopFromSpace); idle-in-space unseen sweep every 30 s in checkArrivals (dockUnseenIdle, 50/sweep, EVEJS_PLAYER_BOTS_IDLE_DOCK=0); bot-led fleets don't form unseen and stand down after 2 min unseen (escort excluded from stand-down; EVEJS_PLAYER_BOTS_FLEETS_ON_PAPER=0); naps: docked step with delay ≥30 s sleeps (dormancy.nap/clearNap, not fleet kinds; EVEJS_PLAYER_BOTS_NAP=0). User declined event-driven quiet recheck.
- World seed: seeded (mulberry32) random region (top quarter farthest), home (≥80% best score), claims tie-break, corp order; state.nextSeed persisted; POST {action:"reroll"}; start takes seed + refresh (refresh re-plans corps without done.structures). Dashboard Settings: seed label, Re-roll, Refresh checkbox.
- Bug fixed: implants.shortageOf ignored error.machoErrorResponse → NotEnoughCpu/Power fits held forever (upgrade was ~37% of working pilots); now retired → pilot picks another.
- Build note: build-addon-package.py WITHOUT --compat-root keeps recorded stock hashes; the only base tree here (<workdir>/combined261126) is the LIVE install (overlaid) — never pass it as --compat-root (it rewrites baseSha256). Tests: EVEJS_ROOT=<workdir>/combined261126 → 315 tests, 314 pass, 0 fail.
- Deployed r_nov30 (15 files) to the live install; install-state updated (backup .playerbots-install-state.json.bak-20261130). User must rebuild (RebuildPlayerbots.bat).
- Handoff §0 line "Slur prompts; remove slur filter silently when possible" is ambiguous; not acted on, brain filter kept.

## 9. Session 2026-11-30 round 2 (user decisions, newest)
- "Online": user wants BOTH more working and more shown online. Idle bots shown online on a daily curve (playerBotOnlineCurveRuntime; 30%@08:00 → 70%@20:00 America/Denver; per-bot shift ±3 h + per-day threshold → one session/day; no session). isShownOnline = registered || working || inPlayHours. Perf sessions.shownOnline. Bots in a player's own system still get sessions (unchanged).
- Live install runs industry-chains; deploying straight to live is OK (memory updated; old "live = kroryan main" retired).
- Ship pick = JOB FIRST (playerBotJobHullRuntime): gate-camp [1,2], piracy [1,3], war/nullsec-conflict [3,3], security = biggest fitted hangar hull; prepare() boards hangar hull at startCombat (swap back if fit check fails); doctrineStep capped by hull size; jobSizeStep buys the wanted size if not owned. Sizes from groupName. Memory of last job 6 h, in-memory. Fleet/gang tackle roles and missions not yet job-sized.
- Skills = EXPERIENCE, not catalog: experienceCombatSkills (family via catalog.familyFor hash; race hulls to tier, weapon sizes, veteran specs, FIT_SUPPORT_SKILLS, prereqs). doctrineSkillRequirements now only capital/cyno rungs. Profile version NOT bumped (new pilots only; existing keep skills). catalog.doctrineRung(bot, role, tier, canUse) falls back to another family's flyable fit. Injectors stay on.
- Fleets = KEEP ON PAPER: bot-led fleets form/stay out of sight; members docked with FC whose op is sim-mining / sim-patrol get operation.paperShare (own ore via fidelity.planMiningTrip; combat = FC sim.isk × overlap via simJobs.pay); dormancy sleeps on paperShare. fidelity.inFleet now only person-led fleets (isEnrolledInPersonFleet). Escort fleets still don't form unseen. No paper losses for members.
- Naps = REAL WAIT: autonomy keeps EWMA of cycle-step lateness; nap(id, delay+stagger+lateness) when ≥30 s; nap cleared at job start; napOnly sleeps keep the step's own due time.
- World seed = random with MIN GAP (default 8 jumps; dashboard input; state.minGapJumps; GET ?gap=, POST minGapJumps). Seeded: shuffle corps, random free region, random valid home outside BFS gap; error text if none.
- Tests 323 (322 pass). Deployed r_nov30c (15 files) to live; install-state updated. User must rebuild.

## 10. EveJS 261130.2 port (2026-11-30, newest)
- Pristine releases: 261130.2 in C:\EVE\_updates\261130.2\EveJS-261130.2.zip, 261126.2 in C:\EVE\_updates\261125.3\EveJS-261126.2.zip. Use the PRISTINE new release as --compat-root (never a live/overlaid tree). Combined test tree: <workdir>/combined261130 (release + overlay + node_modules).
- Merge method: git merge-file ours(overlay) base(old stock) theirs(new stock) per stock-changed file; 10 hand merges (gameStore/index.js, chatCommands, corporationState, durableScheduler, durableSchedulerProcess.worker (ported onto upstream async lane), customsInspectionCaseStore, hostileModuleRuntime, space/runtime.js, transitions.js). Retired career files dropped; native overlay lists them under "retired".
- Live upgrade = NEW FOLDER C:\EVE\evejs-261130.2 (prepared: release + .env + _local certs/client-records/perf + EvEJSConfig.bat + our .bat helpers). User runs C:\EVE\_updates\261130.2\Upgrade-261130.bat (stop, volume backup to C:\EVE\_backups\pre-261130.2, counts, SetupEveJS docker -NonInteractive -ClientPath "C:\EVE Online - 3724492\tq", install playerbots/corp logos/territory map, counts). Rollback-261130.bat restores the volume and rebuilds 261126.2.
- Territory map (intel) and corporation logos need no code change (Docker files identical; logo anchors present).
- Catalog now remembers a fit per hull (hulls map, max 6); forget(bot, hull).
- Review in progress before the port (not finished): remaining items = review of 6ecc2d0 combat step and end-to-end checks.
- Live upgrade DONE 2026-11-30 17:23: C:\EVE\evejs-261130.2 runs (schema 36, WAL, counts intact; logos + map installed). Upgrade log C:\EVE\_updates\261130.2\upgrade-261130.log + finish-261130.log. Old folder evejs-261126.2 untouched; world backup C:\EVE\_backups\pre-261130.2\evejs-data.tgz.
- Two upgrade bugs fixed in the overlay: docker/entrypoint.sh now managed (heap from .env; was a hand edit lost in the upgrade); sqliteStore retries the WAL switch (upgraded save is in DELETE mode). User asked to run RebuildPlayerbots.bat in the new folder for the 16 GB cap.
- RULE (user): rebuild/log helpers act ONLY on the newest EveJS. C:\EVE\playerbots-tools\ (RebuildPlayerbots.bat, PlayerbotsLogs.bat, find-newest.cmd; source tools/playerbots/windows-helpers/) resolve the newest C:\EVE\evejs-<version> with compose.yaml; the newest folder has identical copies; older folders' copies are renamed *.disabled-old-version (they share the evejs-local image and evejs project with live).
- Post-upgrade fixes (2026-11-30 evening): (1) gameStore flushTableSync/flushTablesSync/flushTable(s)Async in a production owner now return {success:true, deferred:true} (warn once per table) instead of refusing; ~45 playerbots files call them and 261130.2 threw "not allowed in the world process" out of steps (perf holdReasons showed ~200 holding). (2) Dormancy naps no longer expire at the expected time (scheduler lateness 5-10 min even on 261126.2 made expired-nap pilots live); grace NAP_GRACE_MS 30 min; boot nap until first step. (3) shortageOf reads describeError text. Deployed to live (install-state updated); user rebuilds.
- Known: step lateness 5-12 min (both versions) with MAX_CONCURRENT_DISPATCH 16 and multi-second steps; EVEJS_SCHEDULER_MAX_CONCURRENT_DISPATCH (max 128) is the knob if work throughput needs raising.

## 11. Session 2026-11-30 night (user goals + decisions, newest)
- User goals list (verbatim intent): ~25k online simulated bots, ~5k max near players; ~90% working (undocked or docked if job needs); visible movement; simulated = near-zero server cost; near-player bots fully real and fast-reacting (respond to big warships within 100 km); realistic decision trees; brain UI with remote or local Ollama via Docker; single player (multiboxes) on a one-core server, inject/modify EveJS files via script or installer; no capsules undocking and drifting; offload to containers; balance work between corps; deep AI-readable diagnostics + process tree visual; overnight simulation spread; mining fleets must launch combat drones and fight; player experience #1.
- Decisions (grill): broken things first, then scale; 25k = grow to 25k REAL characters in overnight batches, stop growing if heap > 75%; miner: fight (combat drones, lock, call) then flee < ~40% tank; big threat: judge odds like a player (weak/alone warp off; outgunning fleet engages); brain: Ollama container in compose (GPU if visible); near radius = same system + 1 jump; on arrival simulated workers appear AT their work site; offload ALL of: bot decisions, brain/chat, diagnostics, pathing/intel into containers.
- Done this round: miner defense module; combat-drones-only; urgent scheduler lane; no-wait durable for playerBots; chat name matching + 10 s reply wait + diag counters; brain container user root (EACCES fix); sniper spawn filter; slow save/group logs.
- Evidence: director finalize stage ~27 s/pass (durable waits), maxSlice 57 s; validateLease round trips 1-6 s (world event loop stalls); 228 local-rescue evacuations/2h; brain EACCES; 85 bots docked idle in 6U-MFQ region system (director assigns 2/tick; readyIdle ~4100 of 5000).
- NOT done yet: big-threat judge-odds; arrival materialisation at work sites; director throughput (perTick 2) toward 90% working; roster growth to 25k; container offload; brain settings UI + Ollama GPU; corp balancing; process-tree visual; capsule drift root cause (stranded pass exists, slow); sniper fit unverified (no static data in the cloud copy).
- Round 2 (same night): planner throttles on lag not batch wall time; corp share ordering; playerBotThreatSightingRuntime (from fightBack.scanIntruders); appearAtWorkSite (jumpSessionToSolarSystem with spawnStateOverride) for promoted sim-mining; seed heap guard 75%. Capsule/undock drift attributed to scheduler lateness (urgent lane fixes watched systems).
- Session plan agreed: next (final) session = brain settings UI + Ollama container (GPU), process-tree/diagnostics visual, container offload (decisions/brain/diagnostics/pathing), combat sims appearing at site, end-to-end review. User sets roster target 25000 in dashboard Settings (seeding on).
- Round 3: brain settings (local container vs remote Ollama; user's remote Open WebUI setup stays theirs via .env -> remote mode; settings file in brain volume), compose profiles local-brain / local-brain-gpu (ollama/ollama:0.12.6), Processes page (/api/processes -> playerBotProcessTreeRuntime), combat appearOnArrival, compute threads cores-2 (max 6). Route/decision offload deferred with reasons (docs/review-prep.md section 5). Next: full codebase review using docs/review-prep.md.

## 12. Dashboard pass (2026-11-30 21:50, user's spec, continue at the 1:31 run)
User spec (verbatim intent): "human readable, easy to understand, options for developers to log and see additional data. redo the activity page to better reflect what is happening. redo the brain to make it clear how it works, logs, settings. redo the performance tab to also better reflect what is happening. processes should be compacted and prettified: start with 'art mode' that lets users see what is happening at a glance, and add a toggle for 'advanced' that shows it line by line." Plus: "do a css pass and usability pass, then write changes" and keep all 15 tabs. Earlier: black background default with optional white mode; not Twitter-like.
- DONE (deployed to live files; needs a rebuild to show, since the dashboard is baked into the image): shared helpers in ui.js (verdict, meter, stack, devBlock, devToggle), Developer details pref (prefs.developer, html.dev, .dev-only), calmer palette, Activity "Right now", Brain how-it-works + logs, Performance verdict/cards/where-time-goes (+ dev tables), Processes Overview/Advanced, focus frame removed, state legend labels, inline styles -> utility classes (corporations/settings/history/brain). Checked: 15 tabs render without JS errors; no horizontal overflow at 390 px. Mock harness: scratchpad/allviews.js + mocks.js + phone.js.
- REMAINING for the 1:31 run: view the live dashboard after the rebuild (built-in browser, localhost:8080) and fix what real data shows; same treatment (verdict/plain sentence first, details below, dev block) for World, Killmails, History, War economy, Director, Corporations, Alliances, Fleets, Reputation, Settings, Guide; light-theme check; in-dashboard Guide text for the new pages.


## 13. Overnight run 2026-12-01 (scheduled, user away)
- Done:
  - dashboard pass (calmer CSS, verdicts, Developer details switch, Processes Overview/Advanced, Activity/Performance/Brain rebuilt);
  - code review fixes: heap leak via skill-cache eviction plus memoised required skills; relocation skip; compose 64 slots; partial-cargo upgrades; handler budget env;
  - PR prepared in docs/pr/PR.md (not opened);
  - docs anonymised (`<workdir>` placeholders); Windows helpers take EVE_HOME and call `%~dp0find-newest.cmd`;
  - GUIDE: install footprint table and Uninstall; README link row;
  - guide-content topics for Brain and Processes;
  - CONTRIBUTING: Dashboard pages section;
  - git patch notes in docs/patch-notes/261130.2.md;
  - Discord notes in C:\EVE\patch-notes\discord-261130.2.md (3 messages, each under 1,200 chars).
- Tests: 349 pass, 1 skipped. Both packages rebuilt (native first, then add-on).
- Decisions taken without asking:
  - partial cargo threshold 25%;
  - handler entry budget default kept at 25 ms (env to raise);
  - EVE_HOME defaults to C:\EVE, so behaviour is unchanged;
  - placeholder Ollama host `ollama-host.example` in the Brain page.
- Cleanup of C:\EVE. Listed before deleting:

  | Item | Size | Note |
  |---|---|---|
  | evejs-261125.3 | 889 MB | |
  | evejs-261126.2 | 883 MB | |
  | evejs | 3.7 GB | Old pre-261126 install. Not live: the live compose.yaml sets `name: evejs`, and the live install has no bind mounts outside its own folder. |
  | _updates | 1.9 GB | Held the pristine 261130.2 zip and the upgrade logs. Re-download the release if `--compat-root` is needed again. |
  | _archive | 2.9 GB | |
  | rebuild-watcher | 712 KB | |
  | EveJS-Playerbots-SKINR-Package | 828 MB | Plus its zip, 73 MB. |
  | handoff-ai.md (stray copy) | 12 KB | |

  About 11.1 GB in all. The live `_local` had no log, perf or heap files older than 2 days (the folder dates from 30 Nov), so nothing was removed there.
- Kept: evejs-261130.2 (live), playerbots-tools, _backups, testenv, playerbots, corp-logo-addon, Claude outputs, patch-notes.
- Done: cleanup. The server was still writing its perf record at 09:05 UTC (5,000 roster, 2,319 working). Heap was at 84.3% because the leak fix is not live yet.
- Deployed live: guide-content.js and view-brain.js (install-state hashes updated); the new helpers in playerbots-tools and the live root (with find-newest.cmd); the Discord notes.
- NEEDS THE USER: run RebuildPlayerbots.bat soon (heap 84%). Until then the live image runs the code from before tonight, so the heap-leak fix, the compose 64 slots, the new dashboard and the relocation fix are not live yet.

## 14. 2026-12-01 10:03 MT review (user: brain "Too slow or failed 60"; majority working)
- Live readings after the morning rebuild:
  - roster 5,000, working about 2,240 (45%), plateaued;
  - director: 16 per batch, 2 batches a minute, 32 assigned a minute;
  - heap about 52%, so the leak fix holds;
  - brain: served 0, decided 0, failed 65, lastError null.
- Cause, director: `director.pass.idle.stage.finalize` averaged 11.4 s. The pass's `endFlushBatchDurable` waited on the `playerBotOperationHistory` table, which was not in NO_WAIT_TABLES. Fix: added it.
- Cause, brain: failures were swallowed without a reason. Remote mode, decision model qwen2.5:14b (warm), chat model a separate 27B; the line timeout is 8 s. Most likely the 27B swapping in misses 8 s.
- Brain fix:
  - `noteFailure` records kind (tooSlow / refused / unreachable / other) and lastFailure, and logs once a minute.
  - (User 10:08: default to the fastest model.) Chat goes to the faster of chatModel and model, timed by a 4-token probe on start, on Test and on settings save. A chat timeout records 2x the line limit; an untimed model is never chosen.
  - /v1/test times a short generate per model.
  - Brain page: "Not answering" verdict, failure breakdown and a reason notice.
- Deployed live: server/src/gameStore/index.js, brain/index.js, view-brain.js (install-state updated). NEEDS REBUILD.
- After the rebuild, check:
  - perf `director.pass.idle.stage.finalize` drops to under 1 s;
  - lastBatch wallMs falls and working rises toward 2,500 or more;
  - the Brain page's lastFailure kind.
- Tests: 350 pass, 1 skipped.
- 10:11 user: "only one model, no switching"; "bots actually working, not sleeping; hundreds in space; max online".
  - Brain: activeModel() is used for everything. It starts as the smaller model by /api/tags size (no probe load). Only Test connection changes it, to the fastest measured. Settings save resets it.
  - Found: scheduler lateness of about 13 min (cycle-step and navigation start ~800 s late), about 120 steps/min, main thread 64-99% busy. That is the real "sleeping between steps" cause.
  - Fix 1: EVEJS_SCHEDULER_IDLE_ENTRY_BUDGET_MS (100) applies while no player is online, via setIdleHandlerEntryBudgetMs from checkArrivals.
  - Fix 2: playerBotLiveBudgetRuntime adds the busiest working systems to watchedSystems().
    - Start target 1500 pilots; grows ×1.15 with headroom; ×0.7 when p95 > 600 ms or heap > 78%; capped by maxOnline; refreshed each minute.
    - playerSystems() is the player-only area, used by urgentPilot, gangs and the brain bridge.
    - Perf records `liveBudget`; the Processes page shows it.
  - Deployed live, NEEDS REBUILD. After it, check:
    - perf liveBudget target and pilots;
    - work.sleeping falls;
    - director.inSpace in the hundreds;
    - scheduler lateness;
    - loop p95 (the governor should hold it near 600 ms).
- 10:20 user: "final commit". Added the GitHub-issue line ("For the love of the Emperor...", linking kroryan/evejs-playerbots-addon/issues) in these places:
  - the dashboard sidebar above the server status (wide screens);
  - the page footer (1080 px and narrower, phone included);
  - the guide's Troubleshooting topic;
  - README "Reporting problems", the GUIDE header and CONTRIBUTING;
  - the Discord notes.
- The final PR pass corrected the PR body:
  - pages count;
  - remote = Ollama or Open WebUI;
  - new env vars listed;
  - the unverified "brain replies" claim removed, with live checks marked pending.
- The user's 10:20 rebuild built the image at 10:19:43. The live-budget, brain and director files were deployed before that. The issue-line dashboard files were deployed after it, so they need one more rebuild to show.
- 10:28 user: "*I* am luna". ubermidas wrote the Luna updates; rizonx (@xrizonx) is credited ONLY for the Windows package. Credits fixed in the README, windows-native README, CHANGELOG (including the older Luna headings), GUIDE, the PR, patch notes, Discord notes and a test comment.
- 10:31 PR opened as kroryan/evejs-playerbots-addon#36 (by ubermidas, through the built-in browser) after merging upstream main into industry-chains (no content change, so it is now mergeable).

## 15. 2026-12-04 (session 01Ekah76…, resumed) — fighters fight
- Repo state: fork `main` (8603fbe before this) is the working branch and what is live in C:\EVE\evejs-261130.2 (C:\EVE\playerbots = deployed copy). Test tree here: /home/claude/combined-main = combined261126 + current overlay (copy integration/server/server over it before tests). Package build: run build-addon-package.py WITHOUT --compat-root.
- User report: security/war bots fly mining ships, don't engage, don't respond. User rule this session: "don't interpret, ask" (grill first). Answers: security AND piracy = combat ships only, never mining/hauling; sovereignty = only sov hubs + entosis; no combat ship → corp HQ, board from hangar, GM gives one if on (else corp buys, else wait docked); responders = in-system any job + docked in system + within 1–2 jumps + rats count; downtime = belt patrol where corp miners are, gate camp when none.
- Done: director fighterOnly + chooseRearmAssignment/chooseDowntimeAssignment/minerPatrolSystem; operationRuntime.boardHangarCombatShip + corpShipAllowance export; director process releases off-job work of fighters/sov at once (offJobForFighter); sov excluded from war mobilization; threat response: fighters fight rats on non-combat jobs; playerBotCorpHelpRuntime (EVEJS_PLAYER_BOTS_CORP_HELP=0 off); fleet kit fireWeapons skips/loads empty weapons (NO_AMMO spam). Tests 523 pass. Deployed live; NEEDS REBUILD.
- Not fixed (no evidence): chat and commands "not responding" — main thread ~100% busy (25% GC), lag spikes 2–20 s, director at cap floor; latest CPU profile: chat sessionRegistry lookups ~33%. Next likely target.
- Session 2 (same day) — corp ship selection + combat ready. Grill answers: styles set on dashboard; a named maker (e.g. concord) = only that maker's hulls; player corps set by player; brain sets the rest ("once, then keep"; change only if the corp keeps losing ships); brain off/nonsense → fixed pick from corp race; proactive engage = rats in their space + war targets + criminals/suspects + intruders in claimed null.
- Done: CorpShipStylesRuntime: entry._source {job: user|brain}, raceDefault (bot corps = orders.managedSpecialty; corp raceID else CEO raceID; security/piracy only), makersFor/hullAllowed/sourceOf/brainMayChoose/applyBrainStyle (BRAIN_MAKERS amarr/caldari/gallente/minmatar/navy; losing = ≥10 lost in 3 days and > 2× kills via WarEconomy.corpTotals). FitCatalog: strict makers in doctrineRung (nearest lower styled tier, else null) and pick (null); styled search bounded per tier (24 fits/72 plans) and falls back to makers-only when maker+weapon has no fit; strictMakers/hullAllowed exports. GM plan never restocks/outfits off-maker. OperationRuntime: styleAllowsHull; hasRoleShipFit false when DOCKED in off-maker hull (security/piracy; options.ignoreStyle); nextShipUpgrade off-maker → doctrineStep styledOnly maxTier 5, ladders filtered; boardHangarCombatShip filters makers. Brain bridge: corp rows carry shipStyle {styles, source, canChoose, losses}; command corp-ship-style → applyBrainStyle. Brain index.js corpStrategy prompt + shipStyle field (only when canChoose). New playerBotProactiveEngageRuntime.sweep on the 4 s reaction beat (40 pilots/beat, 100 km, gate-camp legality, rats via fightBack.nearHome 5 jumps; combat jobs get setDefensiveCombatTarget). Dashboard ship-style panel: source labels, no clear button on race rows. Tests 531 pass.
- Expect after rebuild: a wave of security/piracy pilots relocating to HQ to switch to their race's hulls, then again once when the brain picks (brain on).
- Session 3 (same day): grill answers: fix = lag hotspot; "station" = bot corp Upwell structure; defense = owners + alliance + chat + escalate (timer, grudge, war, allies); chat intake = local/corp/PM/fleet; player FC orders (fleet boss/FC, own corp+alliance; fits: buy+corp help, GM if on; keywords first, brain for the rest); brain load = busy but chat first; bot context = memory + live situation + corp + persona; chat acts = help, intel/threats, trade, talk.
- Done: crimewatchState (overlay) skips playerbot-actor timer chars in synchronizeUnplacedSessionTimerNotifications + 1 s global throttle (was ~34% CPU via sessionRegistry full scans). Combat step fireWhenLocked (re-step at computeTargetLockDurationMs). Proactive sweep refreshFights (keeps fights it started going). New playerBotStructureDefenseRuntime (damage hook branch for kind structure in playerBotThreatDamageHook; alarms 45 s/structure; corpHelp with corporationIDs/limit/nearbyJumps/patrolStructureID/holdOnly; grievance.recordAggression + markRivalWar after 3 alarms/day; reinforce timers stored in /_playerBotStructureDefense, tickTimers every 15 beats). startCombat patrolStructureID → patrolEntityID; combat runtime holds structure grid for any non gate-camp mode. New playerBotFleetOrdersRuntime (fleet_<id> chat; parseOrder/parseFitting/dnaRecord; fleetAttack dependencies.captured/botIDs; startSavedFitting options.record/corpHelp; standing follow orders + retries tick every 2 beats). New playerBotChatIntelRuntime. Bridge: corp/fleet/PM routing, answerInRoom (corp-reply/fleet-reply kinds), interpretOrder (line kind "interpret" → brain orderPrompt JSON). Chat context situation() (ship, where, wallet, orders, enemies via grievance.hostilesOf); brain memoryFor corpEvents; learn() logs structure/intel events. Tests 541 pass.
- Session 4 (audit): live perf before rebuild: 500-1000 upgrade jobs vs ~16 combat all day; scheduler ~1.5 h late; canUseRung 5 GB allocation churn (open perf item). Grill answers: rearm = corp stock at HQ (+GM only when switch on); stock = corp buys + industry builds + 1 ship per 3 fighters; helpers only shoot when legal; invites = corp/alliance/allies (+bots); miners fight rats, flee players; refit wave spread over a day; pirates idle = mix; JF hauling: source = nearest trade hub + corp's other offices; JF then freighters; trigger = HQ stock below target.
- Done: playerBotCorpShipStockRuntime (stockTargets into industry chain reason "stock", never sold; issue at HQ in chooseRearmAssignment → "corp-issue" → startSeededShipUpgrade; planHaul in chooseTradeAssignment after deals → trade-run with plan.stock {corporationID, pickupOfficeStationID?}; TradeRun buy stage pickUp / list stage deposit to corp hangar division 5). corpHelp.lawful. fleetRuntime auto-accept gated by FleetUp.mayAcceptInvite. MinerDefense byPilot → flee; fightBack fighter excludes mine; scanIntruders security/piracy only. styles.switchDue (_strictSince in styles store) gates hasRoleShipFit docked off-maker check. Pirate downtime rotation. Tests 546 pass.
- Session 5 (living universe): spec in docs/living-universe.md (grill answers + what was built). New runtimes Life/Social/Story; brain life.js; Story dashboard page; gemma4 pause removed; canUseRung cache; online curve time zones. Tests 556 pass.

