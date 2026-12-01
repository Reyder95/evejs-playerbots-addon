# Patch notes source (AI-readable)

Purpose: the complete, factual record of this release, written for an AI to turn into human-readable Discord patch notes (see `docs/patch-notes-discord.md` for the house style). Every bullet is a fact about the shipped behaviour. Numbers are the shipped defaults. "Operator" = whoever runs the server; "player" = a human in game.

- Release: Playerbots add-on 0.2.152 (repo `ubermidas/evejs-playerbots-addon`, branch `industry-chains`, from commit 6a6b01d to 2075330 and the follow-up review fix) and Territory Map add-on 0.5.0 (`evejs-territory-map`, commit 4d9d3fb).
- Target: EveJS 261126.2, Docker install. Code is baked into the `evejs-local` image: every change needs `RebuildPlayerbots.bat` (or `python addons\playerbots\playerbots.py rebuild`). The territory map serves its files from disk and needs no restart.
- Scale target: built for a roster of 25,000 pilots on one server (tested in use at about 5,000 online). Working pilots out of sight hold no session between steps, so most of New Eden can be populated without 25,000 sessions.

## Writing guidance for the Discord version

- Lead with what players notice: bots fight back, talk, fly real doctrine fits, wage wars, and far more of them work at once.
- Operators care about: the director process, the Director page, the 5,000-online sizing, new settings, the startup-crash fix, GM assistance.
- Do not mention the internal reverts (an all-skills grant that was rolled back, see "Fixed"). Mention the crash fixes as fixes.
- Headline for operators: built for 25,000 pilots; working bots out of sight log off between steps, so New Eden can be populated without the server carrying every session.
- Internal names in backticks are for operators only; keep them out of player-facing sections.

---

## 1. Combat

### Bots fight back
- Security and piracy pilots, and armed miners, answer a pilot who shoots them: lock, drones, every gun and launcher, orbit at weapons range. Unarmed bots still run.
- Every victim calls for help in local and corp chat and talks back to the attacker.
- One attack marks the attacker's corporation hostile. Armed bots engage hostile pilots on sight in low and null security, and hunt any intruder in their claimed null-sec.
- Local defense (corp security coming to help) is on by default in every system: up to 4 responders per attack, 8 per system, 60 server-wide. Docked responders undock to help.
- Bots never fire first in high security.

### Combat ranges and ammo from Dogma
- Lock range, drone control range and weapon reach come from the server's own Dogma (skills, hull bonuses, modules, loaded charges) instead of fixed numbers.
- Turret reach = optimal + half falloff. Missile reach = 90% of flight distance.
- Ships orbit the target at their weapons' optimal. Drone boats engage from drone control range (before, they crawled to about 1 km).
- Bots load the charge that reaches the target; swap to the hardest-hitting charge in cargo that still reaches; close-range ammo up close, long-range when kited.
- Ammo loads are verified; a charge that will not load is skipped for 5 minutes.
- A ship with nothing loaded, nothing in the hold and no drones breaks off for supplies instead of sitting still.
- A gun ship with no drones counts as combat-ready and no longer withdraws for lacking drones.
- Docked ships with empty guns read their range from cargo ammo (so gangs no longer list every pilot as a "drone" boat).

### One combat step, roles from the fit
- Every fight (anomalies, patrols, local defense, fleet attacks, gangs) runs the same step: lock, ammo that reaches, guns, drones, tackle and propulsion modules, movement by role.
- Roles come from the fitted modules:
  - brawler and sniper orbit at optimal;
  - kiter: optimal + half falloff, microwarpdrive on;
  - tackle: 7.5 km with a scram, 18 km with a point;
  - drone boat: half drone range;
  - logistics repair the most hurt corp or fleet mate.
- Target order: biggest threat (brain may override near players), then logistics, then tackle, then the rest.
- Movement: follow beyond 1.5× the orbit, orbit inside 1.2×, keep the current order in between, never resend an order the ship is already flying. (An old orbit call that silently did nothing was replaced.)
- Guns still cycling on an old target stop when the target changes.
- Missiles fire only if the target will still be in reach when the volley arrives.
- Damage already on its way to a target is counted, so once a primary is doomed, extra ships switch to a second target.
- Drones come home before a pursuit warp (pursuit beyond 150 km).
- Fast 2-second combat steps for up to 12 bots where a player can see (load-guarded). Out of sight, steps slow down when the server is busy.
- The old drone-only routines remain as a fallback.

### Agent missions
- Levels 1-4 (level 5 sends pilots to low security). Standings gate the level exactly as for players (the server's agent rules); bots take the highest level their standings and ship allow: frigates and destroyers level 1, cruisers 2, battlecruisers and heavy cruisers 3, battleships 4. Haulers and mining ships run courier and mining missions of any level; other ships levels 1-2.
- Live mission fights use the shared combat step (guns, missiles, drones, movement by role); drones only as a fallback.
- At most 12 missions flown live near players at once; out of sight, missions are simulated and not limited.

### Doctrine fits
- Security and piracy pilots fly a doctrine per tier (1 frigate/destroyer up to 5 battleship) and weapon family: blaster, rail, autocannon, artillery, pulse, beam, missile, drone.
- Fits come from the bundled FitALL catalog (about 5,300 killmail fits). Tech I, Tech II and meta (compact, enduring) modules are allowed. Faction, storyline, officer, deadspace and abyssal items and hulls are excluded.
- Each weapon carries two charge types (closest and longest range), sized for 3 reloads and kept within 80% of the hold.
- Pilots keep their family and climb a tier when they have the skills and the money.
- Bots only climb to a doctrine hull that some high-security market stocks.
- Security pilots in bot fleets fly the logistics doctrine one time in six.
- Logistics only in fleets.
- Non-combat jobs get community fits too: miners on barges and exhumers, fleet boosters in Orca, Porpoise or Rorqual, traders in Deep Space Transports, Blockade Runners and haulers.
- A fit whose module still will not go online for lack of CPU or powergrid (after implants, see GM assistance) is retired for every bot, permanently, and the pilot picks another.

### Corp gangs
- Gangs of 3–6 pilots per corporation: 1 tackle, 1 logistics per 4 pilots, the rest damage. The ship decides the role.
- Triggers: roaming patrols (only where a player is near the corporation's home; at most every 45 min per corp), home defense, grudge hunts and war targets.
- The most experienced damage pilot leads and calls the primary in fleet chat.
- Help calls go to corp chat; taunts go to local.
- A losing gang calls for help, then covers its tackled pilot and leaves together.
- Gangs recruit online pilots first, within 5 jumps.

### Capitals
- Wealthy corps buy carriers, force auxiliaries and dreadnoughts when the wallet holds 3× the price above a 20% reserve.
- Titans: only the richest corp of an alliance, at most 2 per alliance.
- Uses: home defense (5+ hostiles or a hostile capital), structure fights, big gangs, ratting at home.
- Movement: jump drive to a corp cyno pilot's cyno; gates otherwise; never into high security.
- Dreadnoughts siege only when it is safe (no other hostile capital, escort not losing). Force auxiliaries triage to save the fleet when two friendlies are under 50%. Carriers launch fighters, recall squadrons under 30%, replace them. Titans doomsday only at capitals and bridge defense gangs.
- A lost capital makes the corp cautious for a week.
- Some veterans train capital skills; 1 in 8 combat pilots can light cynos.

### Grudges and hunts
- A pilot who destroys a bot's ship is hunted by that corporation's security and piracy pilots, as a gang, for 3 days while within 5 jumps of its home, in low and null security only. Jumping into high security calls the hunt off.
- Corp chat warns of hostiles within 3 jumps; unarmed miners and haulers in the hostile's system leave.

### Wars
- Bot corps declare war on rivals (from losses and territory) freely, at most 2 open wars each, paid from the war treasury. The brain may pick targets.
- Out of sight, corporations at war whose roams meet in one system fight on paper: 10-second rounds from each fit's DPS against each ship's shield + armour + hull, both sides focusing their first live target. A side pulls out once it has lost a third of its strength, or after the first exchange when outgunned two to one, so fights rarely end in a wipe. Every pilot that loses its ship ends its patrol and goes home to restock. Each pair of corps fights at most once per system every 30 minutes. Losses make real killmails naming the enemy pilot.

### War economy
- Tracked per corporation per day: ships lost, ISK lost and destroyed, kills, ammo and fuel spent, replacements, doctrine ships issued, survival by role.
- The corp replaces lost doctrine and capital ships within its spendable reserve (80%); work ships are paid by the pilot.
- The corp issues up to a tenth of its wallet (and at most 80% of what it can spend) toward a pilot's doctrine ship once a day.
- Doctrine ships carry three fights of ammo and restock when under a third.

## 2. Chat and the brain

### Brain add-on (`playerbots-brain` container)
- An Ollama model (local, or another machine through Open WebUI's `/ollama` proxy) writes bot chat and picks jobs for bots near players, and each bot corporation's priorities every 15 minutes.
- `BRAIN_MODEL` makes decisions; `BRAIN_CHAT_MODEL` writes chat (defaults to the decision model). The operator's setup: qwen2.5:14b for decisions, a 27B model for chat.
- Memory in its own Docker volume (`playerbots-brain-memory`): grudges, conversations, personalities, corp intel.
- Tone by relation: friendly to allies, dry to strangers, mean to attackers, vengeful to killers, gloating to victims.
- A slur filter drops any line that fails it; the bot uses a built-in line instead. Swearing, insults and threats are allowed; slurs are not.
- When a model in `BRAIN_PAUSE_WHEN_LOADED` (e.g. gemma4) is loaded on the GPU, or the dashboard pause is on, the brain goes quiet: one bot per system with players announces it, bots use built-in lines, and announce its return.
- The brain may decide, near players: a gang's primary, committing capitals, declaring wars, a gang's retreat.
- `playerbots.py` starts, restarts, stops and shows logs for the brain (`logs --brain`).

### What bots say
- Answer players in local (one bot per system at most every 30 s), answer anyone who names them in local (outside that limit), answer private conversations.
- Gloat in local after a kill; salt in local and mourn in corp chat after a loss; warn corp chat of hostiles; call for help when attacked.
- All of this works without the brain, with built-in lines.
- Replies now see the system's last 8 local lines (players and bots), so they follow the conversation.

### Chat fixes
- Fixed: model-written lines were lost. The server cancelled its request to the brain after 8 s, the same time the brain gives the model for one line, so a slow line and its whole batch were dropped ("fetch failed") and bots used built-in lines. Now:
  - requests wait 20 s;
  - the brain writes lines in the background and sends each as soon as it is ready;
  - the server polls the brain every 2 s while a bot waits and gives a line up to 30 s before using a built-in one (`EVEJS_PLAYER_BOTS_BRAIN_CHAT_WAIT_MS`, default 30000).
- Fixed: local chat from a docked player was not heard (the session reported no system). The system now comes from the chat room name or the author's record.
- Private messages read the sender from either message format.
- Finding the bots in a system uses an index rebuilt every 5 s, instead of searching the whole roster on every local message.
- A reply can take up to about 30 seconds while the model writes it.

## 3. Work distribution at scale (operators)

### Director process
- Job assignment moved out of the game server into its own process. Every 5 s the server sends a small snapshot (idle bots, how many work, tick lag and CPU); the process answers with the bots to try; the server runs the job choice for just those bots.
- The server no longer scans every online bot each pass, and the 5,000 per-bot "think" jobs are retired.
- Pace: every idle bot is tried within 15 minutes; at most 30 bots per 5-second tick, halved when the last batch took over 3 s, 2 when it took over 8 s.
- Even mix: the specialty with the smallest share of its pilots working goes next.
- Retry: 90 s after a failure or "nothing fits", doubling for a bot that keeps failing, at most 30 min. A bot that just finished a job is tried first.
- Working cap follows tick lag: every 30 s it drops 10% while lag stays above the lag limit and grows 10% + 20 while lag stays under 40% of it; it never drops below the cap floor and never exceeds Work slots. It bounds running work, not sessions.
- Up to 120 bots per 5-second tick (1,440 jobs a minute), so 25,000 pilots can be tried within 15 minutes; a batch whose own main-thread time was over 3 s halves the next (waiting behind other work does not count).
- No per-pilot director think jobs are scheduled while the director process gives out work.
- With the director process, the old global work cap no longer pauses running jobs.
- When nothing fits a bot: haul (with a hauler), rat in a combat ship (buying a first Tech I hull if it can pay), or log off.
- If the process is down, no new jobs are given out until it restarts (about 5 s); running jobs carry on.
- Switch: Director page button, or `EVEJS_PLAYER_BOTS_DIRECTOR_PROCESS=0` for the old in-server director.

### Online means working
- With the director process on, only these bots are online: bots with work, bots in systems a player can see, bots tied to a human corp, fleet or test, and bots just given a job. The idle rotation is gone.
- When more bots qualify than Max online allows, the most important groups are kept (humans, new work, fleets, working bots, then bots near players), and working bots are never rotated offline.

### Holding jobs
- A job holding (waiting on something) for 20 minutes with the same reason is stopped, 25 per 5-second tick, so the bot can take other work. Industry runs use their own stop; a build already running is left to finish. Jobs unsafe to stop (a courier carrying a package, a PI launch underway) are left alone and checked again 20 minutes later.

### Logging off between steps (sessionless work)
- A docked pilot logs off between steps when its job is simulated out of sight (patrol, mission site, mining trip, PI collection, the last hop in a system, a quiet trip between systems), waiting on a build, or holding (waiting on stock or a sale), like a player who logs off during a build. Its next step is scheduled for when the work ends (holding: about every 10 minutes); it connects for the step and logs off again.
- It holds no session meanwhile, so the base server's per-session work does not grow with the roster. It still shows online to players (watchlists) while it works.
- When a player arrives in a system, the bots there connect within seconds; the 1-3 jump ring around players fills by up to 400 bots every 30 s (50 while tick lag is over the lag limit, 200 over half of it). Sleeping jobs in range wake at once and are flown live from where they are.
- Traders, builders and PI pilots offline between steps check in about every 4 hours for their upkeep (market orders, auto-buy/sell, PI), spread over 4 hours after a restart, at most 500 per cycle.
- Upkeep runs 25 pilots per step, so its roster-wide scans run once per 25 pilots.
- The director process reuses roster-wide indexes for 30 s; the check for work missing a step job runs every 30 minutes.
- Director page: "Working offline" counts these pilots; "Online" is pilots holding a session.

### Background upkeep (PI, market orders, industry tasks)
- Each add-on cycle steps only online industry, trade and planetary bots, plus owners of queued upkeep tasks (their own PI colonies) whatever their specialty. Offline owners are put online for 10 minutes to do it. One bot also carries the roster-wide step.
- The add-on process spreads those steps over 15 minutes instead of running them back to back.

### Sizing and settings
- Max online (sessions at once) defaults to 5,000 in Compose (`EVEJS_PLAYER_BOTS_MAX_ONLINE`); roster, Max online and Work slots go up to 25,000. Work slots (`EVEJS_PLAYER_BOTS_MAX_CONCURRENT_WORK`) default 25,000. Values saved in the dashboard override Compose.
- Working bots per system: 100 (was 30) (`EVEJS_PLAYER_BOTS_MAX_PER_SYSTEM`). A saved 30 (the old default) reads as 100 until someone saves the setting again.
- New settings under Settings > Work:
  - Director lag limit: default 1,000 ms (`EVEJS_PLAYER_BOTS_DIRECTOR_LAG_LIMIT_MS`);
  - Director cap floor: default 1,000 bots (`EVEJS_PLAYER_BOTS_DIRECTOR_CAP_FLOOR`).
- The game server's save lease is 15 minutes (`EVEJS_PERSISTENCE_OWNER_LEASE_MS=900000`), so a slow startup recovery of a large roster no longer crashes it. After an unclean crash, a restart can wait up to 15 minutes for the old lease.
- Each startup logs "Startup timing": seconds after launch and per 1,000 bots, to show the safe roster size for the lease.
- Online checks for bots no longer scan every session; contact online/offline notices skip bot sessions; killmails are read 500 a pass.

### Crowded systems
- Fixed: a system with more resident bots than the per-system limit sent idle bots to relocate, but relocation was only allowed once that many also worked there, so they sat docked. Now a resident count over the limit is enough to move out.
- With GM assistance on, a docked bot leaving a crowded system is moved at once.

## 4. Out of sight: simulated work

Bots more than 3 jumps from any player do their jobs on paper, with no ship in space. A player coming within range switches the job to live from where it is (docked, or at the site with progress kept).

### What is simulated
- Already before: mining trips, security patrols, combat anomaly clears, and travel between systems (quiet travel: the bot stays docked for the trip time and is moved docked near the destination).
- New: a ship already in space out of sight leaves space unseen (docked in its current system) and travels on paper too, so nobody flies gates where no player can see (drones out keep it flying until they are home).
- New:
  - the last hop inside a system: 60 s on paper, then the bot is moved docked to the station. So trade runs, hauling, couriers, ship purchases, relocations and industry-chain trips no longer undock out of sight;
  - security mission sites: learned time and bounties per agent level, then the mission objective is marked done so the agent hand-in pays the real reward and standings;
  - PI container collection: goods moved into cargo, empty container removed;
  - belt piracy, mining escorts, gate camps, war and null-sec roams. Camps and roams earn nothing out of sight (nobody to catch) but can still lose ships; wars between corps fight on paper (see Wars).
- Patrols only form where a player is near the corporation's home.
- New (Nov 30):
  - after a quiet trip that ends in the destination system the pilot stays docked (no undock and redock for nobody); the job's hop to its station is on paper;
  - a ship already in space out of sight that needs a station in its own system docks at once instead of warping and docking;
  - bot-led fleets work on paper together: the FC's trip is simulated and each pilot docked with it gets its share (own ore for mining, the FC's per-pilot bounty for combat); human-led fleets always live (`EVEJS_PLAYER_BOTS_FLEETS_ON_PAPER=0` off);
  - idle pilots drifting in space out of sight are moved into a station every 30 s (`EVEJS_PLAYER_BOTS_IDLE_DOCK=0` off);
  - a docked pilot whose next step will really start 30 s or more from now (counting how late steps start) logs off until it runs, shown online (`EVEJS_PLAYER_BOTS_NAP=0` off).

### Learned pay, time and risk
- Each job kind and security band (high, low, null) learns its time, pay and loss rate from the same job done live near players. Kept across restarts; combat trip samples are kept too.
- Until 5 live runs, pay starts at 70% of the listed value.
- Live runs count bounties still pending (the server pays bounties every 20 minutes), so learned pay matches what a site earned.
- Loss-rate priors: missions 0.5% (level 1) to 2% (level 4), PI collection 0.2%, piracy 2%, war roams 3%, escorts 0.5%, mining 0.2% high-sec / 2% low-sec / 4% null-sec. A loss rate changes only where the game knows whether a live run lost its ship.
- A simulated loss makes a killmail (grudges, chat and the war economy see it) naming the enemy pilot in a bot war, otherwise the system's rats (Guristas, Serpentis, Angel Cartel, Blood Raiders, Sansha). It lists and charges the whole ship: hull, fitted modules, drones, charges and cargo. The replacement stays in the hangar. A pilot short of ISK pays what it has; the corp refunds doctrine and capital hulls as usual but never more than the loss charged.
- Market effect: simulated traders and haulers are moved docked and then buy and sell for real, so volumes match live ones.

### Still live, by design or for now
- Fleet attacks and fleet follow: always led by a human fleet commander, so near a player.
- Gang hunts and defense near players.
- Sovereignty captures (entosis), structure anchoring and repositioning, PI export launches and mining missions still undock and run live.

## 5. GM assistance (Settings, off by default)

- Off: bots earn, buy and build like players. Bots already in community fits keep them and restock from the market.
- On:
  - GM outfitting: bots no player can see start in the ship their job needs. They get the skills the fit needs, and the hull and fit are placed in their hangar, charged at Jita value (own wallet first, then the corp).
  - GM restocks of community fits;
  - the 10× bot industry speed;
  - moving docked bots out of crowded systems at once;
  - a ship purchase stuck for an hour gets its ship where the bot is docked, paid at market price;
  - fitting implants. When a module will not go online for lack of CPU, the bot gets CPU Management EE-605 and Weapon Upgrades WU-1005. For lack of powergrid, it gets Power Grid Management EG-605 and Energy Grid Upgrades EU-705. It also gets the implants' own skill needs (Cybernetics). Occupied implant slots are left alone. The module is tried again on the next step before the fit is retired.

## 6. Ships, skills and purchases

- Skills are need-based: each bot gets what its ships and jobs need. Combat pilots get the skills their doctrine family needs up to the tier their experience allows (fresh 2, mid-career 3–4, veteran 5), plus range, ammo, targeting and drone support skills.
- Bots that briefly held every skill (see Fixed) are trimmed back to their profile plus what their current ship and fit need, 200 bots per provisioning pass.
- A ship purchase trip that makes no progress for an hour gives up; that hull is skipped by that bot for 12 hours, and by everyone once three bots miss it.

## 6a. Who looks online, and which ship
- Idle bots are shown online on a daily curve (about 30% at 08:00, 70% at 20:00, server time zone; no session, no cost); working bots always.
- Job first: gate camp → frigate/destroyer, belt piracy → frigate to cruiser, war/null roams → cruiser, ratting → biggest affordable. Pilots board a fitted hangar hull of the right size at job start; buy the size a job wants instead of climbing; capped jobs never climb past the cap.
- New combat pilots' skills come from weapon family + experience, not the fit catalog; the catalog picks another family's fit at the same tier when needed. Existing pilots keep their skills.

## 6b. World seed: re-roll and refresh (operators)

- Regions, homes and claims come from a seed shown on the Settings page; the preview and the run use the same seed. **Re-roll** picks a new one. Any free region, any valid home, never within the minimum jumps (default 8) of another corporation's home.
- **Refresh** plans again, with the current seed, every corporation without seeded structures (new since the last run, failed, or planned but never built). Structures, claims and the 2B ISK are never given twice.

## 7. Recall all bots (operators)

- Settings > Recall all bots (two confirmations), or `/playerbots recall` (`/playerbots recall status`).
- Stops every job, forgets cooldowns, breaks up bot fleets and gangs, teleports every bot docked to its corporation headquarters (or its home station).
- Spread: each system takes at most 80% of the per-system limit (80 bots by default); the rest dock at the nearest stations with room, in high security only from a high-security home. Bots docked in an Upwell HQ count as docked.
- Kept: ships, cargo, skills, wallets, grudges, wars, industry jobs, market orders and colonies.

## 8. Dashboard

- **Director page** (key d), refreshing every 10 s:
  - process state, and a button to switch to the in-server director;
  - working, in space, working (simulated), online, working cap;
  - idle and waiting-to-retry counts, jobs per minute and per 10 minutes;
  - holding count and how many were released;
  - the last batch, running jobs by kind, jobs given;
  - why bots got nothing, with exact reasons (crowded system and all relocation slots in use, crowded system with no station with room nearby, human corporation pilot held for its players, waiting for corporation headquarters work, at work capacity, cooling down, busy, in a capsule);
  - why jobs are holding, by kind and reason;
  - pilots in space out of sight, by job and stage;
  - Simulated vs live: per job kind and band, live runs, time, pay and loss rate against simulated runs (`*` = not yet calibrated).
- **Brain page** (key b): status, recent lines, decisions, grudges, pause switch.
- **War economy page** (key e): losses, kills, ISK, ammo, fuel, replacements, doctrine issues, survival by role.
- **Settings:** GM assistance switch; Recall all bots; Director lag limit and cap floor.
- Killmails are their own page again. Reputation lists every open war as "X declared war on Y", shows the direction on each grievance, and lets the operator choose which bot corporation acts.

## 9. Territory Map 0.5.0

- New **Simulated** mode: systems coloured by how many jobs bots run on paper there (warmer = more). Hovering shows the count; a system's panel lists each simulated job: pilot, job kind, stage, and when it finishes.
- Data comes from the Playerbots live map API (`/v1/map/live`, new `simulated` layer per system).

## 10. In-game test commands (staff)

- `/playerbots test diag`: bots in the system, connected/in space/docked, jobs, reaction loop, brain state, raw local/channel/PM counts, last local line.
- `/playerbots test stuck`: the jobs most bots in your system are stuck in, with a sample reason.
- `/playerbots test bot <name>`: one bot's job, last 4 steps, location, connection, movement (mode, target, range, speed).
- `/playerbots test say`: the nearest bot says a line in local.
- `/playerbots test doctrine [role]`: the doctrine table per tier.
- `/playerbots test spawn <brawler|sniper|kiter|tackle|drone|logi|miner>`: a bot in that role comes to you and engages (stays online until it reaches you).
- `/playerbots test gang`: a gang forms against you.
- `/playerbots test capital <dread|fax|carrier|titan>`: a capital test.
- `/playerbots test load [n|status]`: a load test (fighting pairs) and its report.
- `/playerbots test war`: gangs, capitals, today's war economy, fast combat slots.
- `/playerbots test clear`: stop test bots.
- `/playerbots test profile [seconds]`: profiles the server's main thread (default 60 s, up to 600) and writes the busy share, garbage collection and top files, functions and playerbots code to the server log. Also taken automatically when tick lag is above the director lag limit in 70% of the checks over 5 minutes (at most every 30 minutes; `EVEJS_PLAYER_BOTS_AUTO_PROFILE=0` turns it off).
- `/playerbots test heap`: what holds the server's memory now, by the code that allocated it (from the always-on sampling heap profile); also written to the log every hour and when the heap passes 75%, 85% and 92% of its limit.

## 11. Fixed (summary for a "Fixes" section)

- Bots sat docked after a recall: hundreds landed in one HQ system, and a relocation deadlock kept them there. Fixed by the spread recall and the relocation rule.
- Only a few hundred of 5,000 online bots worked. Causes: the old director's per-pass cap and full-roster scans, an old global work cap, and a load cap stuck at its floor because process CPU counts every core. Fixed by the director process, the lag-based cap and the bypass of the old cap.
- About 700 jobs stuck in holding: released after 20 minutes on one reason.
- Doctrine list empty below tier 5: the module filter was too strict.
- 65 bots stuck buying a doctrine ship no market stocked: hulls must be stocked, and stalled purchases give up after an hour.
- Bots docked in Upwell structures could not be picked for tests or GM outfitting.
- Startup crash loop ("lease expired", "database is locked"): the save lease is 5 minutes, provisioning yields every 15 ms and handles at most 150–200 bots per pass, and bloated skill sets are trimmed.
- Brain chat lost to a request timeout ("fetch failed"); docked players' local chat not heard.
- Bots drifting in space with no job now dock at the nearest station; a failed start waits 10 minutes, not an hour.
- Orbit commands that silently did nothing.
- The holding watchdog counted industry runs as released while they kept holding, and jobs that refuse to stop could fill every release slot.
- Simulated missions learned to pay nothing (bounties pay every 20 minutes; live runs now count pending bounties).
- Bots only ran level 1 missions with drones; now levels 1-4 with their whole fit.
- An industry message left in Spanish ("Reintento") now reads "Attempt".
- Out-of-memory after about 7 hours (heap climbing ~0.5 GB/h to its 11 GB cap): heap cap raised to 16 GB, and an always-on sampling heap profile now names what holds the memory.
- The automatic main-thread profile never fired (one quiet check reset its 5-minute clock).
- Ship upgrades looped on "NotEnoughCpu"/"NotEnoughPower": the game's refusal was not recognised, so the fit was never retired and the pilot bought it again.

## 12. Known limits and notes for operators

- First start after the rebuild is slow (journal recovery and skill trimming); trimming all 5,000 bots takes about 25 provisioning passes (about 2 hours).
- Seeding stays at 5 pilots every 15 s: growing to 25,000 takes about 17 hours (raise the roster target; seeding pauses itself under load).
- Out-of-sight jump time is 45 s for every ship class.
- In-memory bot session objects are kept for the whole roster (unregistered ones cost memory, not server work).
- With GM assistance off, fits that need implants fail and are retired permanently; turning GM assistance on later does not bring them back.
- Live mining and mission losses are not yet detected, so those loss rates stay at their priors.
- Agent standings start at zero, so bots grind level 1 missions before levels 2-4 open, as players do.
- Whether 5,000 bots stay online depends on the machine: the working cap settles where tick lag stays under the lag limit (or at the cap floor).
- Retired fits are kept in the `playerBots` table row `_playerBotFitRejects`; calibration in `_playerBotSimCalibration` and `_playerBotCombatSamples`.
- Diagnostics: `PlayerbotsLogs.bat` in the EveJS folder saves recent server, brain and add-on logs to `_local\playerbots-logs.txt`.
- Performance record: `_local\playerbots-perf\perf-<date>.jsonl`, one JSON line a minute (lag, CPU, memory, GC, scheduler, sessions, work, director, job steps by kind and stage, upkeep parts, director assignment times), plus main-thread profiles (summary and raw V8 profile). Kept 3 days; `EVEJS_PLAYER_BOTS_PERF_LOG=0` turns it off.

## 13. Upstream PRs merged (credit bigbang20061)

- PR #34, performance: disk saves off the main thread, indexed task/roster/market lookups, cached stargate routes, gate jumps shaped (4 per 100 ms, 2 arrivals per system), a compute worker pool (`EVEJS_PLAYERBOTS_COMPUTE_WORKERS=0` off), routes stuck an hour are released.
- PR #35, ships and combat: 5-doctrine ship ladders (drone, missile, projectile, hybrid, laser) as a fallback after the FitALL doctrines; tactical combat AI (active tank, capacitor discipline, EWAR, propulsion, laser crystals, fighters) that the shared combat step fires through; Tech II to Tech I module substitution when out of stock; market Skill Injectors (pilots with surplus ISK buy and use them; on by default); low/null-sec capitals (off by default); director self-healing. New Settings switches: "Multi-doctrine combat AI & progression", "Market Skill Injector progression", "Lowsec/Nullsec capital ships".
