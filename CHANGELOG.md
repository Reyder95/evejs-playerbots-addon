# Changelog

Newest first. The Docker add-on keeps the upstream version number (0.2.152);
the Windows launcher package adds a fourth number for its own releases.

## Unreleased: a smoother first hour, helpers that shoot, and an honest Local

After a restart the game could stutter for a long while, security pilots who
came to help in a fight only used drones, bots never left Local, null-sec
miners were sent to high-sec, and pilots sat docked at headquarters.

**A smoother first hour after a restart**

- **A docked pilot's ship check is remembered for 2 minutes.** Each check
  works out the whole fit (guns, drones, tank), and the bots' director asked
  several times per pilot on every pass. The answer is now kept per pilot and
  ship. A refit, a new ship, new drones or ammunition, or new skills (from
  injectors or a grant) check again at once. In space, the ship is always
  checked live.
- **Less copying of saved data.** The director's settings are read from a
  copy refreshed every 5 seconds; the local defence checks read their state
  without copying it; and a pilot's provisioning record is read on its own,
  not with every other pilot's.
- **Faster patrol planning.** Picking a null-sec patrol system checked
  docking rights at every structure in every system on the way, even where
  an NPC station was the answer. It now only checks structures in systems
  with no NPC station.
- **Replacement ships come a few at a time.** When a ship can't be made
  ready, the pilot's replacement ship now waits its turn like injectors do
  (`EVEJS_PLAYER_BOTS_READINESS_PER_MINUTE`, 6 a minute by default).

**Helpers fire their guns and keep their drones**

- **Security pilots who come to help now fire their guns.** Pilots answering
  a call for help (yours or a corpmate's) only sent drones: they kept closing
  to drone range and never reached the part that fires guns. They now fight
  like every other bot fight: lock, guns, tackle, drones, and an orbit at
  their weapons' range. A pilot with guns and no drones helps too, instead of
  giving up.
- **Retreating pilots take their drones with them.** A helper that has to
  leave calls its drones home and waits up to 8 seconds for them, unless it is
  warp-scrambled or deep in its armor, in which case it leaves at once.

**Local, corp and alliance chat show who is really there** (issue #58)

- **Bots leave Local.** A bot that left your system stayed in your Local list
  until you left and rejoined the channel, so the count only ever went up.
  The game client drops a pilot when the server sends it the same leave
  command it sends when a player leaves; bots now get it too.
- **Offline bots are no longer in Local or the station guest list.** A pilot
  the dashboard shows as Offline (no session and no job under way) was still
  listed while docked in your system. Only pilots online (in a session, or at
  work) are listed now, so Local matches the dashboard.
- **Corp, alliance and militia channels list every member online.** They
  only listed the few members flying near you; members at work out of sight
  count too now, as a player online elsewhere does. Joining the channel lists
  them at once, and arrivals and departures follow within 15 seconds.
- `/botlocal` says how many of the bots in your system are online (in Local)
  and how many are offline.

**Null-sec miners mine at home**

- **Miners of a corporation with a null-sec headquarters mine near it.** When
  the headquarters system had no belts and no NPC station beside belts was
  within the home range, its miners were sent to a high-sec station near a
  trade hub, 20 or more jumps away. They now mine the nearest belts within
  the home range (5 jumps by default) and dock at the headquarters between
  trips, as null-sec players do. The fear setting still applies: with pilots
  kept in high-sec, a null-sec home has no mining. Out of sight the trip
  counts the jumps there and back.
- **A headquarters miner who has to flee goes home**, not to a far repair station that then
  became its new mining base.
- **A mining job ends after 3 empty trips in a row.** Rats, no escort or unsafe
  belts sent miners home empty, and an empty trip never counted, so some jobs
  had run for two days. After 3 empty returns in a row the job ends and the
  director finds the pilot other work (a new mining job starts from home).

**Pilots at headquarters go to work**

- **A player corporation's bots work while its players are online.** They used
  to wait at headquarters for orders, all but 3 of them (the "Bots kept
  working while you're online" setting). They now take jobs like every other
  bot; your orders and fleets still take them off work. The setting
  (`EVEJS_PLAYER_BOTS_HUMAN_CORP_WORKING_MIN`) is gone.
- **Sovereignty pilots with nothing to take guard miners and patrol.** With
  no system to capture and no hub to anchor, they sat docked. They now work
  as security near home: they escort miners who call for help or patrol, in a
  security ship from their hangar, the corporation's stock or the market.
  When there is a target again they board their sovereignty ship and go.

No new settings; one removed (above). Like every restart, expect about an hour
before the bots look busy again, and up to a day for a new or large roster.

## Unreleased: combat pilots back at work

Only about 10 of some 1,700 security and piracy pilots were out fighting. The
rest sat docked, short of ISK or skills for their next ship. These changes
cover security and piracy pilots only.

- **Pilots fly the ship they are sitting in.** A pilot in a fully fitted
  combat ship that it lacked the skills for counted as having no ship, and
  waited for ISK it didn't have to buy another one. It now buys skill
  injectors for the ship it is in (its corporation pays first, then the pilot,
  and anything nobody can pay for is granted free) and goes to work.
- **The corporation pays for losses to NPCs.** When a security or piracy
  pilot loses a ship to rats, its corporation repays it, like a doctrine
  ship, without dipping into its 20% reserve.
- **A pilot always keeps 5M ISK.** A lost ship never takes a security or
  piracy pilot's wallet below 5M ISK, so it can still buy ammunition, fuel and
  repairs. Setting: `EVEJS_PLAYER_BOTS_LOSS_FLOOR_ISK`.
- **A free ship when nobody can pay, out of sight only.** A pilot with no
  ship, whose corporation can't help either, gets a free ship from its ladder
  when no player is nearby. Near you it buys its ship like anyone else, or
  waits. GM assistance follows the same rule for these pilots. Setting:
  `EVEJS_PLAYER_BOTS_FREE_COMBAT_SHIP`.
- **Fixed:** a broke pilot whose corporation's style ship isn't a doctrine
  ship kept trying (and failing) to buy it with corporation help it couldn't
  get. It now gets the free ship out of sight instead.
- **Ships and injectors come a few at a time.** At most 4 GM-assisted or free
  ships and 6 skill-injector purchases start each minute, server-wide. Right
  after a restart, hundreds of pilots were outfitted at once and the game
  slowed to a crawl. A fit that can't be made to fit its CPU or powergrid
  isn't retried for a day. Settings: `EVEJS_PLAYER_BOTS_GM_OUTFITS_PER_MINUTE`,
  `EVEJS_PLAYER_BOTS_READINESS_PER_MINUTE`.
- **Last night's losses are paid back.** The pilots who paid for ships lost to
  the NPC bug on 2026-12-08 get that ISK back, once, about 10 minutes after
  the server starts. Look for `[Feature:refund]` lines in the logs. Setting:
  `EVEJS_PLAYER_BOTS_OVERNIGHT_REFUND`.

After a restart, give it about an hour before the combat pilots look busy.

- **Groundwork for projects (off by default).** Fleets, corporations and
  alliances will soon work toward goals (supply chains, structures, holding
  systems, wars) step by step. This update adds only the groundwork: projects
  are stored and survive restarts, their clocks pause while the server is down
  and for the first hour after a start, and a separate coordinator process
  keeps the caps without slowing the game. A new **Projects** page shows its
  state. Nothing changes in game yet. Setting: `EVEJS_PLAYER_BOTS_COORDINATOR`.

## Unreleased: fewer NPC deaths, a lighter server overnight

- **Bots stop dying to NPCs every few minutes.** Out of sight, a patrol's
  chance of losing its ship is learned from the same patrol flown live near
  you. One unlucky live run used to count as "always lost", and in null-sec
  about one piracy patrol in three ended in a lost ship (about 100 ships
  overnight, mostly Punishers in 9ES-SI and Guristas space). One loss now only
  nudges the odds from the starting guess, the learned odds can never go far
  above it (at most three times the guess, and never above 15%), and live runs
  that were timed over hours are ignored. Odds learned the old way are cleaned
  up when the server starts. Mining fleets fly with a guard now, so null-sec
  and low-sec miners lose far fewer barges.
- **Live patrols are timed properly.** A patrol near you is timed from undock
  until it turns for home or loses its ship, not until it docks hours later.
- **Pilots no longer get stuck in space with nobody around.** A working pilot
  still in space 45 minutes after you left its area docks at a station in its
  system, so empty systems stop being simulated for nobody. Overnight these
  piled up and slowed the whole server down. Setting:
  `EVEJS_PLAYER_BOTS_STALE_SPACE_MINUTES`.
- **Bot steps are not run twice when the server is busy.** A step now holds
  its place for two minutes instead of 30 seconds, so a slow moment doesn't
  hand the same step out again. Setting: `EVEJS_SCHEDULER_LEASE_MS`.
- **Much less garbage for the server to clean up.** Checking whether a pilot
  can fly a ship used to rebuild its whole skill list every time anyone in New
  Eden finished a skill, and pilots without a combat ship swapped through the
  ships in their hangar on every check. Overnight that left the game thread
  spending half its time cleaning up memory. A "yes" is now remembered, a
  "no" is checked again after ten minutes, and a hangar that had no suitable
  ship is only tried again when its ships change.
- **Idle pilots say what they are waiting for.** Instead of "No work in any
  of its corporation's priorities", a combat pilot without a ship now says how
  much ISK it has toward which ship.
- **Fixed:** a ship upgrade asked for a second copy of a module that an
  earlier try had already fitted in another slot.
- **Lighter saves.** A change to one pilot's agent missions saves that pilot,
  not every mission pilot.
- **Memory relief backs off.** When dropping caches doesn't bring memory down,
  the server waits longer before trying again instead of rebuilding them every
  ten minutes.
- **Fixed:** corporation markets couldn't work out what to stock ("getUpgradePackageNeeds
  is not a function"); ship upgrades held on "Saved module is not fitted in
  slot 11" when a module had moved to another free slot; agent mission pilots
  held on a corporation share bigger than their wallet.
- **Clearer diagnostics.** A slow space tick now says where the time went, the
  30-minute feature summary counts systems and bot sessions, the alliances
  page shows each member's application and when it joins (alliance membership
  takes the game's usual 24 hours), and PlayerbotsLogs.bat also saves a day of
  feature lines and server health lines.
- Settle time is unchanged: about an hour after a restart before bots look
  busy, and up to a day for a large roster.
- For the love of the Emperor, please open an issue on the linked github if
  something is not working as intended, rather than reporting it in discord.

## Unreleased: combat pilots stick to their job

- **Corporations claim their neighbourhood and bring their own hubs.** Every
  bot corporation, and every player corporation in an alliance with bot
  members, claims each capturable null-sec system one jump from what it holds
  or has a station in, with no cap. These claims get no free hub: a
  sovereignty pilot with nothing to capture buys a Sovereignty Hub (the
  corporation pays first) or puts one on the corporation's build queue, a
  corporation freighter flies it to the system and launches it at the sun,
  and the sovereignty pilots capture it by Entosis. Claims you make on the
  map still get a hub at once. `EVEJS_PLAYER_BOTS_SOV_HUBS=0` turns the hub
  work off.
- **Fixed: pilots got their starting ISK and skills one at a time**
  (kroryan#50). A counter lost in a merge stopped every provisioning pass after
  its first pilot; the whole roster is provisioned again.
- **Fixed: Delete all bots left "ghost" corporations** (kroryan#51). EveJS won't
  delete a corporation's CEO, and that refusal went unnoticed. Each bot CEO now
  goes last, resigns once alone so the game closes its corporation, and is then
  deleted. New bots found new corporations and can be recruited again.
- **History lists the latest update first, and every column sorts** (kroryan#52).
  Click a heading to sort, click again to reverse.
- **Pilots fly the ships picked for them.** Ships are now picked by money
  and job, not by the skills a pilot happens to have. Before anything is
  bought, a pilot missing skills gets them as skill injectors at the market
  price (paid by its corporation first, then by itself, and granted free when
  nobody can pay): what the fit needs, plus the core fitting skills at V. If
  CPU or powergrid is still short it gets fitting implants the same way, and
  if the fit still won't work it gets the best ship for its job it can fly.
  Capital ships stay behind their gates. What the corporation pays is the
  pilot's debt: the corporation takes 70% of its job profit until it's repaid.
- **Sovereignty pilots run entosis only.** They keep their Entosis Tristan
  and are never sent to combat jobs.
- **Fixed: miners waiting at headquarters for good.** A miner with ore left at
  another station now goes to fetch it instead of waiting docked.
- **Fixed: brain fits with names like "Porpoise (Industrial Command Ship)"**
  were marked unknown. The group in brackets is dropped, and the brain is told
  to write plain names from its list only. An item the brain makes up (such as
  "Medium Moon Ore Compressor I", which doesn't exist) is left out of the fit
  and listed beside it, so the fit can still be added; only a made-up hull
  makes a fit unusable.
- **Bots no longer post web links** (EVE Who and the like), and a rat
  shooting a miner is called a rat, not the corporation's enemy.
- **Fixed: market reads froze the server.** Every market read by a bot copied
  the whole structure table to check market access, even for NPC stations.
  Only structures are checked now, which takes most of the lag off the game
  thread when many bots trade.
- **Corporation markets (phase 1).** A bot corporation whose headquarters is
  in low or null-sec, or more than 8 jumps from its empire's trade hub, opens
  a market at its headquarters station: one of its traders flies home, takes
  a one-time stock (its ladder ships, modules, drones and ammo, and minerals)
  and lists it at the hub price plus 5% and half a percent a jump (15% at
  most). Its pilots buy upgrades and industry materials there before flying
  to a hub. `EVEJS_PLAYER_BOTS_CORP_MARKETS=0` turns it off.
- **Cynos and bridges in plain view.** A jump freighter or black ops ship in
  space where a player can see it asks its corporation for a cyno (a corp
  cyno pilot lights one in the destination) and jumps to it with the jump
  drive; a covert hull warps to a corporation black ops ship in space, which
  opens its jump portal, and jumps through. A refusal, or a cyno that does
  not come within 5 minutes, falls back to docking and jumping unseen.
- **Feature log for overnight reviews.** Every feature from today writes one
  tagged line per event (`[PlayerBots] [Feature:<name>] <event>: ...`, at
  most 30 a minute per feature) and a summary of all counts every 30 minutes
  (`[PlayerBots] [FeatureSummary] {...}`).
- **Black ops bridges and jumps in view.** A pilot in a covert-capable hull
  (stealth bomber, covert ops, force recon, black ops, strategic cruiser,
  blockade runner) is bridged up to 8 ly to a corpmate's covert cyno when a
  corporation black ops ship is in its system, so piracy gangs bridge in. A
  jump freighter or black ops ship in space where players can see it docks
  in plain view, then jumps; a jump under way is not cancelled when players
  show up, since it is made docked at both ends.
- **Fixed: a planetary collection ship outside its colony's system held for
  good.** It flies back to the colony's system first.
- **Corporation markets, the rest.** A restock now takes what the
  corporation's builders made from its office at the market station first,
  puts ships and modules still short on the builders' queue (once a day per
  item), and buys only the rest at a hub. The market also buys the 15 tier-1
  planetary goods, so planetary pilots sell at home. Corporation structures
  that can hold one get a market hub fitted once their other services are
  fueled. Jump freighters and black ops docked at both ends jump to their
  cyno even where players are, since a docked jump is never seen.
- **Market structures and alliance markets (phase 4).** A far-off bot
  corporation of 150 pilots or more puts up a Fortizar in its headquarters
  system for a market hub (an Astrahus cannot hold one). Once its market
  service is online, the corporation's market moves there and the next
  restock fills it. A corporation without an open market of its own uses its
  alliance's nearest one within 10 jumps. Structures under attack are
  defended as before (playerBotStructureDefenseRuntime).
- **Ansiblex networks (phase 3).** A bot alliance holding sovereignty links
  its hub systems with Ansiblex Jump Bridges, a pair at a time: two systems
  within 5 light years that are at least 3 gate jumps apart, the pair that
  saves the most jumps first, one bridge per system, paid for by the
  corporation holding the system. Every pilot of the alliance routes through
  its bridges, live and on paper; a hull a bridge refuses takes the gates.
  `EVEJS_PLAYER_BOTS_ANSIBLEX=0` turns it off.
- **Jump freighters and black ops jump to cynos (phase 3).** Out of sight, a
  pilot in a jump freighter (10 ly) or a black ops ship (8 ly) jumps straight
  to a corpmate in the destination system (its cyno, a covert cyno for black
  ops) instead of taking the gates.
- **Corporation markets (phase 2): restocking and buy orders.** Every six
  hours a trader checks the shelves; goods down to a third of their stock are
  bought at the trader's hub with the corporation's money, flown home and
  listed again. The market also posts buy orders for ore and ice at 95% of the
  hub price (up to 5% of the corporation's wallet a run), and pilots with goods
  it buys sell them at home instead of flying to a hub.
- **Fixed: every idle sovereignty pilot set off to buy a Sovereignty Hub**
  (69 at once in one corporation). Two pilots per corporation buy hubs, each
  for a different system; the rest stand down.
- **Mining missions out of sight are mined on paper.** They used to sit at
  the site with nothing to mine until they gave up; now the ore is mined in
  the site's time and handed in to the agent as usual.
- **Miners stop firing lasers that can't mine the rock.** A module that
  can't mine a rock type (an ice harvester on ore, for example) is skipped,
  the other lasers still run, and a rock nothing on the ship can mine is left
  for another.
- **Population counts pilots on the road.** A pilot flying a route out of
  sight now counts as in space on the dashboard, as players would see it.
- **Pilots get past fitting snags.** A module that has no free slot on the
  hull is left in the hangar, a saved slot that is taken uses another free
  slot, and an extra module of a kind that can only be online so many times
  stays offline. Each used to hold the pilot's upgrade for good. A Tech II or
  faction module nobody sells is swapped for its Tech I version.
- **Courier missions** look for the package in the agent's own station when
  it isn't at the pickup station.
- **News coalitions are real alliances.** A coalition that corporations form
  in the news becomes an in-game alliance under the same name, shown on the
  Alliances page. Its richest member founds it. Members already in other
  alliances leave them to join, one corporation every ten minutes, and then
  wait the usual 24 hours to be accepted. An executor that leaves hands its
  old alliance to the largest corporation left; an alliance left empty
  closes. A corporation the news drops from the coalition leaves the
  alliance too. Only alliances run entirely by bots are touched; player
  corporations and their alliances never are. Settings > Home > Corporations
  per news coalition caps its size (12 by default, up to 40). Pilots near a
  player know their alliance and its member corporations, and the brain
  knows each corporation's alliance.
- **Corporation stimulus (optional, off by default).** Settings >
  Corporations: pay a set amount to any bot corporation whose wallet is below
  a floor, at most once per interval (for example 2,000M ISK below 500M ISK,
  once a day).
- **More varied news and corporation playbooks.** Each broadcast takes a
  different voice and avoids the openings of recent reports, and each
  corporation's playbook is written in its own culture.
- **Conversations in Local.** Bots near a player talk one line at a time,
  each pilot reading the line before it, and any pilot in Local can join;
  a player who speaks is answered in the conversation. A conversation ends
  when it has run its course, after 8 lines, or when it goes quiet, and
  everyone in it remembers what was said. Pilots out of sight no longer hold
  off-duty corp-chat exchanges. What a pilot says draws on its ship, fit,
  hold, job, money, wars and grid, and names in its line (systems, pilots,
  corporations, ships, items) become in-game showinfo links.
- **Corporation ship fits by role.** Each corporation can set its own fits
  for a role: typed in, imported (EFT or ship DNA) or suggested by the brain
  from real fits and items. **Add** merges them into the usual ladder,
  **Replace** replaces it. New roles: mining command, ore hauler and salvage.
- **Capital gates.** Every capital needs a big enough corporation and the
  right space (Rorqual, carriers, dreads and FAX in low or null; supers and
  titans in null-sec held by the alliance), up to the corporation's capital
  limit (Settings > Ship fits, 10 by default). Carriers and supercarriers rat
  around home.
- **Mining fleets with a command ship.** An Orca or Rorqual runs its mining
  bursts, industrial core and compressors, compresses the fleet's ore, mines
  with drones and sends combat drones at rats. Miners compress before
  unloading; an ore hauler (a Miasmos) ferries the fleet hangar home. The
  fleet stays until the belt or moon field is empty. The build plan stocks
  every ladder hull and its modules.
- **Every module gets used.** Painters, neutralizers, nosferatu, ewar,
  boosters, cap boosters, damage controls, smartbombs, bastion and siege,
  micro jump drives, remote repairers and command bursts run when the fight
  calls for them, and switch off 45 seconds after it ends. Against players in
  null-sec, bubbles go up, and modules overheat when the tank or the chase
  needs it.
- **Tractor units and salvage.** A ratter drops a mobile tractor unit after
  clearing an anomaly, scoops the loot and the unit, and calls a corpmate in
  a salvage ship to salvage the wrecks. `EVEJS_PLAYER_BOTS_SALVAGE=0`,
  `_OVERHEAT=0` and `_BUBBLES=0` turn those off (also in Settings > Work).
- **Fixed: the server froze for minutes when a corporation was absorbed.**
  A failing bot corporation used to hand over all its pilots at once, and
  each move rewrites the whole corporation table, so a big corporation could
  hold the game for many minutes (and again after every restart). Absorptions
  are now queued: pilots move one at a time, only while no player is online
  and the server is calm, and nothing starts in the first 15 minutes after a
  restart. A wallet that can't be read no longer counts as broke.
- **One-click brain setup.** The Brain page has Set up automatically (finds
  the local Ollama container or Ollama on this PC, keeps the fastest model
  that can use the bots' tools, or has the brain download one), and guided
  setups for this PC, another PC or an API key. With no Ollama anywhere it
  adds the local Ollama profile (CPU or NVIDIA GPU) to `COMPOSE_PROFILES` in
  `.env`; rebuild once. The dashboard container now mounts `.env` (never
  creating it) for this.
- **Online is real; nobody idles in play hours.** A pilot shows online only
  with a session or a job; every pilot inside its play hours is covered by
  the living floor, so the director gives each one work. More settings:
  director pace (batch size, stuck-job limit, lag halving), sight (jumps
  around a player that are live, how long a pilot you talked to stays real),
  story events (kill reports, incursions, market shocks, absorptions, convoy
  leaks), and corporation stock and hiring.
- **Every setting on one Settings page, in sections**: Work, Population,
  Jobs, Freight, Corporations, News and brain, Advanced, Names and world,
  Reset (`#settings/<section>` opens one). New settings: floor fill time,
  no-job retry, bots kept working while you play, idle pilots sent
  exploring, exploration range, PI wider search and its retry, corporation
  ship re-issue wait, work-order moon range, convoys on/off, convoys per
  region, courier reward and its limits, escort cargo values, news
  mentions in Local, chat reply wait, and the brain's thinking bursts. The
  brain's model server and the director process switch moved here from the
  Brain and Director pages.
- **Dashboard graphs and cargo.** The server keeps 24 hours of one-minute
  samples (population against the living floor, jobs mix, lag, memory,
  sessions, director results) and the pages graph them. A new Freight page
  shows what every pilot on a job is carrying and the convoys; each
  corporation has a Hangars tab. A new page clears at once instead of
  showing the last page's content under its title; Processes polls one
  request at a time.
- **Null-sec work orders mine at home.** `/bots corp work` for a corporation
  whose HQ is in low or null security no longer sends its miners to the
  nearest high-sec belts. They mine in the corporation's own space: a live
  moon field of the corporation or its alliance within 3 jumps of the HQ
  first, then the territory's mining base, then the HQ's own belts.
- **Dashboard counts on-paper pilots.** Online and In space now count
  pilots working out of sight as players see them: online when the online
  list shows them, in space when their job has them undocked on paper. The
  real session counts stay in the snapshot (`roster.sessions`).
- **Made-job explorers range further.** A pilot given exploration as a made
  job will fly the whole exploration range (6 jumps) for a stale scan, not
  just 2, so each corporation has well over a handful of targets (live, about
  10, one explorer each). The gate ring around a base and the wormhole index
  are cached for the choice.
- **A plain `docker compose` keeps the bots.** The installer sets
  `COMPOSE_FILE` in `.env` to compose.yaml plus the bots' override (keeping
  any files already listed), so restarting the server by hand no longer
  drops the bots' API and leaves the add-on looping on "fetch failed".
- **Fighters' made job is an escort; corp ship issues throttled.** Security,
  piracy and sovereignty pilots with nothing to do no longer get exploration
  or gathering trips (they were released as off their job at once). A pilot
  issued a corporation ship is not issued another for 20 minutes.
- **Fewer stuck pilots, more called in.** An upgrade to a ship the pilot
  cannot fly, with no ship to go back to, now ends instead of holding the
  pilot for good; a full hold no longer stops a fit (the pilot flies
  without the extra charges). Below the living floor, pilots outside their
  play hours are offered to the director after the idle ones, and the floor
  fill still halves its batch when tick lag passes three times the limit.
- **PI pilots look further for a colony.** With no site and kit within the
  normal range (5 jumps), a PI pilot searches up to 12 jumps (at most once
  every 15 minutes), and with none there takes a made job instead of
  retrying the colony.
- **Explorers fly Sisters of EVE ships.** A new exploration ship ladder:
  the Astero, then the Stratios, each with a Core Probe Launcher and Relic
  and Data Analyzers. Explorers buy the next one when they can afford it, and
  GM outfitting puts most explorers by trade in an Astero and the rest in a
  Stratios. A pilot in that fit opens more data and relic containers; one in
  any other ship, fewer.
- **Exploration as a made job.** A pilot with nothing to do, after its own
  trade, is given a gathering run, an exploration trip or (security pilots)
  a mining escort, tried in an order set by its ID so the jobless spread
  across them. Exploration taken this way is held to a quarter of the roster
  (`EVEJS_PLAYER_BOTS_FALLBACK_EXPLORE_SHARE`, 0 to 1). An explorer scanning
  or walking a wormhole chain on paper counts as in space.
- **Floor fill paced on the hit rate.** Below the living floor the director
  sizes each batch for the share of tries that come back with a job, so the
  floor still fills in ten minutes when most tries find nothing. The perf log
  records the floor shortfall, the top reasons for empty tries and the jobs
  assigned.
- **Freight convoys.** Corporation hauling is posted as public courier
  contracts (complex to headquarters with goods to sell, headquarters to
  complex with industry stock); the corporation's and its alliance's
  freighter pilots take them, with an escort scaled to the cargo value.
  Leaks, departure sightings and lost-convoy news tell players where to hunt;
  the map API lists the trade routes. Allied runs (a corporation without a
  complex sends its stock to an alliance mate's), fuel runs to low/null-sec
  structures, and cynosural field sightings in the news.
- **Crowding limit only near players.** Out of sight the per-system limit
  sent idle pilots on endless relocation trips (510 in 5 minutes) instead of
  work.
- **Builders work at the engineering complex.** A bot-run corporation's
  industry hub is its own Raitaru/Azbel/Sotiyo nearest headquarters with a
  manufacturing plant online: builders travel there, the first opens the
  corporation office, and the production chains run there; raw deliveries
  for the builders go there too. With no complex, its industry specialists
  buy a Raitaru for the headquarters system, anchor, core and fit it, and
  the builders wait (the floor covers them). Not yet: reactions at a corp
  refinery, invention and capital lines at the complex's own modules, and
  selling finished goods from the complex (they wait for the hauling rework).
- **Undocked trades work in space on paper.** Pilots mining, patrolling,
  flying mission sites, gathering, collecting PI or doing sov work out of
  sight are out at their work site, not station guests. **Sov captures run
  on paper** out of sight through the game's capture authorities (warm-up,
  scoring, a strontium per five-minute cycle, the system's capture ticked
  each minute); about 50 sov pilots used to sit "scoring" doing nothing. A
  player within a jump stops the paper link and the pilot flies it live.
- **The floor holds as a working count.** Below the living floor the
  director no longer slows down for lag or slow batches: the missing pilots
  are sent to work within 10 minutes (paced on the whole floor). Pilots out
  of sight work on paper, so this costs little; lag still trims the cap above
  the floor. The perf record shows `floorShortfall`.
- **Memory leak fixed** (from the CPU/PG check, 5 Dec): the fit and skill
  checks kept the game's skill maps, which the game replaces whenever any
  pilot's skills change; 5 GB in 11 hours starved the server. They keep a
  fingerprint of the pilot's skills now.
- **Missions are cheap again** (evejs-performance): each character's
  mission state is checked once, a read no longer rewrites the table, and a
  change copies only that character.
- **Bots train their skills through the skill queue** (kroryan PR #46 by
  GerritVK, merged 6 Dec; details further down). Merge fix: the skill trim
  in provisioning keeps every skill a pilot is training or plans to train,
  so the two never undo each other. Also from the rebased PR #44: a pilot
  that changes job is re-profiled with its stored profile version.
- **Absorbed corporations are wound up for good.** A failing bot corp taken
  over by a friendly one used to keep its CEO, its hangars, six of its seven
  wallet divisions and its structures, and stayed open with one member. Now
  every pilot, every wallet division, every hangar stack (to the absorber's
  office at the same station, or its Corporation Deliveries there) and every
  structure moves to the absorber, then the old CEO resigns alone and the
  game's own liquidation closes the corporation; the CEO then joins the
  absorber. The news story runs once, when the corporation is closed.
- **Fits that do not fit CPU/PG take their plain twin.** Choosing a fit now
  asks the game's fitting engine whether every module goes online on the
  hull with that pilot's skills and implants; when it does not, the pilot
  gets the same fit with plain modules (as for a fit it lacks skills for). A
  module that still will not go online at fitting time switches the pilot
  to the plain twin on the same hull before the fit is retired. The perf
  log counts these checks (`fitChecks`).
- **Market prices in Docker.** The server read prices from the host-side
  market database path, which does not exist in the container, so every
  price fell back to the item's base price (ship values, GM costs, budgets
  and loss values were all off). The compose override now points it at the
  database the Docker market daemon serves (`EVEJS_PLAYERBOTS_MARKET_CONFIG`,
  default `/app/docker/market-server.toml`).
- **Data pilots** (step 1 of the performance plan, docs/performance-options.md).
  A pilot is real (a registered session, a ship in space) only in space in a
  player's system or one jump away, or for 30 minutes after a player talked
  to it in private or opened a trade with it. Every docked pilot is data,
  even in a player's system: it works its job without a session, is still
  listed in that system's Local, and can still answer chat. A docked pilot
  that undocks where a player can see becomes real first. Pilots asleep
  between steps out of sight step 1 minute apart while the server keeps up,
  up to 10 minutes as it falls behind. Bots in a player's corporation no
  longer keep a session for that alone. `EVEJS_PLAYER_BOTS_DOCKED_DATA=0`
  brings back the old rule.
- **Docked data pilots in guest lists.** A station's or structure's guest
  list shows docked data pilots too (a find-and-replace edit to
  `services/_shared/guestLists.js`), and players docked there are told when
  one arrives or leaves.
- **Fights out of sight destroy ships.** Bot corporations at war that meet
  where no player can see still fight on paper (fit DPS against hit
  points), and now the loser's ship is destroyed for real: about half of
  each stack it carried drops into the killer's hangar where it is docked,
  the rest is gone, and the killmail lists both. Losses to rats on a
  simulated mining, mission or PI trip keep the old rule (the pilot pays for
  a replacement and flies on). `EVEJS_PLAYER_BOTS_PAPER_LOSS_REAL=0` brings
  back the old rule for fights too.
- **Autoscale** (step 2). The working cap follows what players would feel
  and whether bot jobs run on time: event loop p95 over 100 ms or steps
  starting over 60 s late cuts it to 90% of what is working; both well
  inside lets it grow 10% (every 30 s). When work stays over the cap, pilots
  take turns: the one longest at its job stops, as a player logs off, and
  rests 30 minutes; the longest-idle come back first. Pilots near a player,
  on fleet duty, controlled by or recently talking with a player are never
  cut. `EVEJS_PLAYER_BOTS_AUTOSCALE_LAG_MS`,
  `EVEJS_PLAYER_BOTS_AUTOSCALE_LATENESS_MS`, `EVEJS_PLAYER_BOTS_AUTOSCALE=0`.
  The perf record shows the cap's reason, resting pilots and cuts.
- **Autoscale follow-up (first live hour).** The cap sat on the old Cap
  floor (1,000) while bot steps ran 2 to 12 minutes late, so it could not
  cut. Under the autoscale its own floor applies
  (`EVEJS_PLAYER_BOTS_AUTOSCALE_FLOOR`, 100). A CPU profile is now also taken
  when bot steps run over 5 minutes late, and at once when a file named
  `profile-now` is put in `_local/playerbots-perf`.
- **Space tick (live profile, 2026-12-06).** The space tick was 53% of the
  server's CPU with ~100 bots in space and no players. EveJS performance now
  checks tethering distance before access (21%) and reads one system's ESS
  bank instead of all (5%). Systems with no player in them rebuild their
  structures' scene entities every 30 s instead of every 4 s (8%).
- **Half the roster works** (the living floor; 2,514 of 5,028 pilots), players
  online or not. Half is about the share of pilots inside their play hours
  at any moment (54% measured), so every pilot awake works and each
  corporation keeps about half its pilots busy; docked pilots are data, so
  this costs little (1,000 working took 22% of the main thread). When fewer
  would work, pilots outside their play hours or resting from an autoscale
  cut are called in, from the corporations with the smallest share of their
  pilots working first. The autoscale never cuts below it either. It never
  goes under 500, and is capped by Work slots. Change it on the dashboard:
  Settings > Work > **Living floor (% of roster)** (default 50). The
  autoscale's floor replaces Director cap floor while the autoscale is on.
  `EVEJS_PLAYER_BOTS_AUTOSCALE_FLOOR` and `EVEJS_PLAYER_BOTS_MIN_WORKING`
  still set fixed numbers. The perf record shows how many were called in.
- **Review round (Luna's answers, 2026-12-06).**
  - *A late brain:* when the brain misses a player's wait (a PM, an
    @mention, corp or fleet chat aimed at a bot), the bot says in character
    that its comms are lagging, the server log and the dashboard (brain
    status: late, lastLate) record it, and every bot runs on its own lines
    (the brain-offline routine) until the brain answers a probe on time
    again (one a minute). Chatter a bot was not asked stays quiet.
  - *Brain bursts:* 5 minutes out of every 30 (was 2 of 15).
  - *Autoscale floor:* half the roster (was 100, then 500).
  - *Delayed Local:* a docked bot is listed once it has spoken there, as
    players are.
  - *Plain fits for every bot:* a catalog fit a pilot cannot take as it is
    (parts it cannot use, or over budget) falls back to its plain-module
    twin, so it can still fit and fight. A pilot given the twin keeps it.
  - *Shots on bots that did no damage* are counted by reason in the perf
    record (tethered to a structure, no damage in the shot, cross-scene,
    already destroyed). A ship tethered at a structure cannot be damaged
    (EVE rules) until it aggresses.
  - *News:* reaches players: each is joined to Galactic News once (they can
    leave), gets one mail a day with the top stories (every player account,
    on its first character), now and then (5 to 40 minutes apart, at
    random) hears a bot in their system bring a story up in Local, and gets
    a "Galactic News" bulletin in their own corporation once its CEO turns
    it on (`/bots corp news on`, or the checkbox on the corporation's
    Overview in the dashboard) and a bot member may post one.
    Reads like a news broadcast (the desk's opener, a dateline, the brain's
    report in its bursts; a story waits up to 35 minutes for its report).
    Kills become a six-hourly kill report with no ISK figures; pilots
    getting rich or broke and other ISK stories are not news. Several
    wordings per kind, never the same kind twice in a row, and new stories:
    wars declared, structures under attack, alliances founded.
- **Regression fixes (2026-12-06 night).**
  - *Almost no bots worked.* Bot jobs ran ~30 minutes late with the game
    thread 70% idle, and the autoscale read that as load and cut the cap to
    its floor. Late jobs now count only while the thread is busy too
    (event loop p95 over half the lag limit), and the cap grows whenever
    the thread is not busy.
  - *Why jobs were late.* The scheduler process handed out each batch of
    leased jobs only after a durable save of its whole job table (seconds,
    up to half a minute next to a large save), 64 at a time. Bot steps
    (`playerbots.*` jobs) are now handed out as soon as they are leased and
    saved with the save that follows; every other job keeps the strict
    order. `EVEJS_SCHEDULER_PLAYERBOTS_FAST_PUBLISH=0` restores it. The perf
    record now shows the scheduler's dispatch (running, queued, waiting).
  - *Chat and brain decisions empty.* The brain was switched to qwen3:30b,
    a reasoning model: on Ollama it spent each request's token budget
    thinking, so chat lines and JSON decisions came back empty or late.
    Reasoning models (qwen3, deepseek-r1, ...) are now asked not to think
    (`think: false`; `BRAIN_THINK=1` lets them), and leftover thinking is
    stripped from answers.
  - Profiles on late steps only while the thread is busy too.
  - *Bots in a player's fleet are always real*, docked too (they were data
    while docked, so the fleet window, fleet chat orders and warps could
    miss them). A bot that accepts a player's invitation is registered at
    once; such bots are never cut by the autoscale.
- **CONCORD corporations fly Marshals** (Luna, 2026-12-05). Their pilots
  had never got one: a Marshal needs Black Ops (itself on a Battleship V),
  the catalog's Marshal fits carry officer and deadspace modules over the
  GM budget, and CONCORD hulls are not on the market.
  - *Doctrine mix:* half of a CONCORD-style corporation's fighters fly
    Marshals, 35% Enforcers, 15% Pacifiers (by pilot). A pilot not yet
    trained for its hull flies the biggest CONCORD hull it can meanwhile.
  - *Plain fits:* CONCORD fits swap faction, deadspace and officer modules
    for the Tech II (else Tech I) module of the same kind; the original fit
    is used only when no plain one fits the hull.
  - *GM assistance on:* the pilot gets its hull, fit and every skill they
    need at once (the hull is not held to the GM budget, its parts are), and
    a pilot in the wrong CONCORD hull for its share is moved to the right
    one.
  - *GM assistance off:* the pilot's bought skill injectors go to its
    CONCORD hull's skills first; the hull itself still has to come from
    someone selling it.
- **Startup "database is locked".** A startup save took 32 s, longer than
  EveJS's 30 s wait for the database, so the scheduler failed to start and
  the server stopped. The server now waits up to 180 s
  (`EVEJS_GAMESTORE_BUSY_TIMEOUT_MS`).
- **Autoscale cuts wait for pending stops.** A pilot told to stop stops at
  its next step; until then it still counts as working, so it is not cut
  again and no other pilot is cut in its place.
- **EveJS performance add-on.** The fixes to stock EveJS files now live in
  their own add-on (a separate repository, `evejs-performance`) that the
  installer installs with Playerbots, carried in the package under
  `vendor/`. Files both add-ons change (`xmppStubServer.js`,
  `chatRuntime.js`) are no longer replaced whole: each add-on applies its own
  find-and-replace edits (`integration/patches`, `evejs_patch.py`), so they
  install in either order. An earlier whole-file install is first put back
  to stock from its backup. The installer asks how much of the PC EveJS may
  use (`--share half|all`, default half): the server heap and Node's worker
  pool, written to `.env` unless set there by hand. The native package still
  installs whole files, with both add-ons' edits in them.

- **Load (2026-12-05 live profiles).** Four hot spots from the server's own
  CPU profiles, about 45% of a busy minute after a recall:
  - a playerbot gets no Local member lists (it has no chat client), so a
    bot moving system no longer lists the whole room for every bot in it
    (`_secondary/chat/chatRuntime.js`, now carried as an overlay);
  - the chat server remembers which character a client is for 2 s instead
    of searching every session for every client on every move;
  - corporation role masks read titles in place instead of copying the
    whole corporation (`corporationRuntimeState.js`, now an overlay);
  - looking a pilot up by name no longer rebuilds the roster directory
    after every character write (a recall did that once per pilot).
- **The brain works in bursts.** Pilots' lives, news, off-duty talk, corp
  reviews and job picks run 2 minutes out of every 15
  (`BRAIN_BURST_MS`, `BRAIN_BURST_EVERY_MS`; 0 thinks all the time), and
  not while a player is talking. Chat lines, gang calls in a fight and bot
  talk in a player's local are answered at any time.
- **Chat replies had too little time.** A reply to a player waited 10 s, less
  than one queued request on a 24B model, so bots stayed quiet whenever
  the GPU was busy. It now waits 25 s, and the brain retries a line once
  when it timed out.
- **The perf record says more.** Each line now has the brain's counters,
  why bot lines were or were not said, working pilots by job and stage, and
  how many idle pilots are outside their play hours.

- **A living universe** (docs/living-universe.md, from the maintainer's
  brief: "feel alive, not hard-coded").
  - *Pilots have lives.* Each pilot has traits (risk, social, greed,
    loyalty, cunning) born from it and drifting with what happens: a loss
    makes it more careful or more cunning, never a caution loop. Loyalty
    follows its corporation's fortunes (0.95 in a real player's corp).
    Pilots remember players: big things forever, small talk fades, and
    corp-mates' opinions spread as gossip. Traits change how they fly: bold
    pilots pick fights, careful miners leave earlier, fickle pilots ignore
    help calls.
  - *The brain lives with them.* A continuous life loop keeps the GPU busy:
    each snapshot, pilots near players and a slice of the roster get a mood,
    a private thought, trait shifts, new feelings and at most one act: say
    something, post a real WTS/WTB/recruitment ad, reach out to a player
    (local or EVE mail), ask for help, offer paid work, apply to a player's
    corp, hold a grudge (its corp marks the player's hostile), quit, change
    career (rare), retire (rookies replace them). Player chat still goes
    first. The pause for `gemma4` is gone.
  - *Players and pilots.* Recruitment ads in local bring a slow trickle of
    pilots (corp-less first, never from player corps, member limit applies);
    "WTB x" brings a trader who lists it at your station; a pilot can be
    talked into joining your corp; hired work pays when it ends with you
    alongside. Friends take your orders and invites from outside their
    corp; enemies refuse; your own corp-mates obey but resent it.
  - *The story.* Everything notable goes into one log: the dashboard's new
    Story page, a "Galactic News" chat channel (brain-written headlines),
    EVE mail to the players a story involves, and each bot corp's news
    bulletin.
  - *Events nobody started.* Pirate incursions (piracy corps surge into a
    nearby low/null region for days), market shocks (shortages and gluts
    traders react to), wealth and ruin, failing corps absorbed by bigger
    friendly ones, failing CEOs replaced, coalitions that drag members into
    each other's wars (the brain forms and breaks them).
  - *Hours.* Pilots live in time zones (server, European, Asian) and only
    start new work in their own play hours unless a player is near; more
    come online while players are on. Bot chatter scales with how many are
    in local and now covers the news.
  - *Performance.* The fit-skill check is cached per pilot and fit until its
    skills change (it made ~5 GB of garbage an hour).
- **Ship stock at headquarters.** A bot corporation keeps one combat ship
  for every 3 security and piracy pilots at its headquarters: its ship
  style's best fit at tier 3 and at tier 2, with modules, drones and ammo.
  Its industry chain builds what it can (and never sells that stock), and
  its trade pilots haul the rest in: Jump Freighters first, Freighters (with
  escort) only when the corporation has no Jump Freighter pilot. They
  collect the corporation's own goods from its other offices, else buy at
  the trade hub that stocks most of it nearest headquarters, with
  corporation money (up to 30% of its wallet, 5 billion ISK at most a run,
  one run per corporation every 2 hours). A pilot rearming at headquarters
  takes a whole package it can fly from the stock and fits it, before GM
  assistance (only when switched on) or a market trip.
  `EVEJS_PLAYER_BOTS_CORP_STOCK=0` turns it off.
- **No CONCORD for helpers.** Corp-mates answering a help call or a
  structure alarm shoot only when it is lawful: rats, low and null
  security, criminals and suspects, war targets. Otherwise they stay out.
- **Fleet invitations.** Bots join fleets of their corporation, alliance,
  trade-deal partners and other bots only; anyone else's invitation lapses.
- **Miners warp off from pilots.** Drones go on rats only; shot by a pilot,
  a miner calls for help and leaves. Miners no longer hunt intruders.
- **The ship-maker switch is spread over a day.** Pilots already in another
  maker's hull switch in their own slot within 24 hours of the rule first
  running (kept across restarts); a pilot that needs a ship anyway switches
  at once.
- **Pirates rotate when idle**, every two hours by pilot: a gate camp, a
  roam for haulers and miners, or ratting when the ship is fit for it.
- **Lag: the biggest hotspot is gone.** About a third of the server's main
  thread went to Crimewatch looking up a client session for every pilot
  with a timer, on every scene tick, with a full scan of all sessions for
  each bot (bots have no client session). Bots now skip that pass and it
  runs once a second for the whole server instead of once per scene.
- **Bots defend their corporation's structures.** Shooting a bot
  corporation's structure raises the alarm: up to 12 security and piracy
  pilots of the owners, their alliance and their trade-deal partners come
  (in space in the system: lock and fire; docked there: undock; idle within
  5 jumps: fly in and hold the structure's grid). The attacker's corporation
  is marked hostile; a player corporation that attacks three times in a day
  gets a war declaration (normal bill and timer). A structure knocked into
  reinforcement gets a defense fleet of up to 24 pilots (within 10 jumps) on
  its grid 15 minutes before the timer. Corp chat sounds the alarm and a
  pilot on grid answers the attacker in local. Player corporations'
  structures are left to their players. `EVEJS_PLAYER_BOTS_STRUCTURE_DEFENSE=0`
  turns it off.
- **Player-led gangs.** The fleet boss or fleet commander gives orders in
  fleet chat, in plain words, to the bots of their corporation or alliance
  in the fleet: link a fitting (a saved fitting link or ship DNA) and they
  get that ship (GM assistance supplies it when on, otherwise they buy it
  with the corporation helping); "undock", "follow" / "on me" / "warp to
  me", "escort" / "guard me", "attack" / "shoot my target" (your latest
  lock), "primary <name>" (a ship or pilot on your grid, lawful targets
  only), "stop" / "stand down", "dock up". Several at once work ("undock and
  follow"). Anything else that reads like an order is read by the brain.
  Follow and escort are standing orders: bots fall back in after an attack
  or a refit. Bots answer "copy"-style in fleet chat.
- **Guns fire when the lock lands.** A combat step that starts a lock steps
  again as the lock completes, instead of waiting for the next step (4 to
  15 s) for the first volley. Fights started on sight are kept going every
  beat while the target lives.
- **Intel and threats in chat.** Players' local, corp, private and fleet
  chat is read for intel: "reds in Jita", "gang +10 in X", "camp on the
  gate" make the bot corporations that heard it log the sighting, pull
  their miners out of that system and send up to 4 security pilots to
  patrol it (within 5 jumps of home). "Coming for your Astrahus" puts up to
  6 guards on the grid of the threatened corporation's structures. A bot
  named in corp or fleet chat answers there, with the brain's tools.
- **The brain knows more.** Every line a bot writes now carries its ship,
  where it is, its wallet, its corporation's standing orders and enemies and
  what happened to its corporation lately; structure attacks, timers,
  threats and chat intel go into the corporation's memory. Job picks see
  each pilot's ship and wallet. WTS/WTB talk offers the trade-deal tool.
  Player chat and fleet orders still come before background thinking.
- **Corporation ship makers are strict.** When a corporation's ship style
  names hull makers (CONCORD, Caldari, a pirate faction...), its security and
  piracy pilots fly only those makers' hulls. No more falling back to another
  maker's doctrine ship, ladder hull, hangar ship or GM outfit; a tier the
  makers lack gives their nearest tier below. A pilot docked in another
  maker's hull is not fit for combat: it goes to headquarters and switches
  (hangar ship of the style, GM outfit, or the corporation helps buy one),
  or waits there. In space it still fights with what it has. A style naming
  only weapons stays a preference. Sovereignty (entosis), mining and hauling
  pilots are not limited.
- **Bot corporations choose their ship style.** Player corporations set
  theirs on the dashboard or in chat, and keep it. A bot corporation without
  one flies its race's hulls (the corporation's race, else its CEO's) until
  the brain's hourly corporation review picks a style for it (1 or 2 of
  Amarr, Caldari, Gallente, Minmatar, navy, plus at most one weapon). The
  pick is kept; the brain may change it only when the corporation keeps
  losing ships (10 or more losses over 3 days, more than twice its kills).
  It never overwrites a user's setting. The dashboard shows who chose each
  style.
- **Security and piracy pilots shoot first.** In space, idle or on a combat
  job, they lock and fire on war targets and criminal or suspect pilots
  anywhere, on corporations marked hostile in low and null security, and on
  rats in their corporation's space (within 5 jumps of home or its claims).
  A combat job takes the target as its defensive target and resumes its
  work after. Jobs that already hunt these (war, gate camps, nullsec fights
  for players; ratting for rats) keep picking their own. Intruders in
  claimed nullsec are hunted as before. `EVEJS_PLAYER_BOTS_PROACTIVE=0`
  turns it off.
- **Security and piracy pilots fly combat ships only.** They are never sent
  mining or hauling any more: not when they have no combat fit, not on a
  combat cooldown, not after a mining refit, not as a fallback or last
  resort. One without a working combat ship (in a mining ship, capsule or
  unfit hull) goes to its corporation's headquarters and boards a fitted
  combat ship from its hangar there; with none, GM assistance (when on)
  supplies one, otherwise the corporation helps buy its doctrine ship; with
  nothing to pay, it waits docked at headquarters. A pilot whose patrols
  found nothing patrols the belts where its corporation's miners work, and
  camps a gate when there are none (pirates camp gates). Mining, hauling,
  trade and industry jobs a security or piracy pilot still holds are stopped
  at once. Sovereignty pilots only deploy sovereignty hubs and run entosis
  links (no mining, hauling or war drafts).
- **Fighters shoot back at rats** whatever job they are on (travelling,
  buying a ship, a mission), instead of only waking up or being sent home.
- **Corp help.** Every attack on a bot, by a pilot or by rats, brings up to
  4 of its corporation's security and piracy pilots: those in space in the
  system fight on any job (a combat job takes the attacker as its target),
  docked ones with a combat ship undock and go after the attacker, and idle
  ones within 2 jumps come and patrol the victim's system.
  `EVEJS_PLAYER_BOTS_CORP_HELP=0` turns it off.
- **Empty guns.** A gun or launcher with nothing loaded is loaded from the
  hold first; with nothing to load it is left alone for a minute instead of
  being triggered dry every step (the drones fight on). The logs showed two
  ships firing 12 empty weapons every few seconds for 8 minutes.

- **Security, piracy and sovereignty pilots do their own job.** They were
  being handed station chores first: selling returned stock, hauling for
  structures, buy-order and courier runs, PI collection and colony setup.
  Now they look for a mining fleet to guard, then patrol, camp gates or
  fight, and leave the chores to miners, haulers, traders and builders.
  A run already under way finishes first. `EVEJS_PLAYER_BOTS_COMBAT_JOBS_ONLY=0`
  restores the old behaviour.

## Unreleased: community fixes merged (kroryan PRs #20, #41, #42, #43, #44)

- **Lighter saves and memory.** The world store caches its database
  statements, saves only the rows that changed, keeps a short fingerprint of
  each table instead of a full copy, and loads static reference tables only
  when something asks for them. Finished customs cases and old grudges are
  cleared out on their own. (#41, #43, @bigbang20061)
- **The scheduler wakes up on time.** A freed slot now wakes the next due
  step at once, shutdown stops the bot loops cleanly, and the space tick does
  less work per scene. The queue default stays at 256: refused steps are
  retried, and a longer queue only made them wait longer. (#42, @bigbang20061)
- **Corporation buy orders get real deliveries**, and a batch of gameplay
  fixes for weapons, wallets, high-sec and the brain sidecar. (#44,
  @bigbang20061)
- **Live budget on the dashboard.** Settings has a "Live budget (out of
  sight)" field. It stays **0 by default**: out of sight, bots are simulated
  and only a player's area is live. (#44)
- **Planetary colonies spread out.** A pilot setting up a colony looks for a
  quiet high-sec system within a few jumps and plans where to buy its kit
  before it leaves, instead of everyone crowding the same planets via Jita.
  `EVEJS_PLAYER_BOTS_COLONY_SEARCH_HOPS` (default 5) sets how far it looks.
  (#20, @git-greatguy)

For the love of the Emperor, please open an issue on the linked GitHub if
something is not working as intended, rather than reporting it in Discord.

## Unreleased: security forces fight again, standing orders, HQ stewards, better chat

- **Explorers and a wormhole map.** Exploration is a new job inside every
  bot corporation (about one pilot in eleven by default; the new **Chart the
  unknown** standing order leans a corporation into it). An explorer flies to
  a system near its base and walks the wormhole chain from there: in each
  system it scans every signature, runs the data and relic sites (loot from
  EveJS's own container loot tables), then takes the next hole and repeats.
  It heads home once the haul is worth 25M ISK (or the chain runs out) and
  drops it off by the corporation's rules for mined ore: headquarters
  deposit, the Industry hangar for invention, or the market. Explorers carry
  two Needlejack filaments; one stranded behind a collapsed hole scans for a
  way out, uses its corporation's map, and filaments out to null-sec when
  there is none. Each corporation gets its own wormhole map, like a wormhole
  mapper: **World > Wormholes** on the dashboard (corporation picker at the
  top right) shows the chain with signature IDs, hole types, where each leads,
  mass, life and ship size, every system's class, effect, statics and
  signatures, and stranded explorers; `GET /v1/map/wormholes?corp=` serves it
  to map add-ons. The sites and wormholes are the server's real ones (a
  system's sites are created when an explorer scans it); probing, the jumps
  and the hacking minigame are resolved on paper unless a player is in the
  system, when the explorer is put in space where it can be caught. Explorers
  train Astrometrics, Hacking, Archaeology and Survey through the skill
  queue. `EVEJS_PLAYER_BOTS_EXPLORATION=0` turns the work off.

- **Bots train their skills like players.** Until now a bot's skills only
  grew from Skill Injectors it bought once its wallet was well above its next
  ship's price, so most bots never trained at all. Every bot now keeps a real
  skill queue: when it would run out within a day, more levels are added from
  the bot's job plan (combat fits for security, piracy and sovereignty;
  manufacturing and science for industry; planetary interaction; hauling for
  trade), prerequisites first. Training runs at the normal rate and finishes
  offline. Missing skillbooks are bought from the bot's own wallet at the
  skill catalogue's price while it keeps a 20M ISK reserve; nothing is
  granted. The bot's drawer shows the skill in training and when the queue
  ends. `EVEJS_PLAYER_BOTS_SKILL_TRAINING=0` turns it off.
- **Override button.** The dashboard's top bar has an **Override** button.
  Press it and all bot work stops at once, so the game thread is free for
  players to log in and play: the director hands out nothing, no operation
  takes a step, and no travel leg or industry step starts. Pilots stay where
  they are. Press it again and everything resumes where it stopped. A banner
  shows while it is on, and it is kept across restarts.
- **Fixed: combat ships that sat in a belt and did not shoot.** A fleet
  guard could pass as a combat fit with empty guns and an empty hold (a
  hull taken from a saved or catalog fit, such as a Kronos). In the belt
  the combat step then reported "out of ammunition" and the guard left to
  dock, and docking never gave it any, so it came back and left again.
  Three changes:
  - A combat pilot that docks with empty guns now **rearms**: for each kind
    of weapon it takes a standard charge the weapon accepts (antimatter,
    EMP, multifrequency crystals, Scourge missiles), up to half its free
    hold, and pays the market reference price plus 20% from its wallet. The
    charges come from the station's stores, so it can rearm where nothing
    is on sale. It happens after a withdrawal, after any retreat to a
    station, and before a fleet undocks with its FC.
    `EVEJS_PLAYER_BOTS_REARM=0` turns it off.
  - A ship with **drones still in its bay** is no longer "out of
    ammunition": it stays and fights with them.
  - The pilot's log says what it took on and what it cost, or why it could
    not.
- **Memory relief.** After ten hours with 5,000 bots the server's heap sat
  at 90% of its limit and the game loop froze for seconds at a time
  collecting garbage. Most of it was two EveJS caches with no size limit,
  keyed by character and by ship (skill maps and fitting snapshots), which
  thousands of bots fill. The add-on now measures the heap every two
  minutes and, above 70% of the limit, drops every cached skill map and the
  fitting snapshots of bots that are not in space (at most every ten
  minutes). Both are rebuilt on next use. `EVEJS_PLAYER_BOTS_MEMORY_TRIM_AT`
  sets the percentage; `EVEJS_PLAYER_BOTS_MEMORY_KEEPER=0` turns it off.
- **Hiring.** Corporations buy new pilots. The Corporations page has a
  Hiring panel: order any number of new pilots for a corporation at any
  time; each costs 5 million ISK for a small corporation, rising to 25
  million at 500 members, paid from the corporation wallet as the pilot
  joins. Each bot corporation orders on its own once a night: about 100
  while it is small, down to 10 as it grows, as far as half its wallet, its
  member limit and the roster target allow. Orders wait in a queue and are
  filled together in one nightly window, from 04:00 server time once no
  player is online and tick lag is low (from 07:00 it starts with players
  online, lag permitting). While it runs every bot stands down: the
  director hands out no new work and no new travel leg starts (a pilot in
  the middle of a fight or a mining cycle finishes it); a banner shows on
  every dashboard page; the hiring corporation's leaders get a mail when it
  starts and when it ends, with the number of pilots added, the order and
  the price; its corp chat gets a line; and local gets a short notice where
  players are. New pilots take the jobs the corporation is shortest of. At
  most 500 join a player corporation a night (the rest carry over), an
  order that cannot be paid for or fitted is retried for three nights, and
  a player's order may take the roster past the Settings target, which is
  then raised to the new size (never past the roster ceiling).
  `EVEJS_PLAYER_BOTS_HIRING=0` turns it off.
- **Trade deals and standing.** The Reputation page has a Trade deals
  panel. A deal joins two corporations: a player corporation with a bot
  one (it accepts unless they are hostile or at war), two bot corporations
  (they open these on their own), or a bot corporation proposing to a
  player one (accept or decline on the page; a mail tells you). You can
  also ask a pilot of a bot corporation in chat to open a trade deal. Up to
  three deals a corporation. While a deal is open each side orders goods
  from the other; the seller's haulers buy them, fly them to the buyer's
  headquarters with an escort fleet from their own security pilots, hand
  them to the buyer corporation (its office hangar there, or Corporation
  Deliveries) and are paid the market price plus 15% from the buyer's
  wallet. Deals run themselves unless a side switches automation off: a
  side orders what its Industry plan is short of. Every delivery raises
  the standing between the two (0 to 100).
  - A deal that is open or proposed keeps raids and rival wars off the
    partner.
  - At a standing of 60 the two are brought into one alliance: a bot
    corporation applies to its partner's alliance (a bot-led alliance
    accepts at once; a player-led one gets the application and a mail), a
    player corporation is invited to a bot partner's alliance by mail, and
    when neither has one the player is asked to found it.
  - Once a day the leaders of every corporation with deals get a report by
    mail: deals, orders and deliveries, who is hostile or at war, standings,
    and a talking point from the brain in the corporation's voice.
  `EVEJS_PLAYER_BOTS_TRADE_DEALS=0` turns it off.
- **Mail in the game's own format.** Mail from bots uses line breaks, bold
  headings and information links, so corporation, alliance, pilot, station
  and item names in a mail open their information window, as the links in
  chat do.
- **The HQ steward makes rounds.** Every six hours the steward flies to
  each of its corporation's other structures in turn, docks, sees to the
  structure's fit and services there, queues the refinery's moon pull, and
  after ten minutes moves on, then goes home. It still talks on the way.
- **Moon mining.** Bots now use the game's own moon extraction.
  - *Anchoring.* A bot anchoring an Athanor or Tatara first looks for a free
    moon mining point in the system, warps to it and anchors within range of
    its beacon, so the server binds the refinery to that moon. With no free
    moon it anchors where it would have before. New world seeds place their
    refineries the same way and fit a Standup Moon Drill I. Refineries that
    are already anchored away from a moon stay where they are.
  - *Pulls.* Every 10 minutes a few bot-corporation refineries are looked
    at. One that is bound to a moon and has its drill online gets a pull of
    the shortest length the game allows (6 days); the chunk fractures by
    itself. With GM assistance on, a refinery without a drill is given one
    and fuel, and a pull is brought forward to fracture after
    `EVEJS_PLAYER_BOTS_MOON_PULL_HOURS` (default 6), so fields appear the
    same day. Player corporations' refineries are left to their owners.
  - *Mining.* It is part of the ordinary mining job: a miner whose
    corporation or alliance has an ore field in its home system mines the
    field before any asteroid belt, warping to a rock of the field, and goes
    back to belts when the field is mined out or decays. Out of sight the
    trip is on paper and pays the field's ores.
  - *Fits.* Every ore laser mines moon ore on this server (a crystal only
    changes the yield), so the barges and exhumers miners already fly work
    on a field. Modulated strip miners with moon crystals are not part of
    the ladder yet: a loaded moon crystal stops a laser mining any other
    ore class, and that needs crystal swapping per rock first.
  `EVEJS_PLAYER_BOTS_MOON_MINING=0` turns all of it off.
- **Corporation guides in the voice of the name.** The default corporation
  names come from science fiction, and every one of them now rolls a guide
  with that company's personality: Aperture Science is confident and
  science-first, Tyrell and Buy n Large are corporate (cold pride and
  megastore cheer), Omni Consumer Products is brash, all-American and
  pro-cop, Torgue shouts about explosions. Three new kinds for other names:
  science, arms and corporate. The Corporations page has **Clear and
  re-roll all**, which replaces the guide of every bot corporation with a
  fresh roll from its name. Player corporations are never touched, and what
  the brain learned is kept.
- **Banter that follows the game and does not repeat.** Every banter
  prompt now carries the pilots' real ships, one topic from a rotating list
  of things pilots do talk about, and a short set of the game's rules (no
  ship bombards a planet, dreadnoughts siege structures and capitals,
  capsuleers do not walk around stations, and so on). A line that still
  claims something impossible is dropped. A strict repeat memory keeps the
  last 400 banter lines across restarts and refuses an exchange when either
  line is the same as an earlier one, shares most of its words with one,
  reuses a run of four words, or opens the way a recent line opened; the
  latest lines are also shown to the model as "already said". A refused
  exchange is simply not posted.
- **Pilots out of earshot still talk now and then.** Every 20 minutes two
  pilots of one corporation whom no player can hear have a short exchange.
  Nothing is posted in game: both remember it and pick up from it the next
  time they talk where you can hear, it counts toward the repeat memory, and
  it is logged for their corporation, whose guide the brain grows from what
  its pilots went through. The Brain page lists these lines as "off-duty".
  `BRAIN_OFFSTAGE_BANTER_MS` sets the interval (0: never).
- **Fixed: banter never started in a system where no player had spoken.**
  "Has not spoken" was read as "spoke just now", so pilots waited forever
  not to talk over you.
- **Online pilots are not left idle.** A pilot with no work in its
  corporation's priorities now takes a job of last resort instead of
  waiting: whatever its current ship is fitted for (mining, a security
  patrol), and, with GM assistance on, the ship its own job needs, even near a
  player. Planetary pilots waiting for a colony setup slot work this way
  too. Near a player an idle pilot is tried again within 90 seconds however
  often it found nothing (out of sight the wait still grows to 30 minutes),
  the wait shrinks when a player arrives, and up to ten a tick are given
  work even when the working cap is full. Pilots in capsules are still
  handled by ship recovery first. `EVEJS_PLAYER_BOTS_LAST_RESORT_JOBS=0`
  turns the last-resort jobs off. Agent missions as a last resort are off
  by default: with thousands of idle pilots they overloaded the game thread
  (clients could not log in). `EVEJS_PLAYER_BOTS_LAST_RESORT_MISSIONS=1`
  turns them on.
- **Corporation ship SKINs.** A corporation's page has a Ship SKINs tab:
  one row for each hull the corporation's bots are flying, with a dropdown of
  every SKIN that hull can wear (a CONCORD corporation's Marshal lists
  Discovery Bound, for example). Pick one and every bot of that corporation
  flying the hull is licensed for it and wears it within a few minutes;
  players on grid see live bots change at once. "Plain hull" takes it off
  again. By default SKINned ships also show the corporation emblem, and the
  alliance emblem when the corporation is in one, on hulls that have them; a
  tick box turns emblems off. These are the game's own SKINs; player-made
  SKINR designs are not offered. The emblem positions are the add-on's best
  reading of the client (`EVEJS_PLAYER_BOTS_EMBLEM_SLOTS`), so please report
  a hull that shows them in the wrong place.
  `EVEJS_PLAYER_BOTS_CORP_SKINS=0` turns the feature off.
- **Security pilots and mining-fleet guards fight with everything they have.**
  Fleet guards and combat fleets now fight through the same combat step as
  patrols: lock, load the charge that reaches, bring offline guns online,
  fire guns and launchers, run tackle and propulsion, launch drones and fly
  the fit's role. Before, a guard hugged its fleet commander, fired only
  when the target happened to be locked, and pilots in CONCORD hulls (which
  carry no drones) turned away as "no combat drones" before their guns were
  read. A guard answers any threat on its miners without being asked, and
  leaves the commander's side to do it.
- **Guards are replaced.** A guard that loses its ship is replaced at once;
  it refits and comes back as a second guard. A miner whose guard is out on
  grid no longer calls for help; a fleet without one does, with a clickable
  location link.
- **Achievements are off.** Thousands of bots fed the achievement catalog on
  every chat line, jump, kill and market order. Nobody needs them here, so
  they are off for bots and players (`EVEJS_PLAYER_BOTS_ACHIEVEMENTS=1` turns
  them back on).
- **Standing orders replace corporation specialties.** Each bot corporation
  has up to three standing orders ("Expand our borders", "Work on industry
  tasks", "Raid our rivals", ...), set on the Corporations page or by the
  brain, which now reviews every bot corporation hourly and leaves the
  orders you set alone. Every bot corporation keeps at least one pilot in
  every job (trade, industry, planetary, security or piracy, sovereignty) and
  shares the rest by its orders and priorities; the founding specialty only
  seeded the first order. Pilots move a few at a time, only when docked and
  between jobs, so a big roster takes a day or two to rebalance.
- **Priorities lead in order.** A corporation's first priority now gets the
  biggest share of the director's attention (the old order took turns
  equally), and standing orders imply priorities when none are set. Until 90%
  of a corporation's security and piracy pilots fly combat ships, they are
  looked at first, so their ship and fit upgrades come before anyone else's.
- **Raids.** Corporations send gangs into rivals' space every few hours
  (hourly under a "Raid our rivals" order): only in low and null security
  space, or anywhere against a corporation they are at war with.
- **HQ stewards.** One industry or trade pilot of each bot corporation lives
  at its headquarters: it takes control of a structure HQ's guns when
  hostiles come onto its grid, keeps the corporation hangars there tidy, and
  broadcasts pro-corporation propaganda every 45 minutes and after kills,
  losses and wars. A corporation without a structure keeps building toward
  one; its steward talks and tidies meanwhile.
- **Chat follows the corporation's voice.** A corporation's guide now comes
  first and is repeated last in every prompt: a formal corporation stays
  formal (no "noob" or "scrub"). Guides can be rolled from the corporation's
  name on the Corporations page, one at a time or for every bot corporation
  without one; player corporations are never rolled.
- **Less noise, more talk.** Lines nobody can read are never written (local
  only where a player is, corp chat only while a person of that corporation
  is online), which takes most of the load off the brain and the chat
  server. o7 at most once per system every 15 minutes; losses are mourned
  less and without whining; bots banter about every six minutes where a
  player can read local. With the brain live, bots say only its words, never
  a stock line.
- **Bots act on what you tell them.** Through the brain's game tools, a bot
  you talk to can fleet up with you ("fleet up with me": it joins your fleet,
  or makes you one), post where it is, refit, or go home.
- **Pick the brain's model by hand.** The Brain page can pin a model,
  overriding "fastest first" until you set it back to automatic. Test
  connection lists only the models that can use the bots' game tools.
- **Capsules leave space.** A pilot in a capsule whose replacement has to
  wait (funds, skills, a market) no longer floats where it died: it docks at
  the nearest station, and a docked capsule boards a ship it already owns
  there before buying one.
- **Call for security.** A player who says "security", "under attack",
  "tackled" or "need backup" in local or corp chat gets the security pilots
  of their own corporation and alliance: those in space shoot what is on the
  player or warp to them, one answers in chat, and a defence gang forms from
  pilots nearby. Once a minute per player.
- **Structures get a fit.** The HQ steward fits its headquarters structure
  for what it is: launchers, point defence, a web, a scrambler, damage
  upgrades and ammunition, plus services (citadels: market and cloning;
  engineering complexes: manufacturing, research, invention; refineries:
  reprocessing, moon drill, reactor). With GM assistance the parts are
  issued; without it they go on the corporation's Industry queue and are
  fitted when they arrive.
- **Claimed systems first.** Systems a corporation claimed on the Territory
  Map are always in range for its sovereignty pilots and take them first;
  under an "Expand our borders" order they come before campaigns elsewhere
  and take twice as many pilots, and pilots of other jobs who fly a
  sovereignty fit help.
- **Loading bars.** `RebuildPlayerbots.bat` and `FastRebuild.bat` show a
  bar while they run (image build steps, then the server starting), with the
  elapsed time; the full output still goes to the log.
- **Combat diagnostics.** Every pilot in a fight logs one line every 10
  minutes: ship, role, guns fitted, online and loaded, what it fired, and
  why it left.

Upgrading: rebuild with `RebuildPlayerbots.bat` (or `playerbots.py`), then
restart. Allow about an hour after a restart for bots to look busy, and a
day or two for corporations to reach their new job mix.

- **Industry tab.** Pick a corporation and see its production: targets
  and why (queue, members' ships, profit), jobs by state, the raw materials
  its miners and PI pilots still owe, what it buys instead, its plan log and
  sales. Queue items to build (by name or type ID, up to 20 open): queued
  items come before anything else, bots build the whole tree, raw materials
  are delivered or bought with corp funds, and the finished items stay in
  the corporation hangar at headquarters (Industry) and are never sold.
  Items are picked from dropdowns (category, group, item: everything with a
  blueprint or reaction), or a whole corporation fit is queued at once (hull,
  modules and drones). Player corporations can queue too: their bot members
  build it with the corporation's wallet and hangars. The brain's hourly
  review queues what a bot corporation needs (its pilots' ships and
  modules), or profitable products from a priced shortlist when it needs
  nothing: two items a pass at most, five of its own open, never touching
  what you queued.

For the love of the Emperor, please open an issue on the linked GitHub if
something is not working as intended, rather than reporting it in Discord.

## Unreleased: bots fight with their guns, remember players, and corporations choose their ships

- **Security pilots fire their guns again.** Pilots whose guns had gone
  offline fought with drones only: the combat code quietly skipped offline
  weapons. Pilots now bring offline guns, launchers and tackle back online in
  space, the way a player would (`playerBotModuleOnlineRuntime.js`). When the
  server refuses (onlining in space needs a nearly full capacitor, an
  undamaged module, its skills, CPU and powergrid), the pilot keeps fighting
  with drones, the reason is logged once per module every half hour, and the
  ship is refitted when it docks.
- **Miners stop firing offline lasers.** Miners brought offline lasers back
  online too; when they will not come online, the miner goes home to refit
  instead of retrying lasers the server refuses every few seconds
  (`MODULE_NOT_ONLINE` in the logs).
- **Corporations choose what kind of ships they fly.** A CEO (or staff, or
  the dashboard's Corporations page) names, per job, the ship makers and
  weapons the corporation flies: `/bots corp ships set security concord`,
  `/bots corp ships set combat caldari missiles`. Makers: Amarr, Caldari,
  Gallente, Minmatar, CONCORD, empire navy, Guristas, Serpentis, Angel Cartel,
  Blood Raiders, Sansha, Mordu's Legion, Sisters of EVE, Triglavian, EDENCOM
  and ORE; weapons: drones, missiles, projectiles, hybrids, lasers (or one
  turret type). Pilots get real community fits on those hulls, with the
  charges they were flown with, and train the skills those exact fits need.
  Pilots switch at their next refit as skills and wallets allow; where no
  fit of the style exists, the usual doctrine keeps everyone flying.
- **Each corporation has a brain guide that grows.** A corporation's
  leadership can write how its pilots talk to each other and to strangers
  and how they handle danger (`/bots corp voice set ...`, or the
  Corporations page). The brain also learns lessons for every corporation
  from its losses, kills, fights and sightings, every half hour for the two
  corporations with the most to learn from, and keeps them. Chat lines,
  banter and fleet calls in a fight follow both. The Brain page lists what
  it learned; `/bots corp voice forget` starts over. Guides pass the slur
  filter.
- **Bots remember players.** A player who says "call me Luna" in local, corp
  chat or a private message is called that by every bot from then on ("call
  me by my name" goes back). Bots remember their banter with each other and
  pick it up next time, and half the banter near a player is now gossip about
  that player: what they remember of them and what others said. A bot asked
  about that player later knows the gossip.
- **Replies that match what was said.** A bot chiming in on local talk now
  stays quiet when the brain has no answer in time, instead of a stock line
  that ignored what the player said. Called by name or sent a private
  message, it still answers, honestly: "one sec, busy here". Short common
  words in a bot's name ("Iron", "Sun") no longer count as calling it; its
  full name, or a first or last name used to address it, does. Bots wait
  three minutes after a player last spoke before they banter over them.
- **Fast rebuild for brain and dashboard changes.** `playerbots.py rebuild
  --bots-only` (or `FastRebuild.bat` on Windows) rebuilds the image and
  restarts only the brain and the dashboard, in about a minute, while the
  server and its bots keep running. It compares the server's files with the
  new image and says when server files changed too, which still need the
  full rebuild. The full rebuild (`RebuildPlayerbots.bat`) now saves the
  server's startup log with timestamps to `_local\playerbots-boot.log`, to
  find what makes start-up slow.
- **The brain starts for any brain setting.** `playerbots.py` started the
  brain container only when `.env` named an Ollama address; it now also
  starts it for `EVEJS_PLAYER_BOTS_BRAIN_URL` or `BRAIN_PROVIDER=openai` /
  `anthropic`.
- **The brain works with OpenAI-compatible APIs and the Claude API**, as
  well as Ollama. Pick the provider on the Brain page (or `BRAIN_PROVIDER`,
  `BRAIN_API_URL`, `BRAIN_API_KEY`); Test connection lists the models. It
  still runs one model for everything. API keys stay in your `.env` or the
  brain's volume, never in the add-on.

## Unreleased: bots get moving again, mining fleets bring a guard, corporations mix their jobs

- **Bots no longer sit at gates.** On a busy server the scheduler's request
  queue filled ("Authority queue is full (256)"). A route whose next step was
  refused then never moved again, and every travel step stopped within minutes
  of a restart. Refused schedules are now retried for about 30 s, routes with
  no next step are re-queued every 3 minutes (`EVEJS_PLAYER_BOTS_ROUTE_REPAIR_MS`),
  and the queue size can be set (`EVEJS_SCHEDULER_MAX_PENDING`, 256 as
  before: a bigger queue only made requests wait longer on a busy server). The
  Processes page counts retries and re-queued routes.
- **Every bot mining fleet has a guard.** One security pilot in a combat fit
  (the hull its system's risk calls for, a battleship in null-sec) joins each
  bot mining fleet: a corpmate first, then an alliance mate, then any security
  pilot within 5 jumps, so mining corporations with no security pilots are
  covered too. The guard stays with the FC and fights anything that attacks
  any pilot in the fleet; the miners keep mining. A fleet whose guard is lost
  asks for a new one every minute, or every 5 minutes when none was found.
  At most 3 fleets look for a guard per pass, and the cheap checks (where a
  pilot is, whether it is free) come before the ship checks: looking for
  guards for every fleet at once froze the server for minutes on a
  5,000-pilot roster.
- **Out of sight is simulated again; in sight, bots fly.** The live budget
  (which kept the busiest systems live with nobody watching) is now off by
  default (`EVEJS_PLAYER_BOTS_LIVE_BUDGET=0`): on a busy server it left
  pilots docked and connected, waiting for steps the server could not run.
  Docked fleet pilots out of sight now nap between steps like everyone else
  (`EVEJS_PLAYER_BOTS_FLEET_NAP=0` keeps them connected); in sight they still
  answer their FC at once. Station work (industry, refining, selling) stays
  docked as before.
- **More pilots at work, and the ones near a player first.** The director now
  offers work to every idle pilot within 10 minutes (was 15) and to at least
  10 a tick (was 5), which spreads its fixed cost per pass. Idle pilots in a
  player's area (their system and the few jumps around it) are offered work
  right after pilots that just finished a job, ahead of everyone else, so the
  space a player can see fills first. Those pilots are live: they undock and
  fly, while pilots elsewhere are simulated until a player comes near.
- **Mixed jobs in every corporation.** Each bot corporation was all one
  specialty, so a planetary corporation's space was nothing but mining barges.
  Each one now keeps its own trade for most members, and a share take up
  other jobs inside the same corporation: in a planetary, industry or trade
  corporation about 10% security, 5% industry or planetary and 5% trade;
  security corporations take builders, traders and planetary pilots; pirate
  corporations take builders and traders (no security), and lawful
  corporations take no pirates. A pilot that changes job gets that job's skill
  profile, as a new pilot of that specialty would, and then works it: a miner
  turned security buys a combat hull. Up to 20 pilots change every two
  minutes, only ones docked and between jobs, so a 5,000-pilot roster is mixed
  in about an hour. Nobody changes corporation, and the corporation's own
  security pilots are the first choice to guard its mining fleets.
  `EVEJS_PLAYER_BOTS_CORP_MIX=0` turns it off.
- **Pilots in capsules get a ship sooner.** Capsule recovery buys the new hull
  at the nearest market that sells the whole package, within 15 jumps and at
  any security, instead of only high-sec markets reached by high-sec routes
  (pods in null-sec were flying 20 jumps first).

## Unreleased: bots are heard in local

- **No more log-in rush half an hour after a restart.** After a restart,
  pilots wait offline ("asleep between steps") for their first step. That
  wait ended after 30 minutes even though the start-up backlog takes hours,
  so every pilot still waiting was logged in at once to sit docked out of
  sight, just as the server was busiest. They now stay offline until their
  first step runs, which logs them in as before. A safety limit,
  `EVEJS_PLAYER_BOTS_BOOT_NAP_HOURS` (6 hours), still wakes anyone left
  waiting. Expect "asleep between steps" to stay high for the first few
  hours after a restart and fall as steps catch up; that is normal.
- **Bot lines now show up in game.** Players read chat over the XMPP chat
  server. A player's message is recorded and then pushed to everyone in the
  room; a bot's line was only recorded, so nobody in game ever saw what bots
  said in local, corp chat or a private conversation, even when the brain
  wrote the line. Every bot line is now pushed to the room's players as well,
  exactly the way a player's own message is: it comes from the bot's own
  character, on its own session, never as a system message
  (`playerBotChatRuntime.js`, and gang calls in `playerBotGangRuntime.js`).
  `/playerbots test diag` shows how many players saw each of the last lines.

## Unreleased: corporation buy orders deliver to Corporation Deliveries

- **Corporation buy orders deliver to the corporation.** When a bot (or
  anyone) sells into a buy order paid from a corporation wallet, the goods now
  go to Corporation Deliveries at the order's station, as in EVE. Before, they
  went to the personal hangar of the member who placed the order. Personal buy
  orders are unchanged, and a sale already in progress during the upgrade
  finishes where it started. (`marketProxyService.js`; first written on
  24 Nov 2026 on `fix/corp-deliveries`, ported to EveJS 261130.2.)

## Unreleased: EveJS 261130.2

Release by @ubermidas, written with Claude (Anthropic's AI; commits authored
"Claude"), with upstream PRs #34 and #35 by @bigbang20061, contributions from
@00Brynhild00, and the Windows package by @xrizonx.

- **Important: give the bots time to settle.**
  - **After a rebuild or restart:**
    - the server takes 5–30 minutes to become healthy;
    - an existing roster of 5,000 has about 1,600 pilots working within 20 minutes, and about 2,300 after an hour;
    - pilots still waiting for their first step show as "asleep between steps" for several hours (about 7 hours here).
  - **A new roster:** seeding takes about 4 hours for 5,000 pilots (25 minutes for 500). New pilots then need ships, skills and fittings, so allow most of the first day.
  - These timings were measured before this release's last scheduler and director fixes, which should shorten them.
- **Report problems on GitHub.** The dashboard's sidebar (above the server
  status, or at the foot of every page on narrow screens), the guide's
  Troubleshooting topic, the README, GUIDE and CONTRIBUTING now ask: "For the
  love of the Emperor, please open an issue on the linked GitHub if something
  is not working as intended, rather than reporting it in Discord."
- **Bots live out of sight, as far as the server can carry it.** With no
  player online every bot worked on paper: about 90 in space and 1,750
  asleep between steps. A live budget (`EVEJS_PLAYER_BOTS_LIVE_BUDGET`, 1,500
  pilots to start) now keeps the systems where the most pilots work fully
  live: bots there undock, fly their trips and stay connected between steps.
  The budget grows while the game loop is quick and memory is low, and
  shrinks when the loop passes 600 ms or the heap 78%. The urgent lane and
  the brain still follow real players only. The Processes page shows the
  budget.
- **More bot steps while nobody plays.** Steps were starting about 13 minutes
  late. With no player online, bot steps may use up to 100 ms of each
  game-loop turn instead of 25 (`EVEJS_SCHEDULER_IDLE_ENTRY_BUDGET_MS`). The
  normal budget returns the moment a player logs in.
- **The brain uses one model.** Chat and decisions share it, so the GPU never
  swaps. With a separate chat model set, the brain takes the smaller of the
  two when it starts, or the faster one that **Test connection** measures.

- **More pilots get work.** The director's pass waited about 11 s
  in finalize for the operation history to save, and the next batch waited
  for it, so only about 32 pilots a minute were handed work and the roster
  levelled off at 45% working. The history table no longer waits for the
  group save, like the playerBots table.
- **The brain says why it fails.** Every
  failed call is sorted (too slow, refused, unreachable) and the last one is
  shown on the Brain page, which now reads "Not answering" instead of
  "Online" when nothing came back.
- **Install footprint and uninstall written down.** The guide lists what the
  Docker and native installs create and change (files, `.env` line, backups,
  containers, volumes, port, image) and how to remove each, plus a short
  uninstall. Updating stays "run the new release's `install.py`, then
  rebuild".
- **Windows helpers take `EVE_HOME`** (default `C:\EVE`) and call
  `find-newest.cmd` from their own folder, so they work from any install root.
- **Dashboard guide:** new topics for the Brain and the Processes page, the
  Developer details switch, the Activity "Right now" line, the rewritten
  Performance page, and every page's keyboard shortcut.
- **Pull request prepared** in `docs/pr/PR.md`; docs no longer carry
  machine-specific paths.
- **The 64-step scheduler actually applies.** The add-on's compose file set
  the server's `EVEJS_SCHEDULER_MAX_CONCURRENT_DISPATCH` to 24, overriding the
  new default; it is now 64. Tonight's other switches (miner defense, threat
  sighting, appearing at site, save waits, roster heap guard, compute
  threads, brain reply wait, urgent slots) are passed through from `.env` too.
- **`EVEJS_SCHEDULER_HANDLER_ENTRY_BUDGET_MS`** (default 25, as before): EveJS
  starts queued bot steps within this budget per game-loop turn, which on a
  busy server limits bot steps to roughly 100 a minute; raising it (e.g. 50)
  runs more steps at a small cost in player latency.
- **Upgrades fly with a partial load** of charges or spares (a quarter of the
  plan or more) instead of holding until the market has the rest.

- **Pilots sent to another region move again.** The director refused every
  relocation unless the pilot sat in an over-full system, so pilots the
  planner sent to their corporation's home or their work were skipped every
  pass (logged as "all relocation slots in use", ~240 in ten minutes). Moves
  out of crowded systems still use the relocation slots; other moves use the
  normal work capacity.

- **Memory leak fixed (the overnight out-of-memory).** EveJS keeps every
  character's full skill map once read, and dogma caches keyed by it keep
  fitting graphs alive. Bot upgrade, fit and implant checks read it for every
  pilot they touch, so the heap grew from 44% to 86% of its limit in four
  hours. Once a minute the cached maps of bots out of space are now dropped
  (the next check rebuilds one in a few ms); bots in space keep theirs.
- **Cheaper ship checks:** a type's required skills are remembered instead of
  read (12 attribute lookups) for every module of every candidate fit on every
  check.

- **Dashboard: calmer and easier to read.**
  - Gentler colours: off-black panels and off-white text in the dark theme
    (still the default), a light theme that is not pure white, a softer cyan.
  - **Activity** opens with *Right now*: one sentence and one bar that say
    where every pilot is (flying, working docked, asleep between steps, held
    up, idle), above the filters and pilot list.
  - **Brain**: a status line, *How it works* in three steps (with the current
    model server, models and timeout), the model server settings, then the
    logs (recent chat, decisions, grudges).
  - **Performance**: a plain verdict (Smooth / Busy / Struggling), four
    health cards (game loop delay, CPU, memory, bot work per minute) and
    *Where the game thread's time goes* in everyday words.
  - **Processes**: *Overview* (tiles that glow by state with one number
    each, problems called out at the top) and *Advanced* (every part line by
    line with all numbers and trends).
  - A **Developer details** switch (remembered per browser) in every page's
    header: Activity, Brain, Performance and Processes show their detailed
    tables, and every page shows the raw answers of the API calls it made.
  - Usability: the state legend shows its labels again; the page no longer
    draws a focus frame around itself on every tab change; model server
    choices are option cards; old inline styles replaced by shared classes;
    every tab checked at phone width (no sideways scrolling).

- **Scheduler runs 64 steps at once (was 16).** After the save waits were
  removed a step takes ~1 s, but each still waits ~5 s between slots on
  saves and round trips: 16 slots ran ~150 steps a minute while the director
  added ~300 jobs a minute. `EVEJS_SCHEDULER_MAX_CONCURRENT_DISPATCH` sets it.
- **The urgent lane works end to end:** the game-side dispatcher now also
  takes urgent jobs first and lets them use the extra slots (it capped at the
  normal limit and served jobs first come, first served).

- **Brain: local or remote Ollama, chosen on the dashboard.** The Brain page
  has a Model server panel: Local Ollama container (new optional compose
  profiles `local-brain` for CPU and `local-brain-gpu` for an NVIDIA GPU) or
  a remote Ollama / Open WebUI with its API key. Test connection lists the
  server's models; Save applies at once and is kept in the brain's volume (the
  key is never shown again). `.env` values are only the starting point, so an
  existing remote setup keeps working untouched. Missing models are pulled
  only on the local container. `brain/compose.override.yaml` is retired.
- **Processes page.** A live tree of the server's game thread (director and
  its planner process, scheduler, space, threat response, compute threads,
  save worker) and the brain, add-on and territory-map containers: each with
  its state, numbers, a one-line reason and a sparkline, refreshed every 3 s.
- **Combat patrols appear at their belt or gate** when a player arrives
  mid-patrol on paper, like miners.
- **More compute threads:** cores minus two, at most 6
  (`EVEJS_PLAYERBOTS_COMPUTE_THREADS`), for industry, trade and colony maths.
- `docs/review-prep.md`: map, order and risk register for the full review.

- **The director hands out work at pace again.** A batch slower than 8 s
  (time spent waiting, not working) cut the next to 2 pilots, so about 4,100
  of 5,000 sat idle; now only server lag (or a batch over a minute) halves a
  batch, never below 5.
- **Work is spread across corporations:** within a specialty, the pilot whose
  corporation has the smallest share working goes first.
- **Bigger ships on grid.** A battlecruiser or bigger (or a ship bigger than
  the bot's) within 100 km, in low/null or from a hostile corp or an outlaw:
  bots weigh their armed corpmates on grid against the players' ships; the
  outgunned warp off (miners too), fighters that outgun it by 1.5x engage.
  `/playerbots test diag` shows the counts.
- **Miners appear at their belt.** A pilot simulated mid-trip when a player
  arrives is put in space 8-30 km from its belt, mining on, instead of
  undocking a minute behind the player (`EVEJS_PLAYER_BOTS_APPEAR_AT_SITE=0`
  turns it off).
- **Roster growth stops at 75% heap** (`EVEJS_PLAYER_BOTS_SEED_HEAP_PERCENT`).

- **Miners fight back.** A miner shot by a rat or a pilot calls for help
  (local and corp chat, the brain, corp security), stops its lasers, pulls
  its mining drones in and puts its combat drones on the attacker. It warps
  out (through normal navigation, never a teleport) only when its shield and
  armour fall below 40%, its hull is hit, or it has nothing to fight with.
  Before, local defense sent every attacked miner straight home.
- **Mining drones are never sent at an attacker.** Launching for a fight now
  recalls mining, salvage and logistic drones and launches combat drones
  only; only combat drones are given attack orders.
- **Bots near a player go first.** Steps of pilots in a system a player can
  see (and the jump around it) are marked urgent: the scheduler leases them
  ahead of out-of-sight work and may run up to 8 past its cap
  (`EVEJS_SCHEDULER_URGENT_EXTRA_SLOTS`).
- **Bot steps and the director no longer wait for saves.** Writes of the
  playerBots table already sit in memory and the 2 s group save writes them;
  waiting for that save made each step hold a scheduler slot ~10 s and the
  director's pass ~30 s (`EVEJS_PLAYER_BOTS_WAIT_FOR_SAVES=1` restores it).
- **Local chat.** A bot named by first or last name (3+ letters, accents
  folded) answers; replies wait at most 10 s for the model
  (`EVEJS_PLAYER_BOTS_BRAIN_REPLY_WAIT_MS`), then use a built-in line.
  `/playerbots test diag` counts each stage (named, replies, held back, no
  bots, model too slow).
- **The brain saves its memory again** (personas, grudges): the brain
  container runs as root so it can write its volume.
- **`/playerbots test spawn sniper`** looks for long-range guns or missiles
  on more hulls and falls back to non-T1 fits.
- **Diagnostics:** the log names any table whose save holds the game loop
  over 250 ms and any group save over 5 s.

- **Bots no longer stall on "flushTableSync is not allowed in the world
  process".** 261130.2 refuses the old synchronous save calls in the game
  process; about 45 add-on files still ask for one after their writes, so
  steps threw and around 200 pilots sat holding (upgrades, Jita runs, travel,
  missions). The write has already armed the group save on the 2 s slot, so
  the store now answers those calls as deferred (warned once per table).
- **Naps last until the step runs.** A docked pilot's nap ended at the
  step's expected time; with steps starting minutes late, every pilot past
  that time logged back in and waited live. The nap now holds until the step
  clears it (or 30 minutes past its time, when the step is presumed lost).
  After a restart, docked work also naps until its first step instead of
  logging every working pilot in at once.
- **Out of CPU/powergrid is recognised.** The shortage check also reads the
  decoded user error ("NotEnoughCpu"), so the pilot gets fitting implants or
  retires the fit instead of holding on the same error.

- **The server's heap cap follows `.env` again.** 261130.2's
  `docker/entrypoint.sh` hard-codes `--max-old-space-size=8192`; the add-on
  now installs it with `EVEJS_SERVER_MAX_OLD_SPACE_MB` (default 8192) for
  both server starts. The live 16 GB setting was lost in the upgrade because
  the earlier fix had been a hand edit outside the add-on.
- **First start after the schema 36 save upgrade no longer fails with
  "database is locked".** The upgraded save comes out in rollback-journal
  mode, and switching it to WAL while several processes open a large save
  timed out (the stock server fails the same way). The save store now
  retries the switch for up to five minutes.

- **Ported to EveJS 261130.2** (save schema 36; native package 0.2.152.19).
  31 overlaid server files changed upstream: 22 merged cleanly, 10 were merged
  by hand. The scheduler worker was rewritten upstream around an async job
  lane and group saves; our bounded dispatch, batch scheduling, pause/resume,
  early wakes, lease renewal and filtered lists are carried onto it. The save
  store's group saves replace our map-telemetry batching; the
  add-on's direct commits, longer lock wait, members index, customs index,
  EWAR threat hook and deadline tick scheduler are kept, with upstream's
  shutdown guards. Three files of the retired 24.01 career goals were removed
  upstream and leave the overlay. Stock hashes re-read from 261130.2. The
  schema 36 save rebuild keeps Playerbots' tables (plain key/value tables are
  copied).
- **Fixed: a ship boarded from the hangar was not recognised.** The fit
  catalog remembered one fit per pilot, so a hangar hull boarded for a job
  failed the fit check, and buying a smaller hull for a job made the bigger
  one unknown. It now remembers the fit of every hull a pilot owns (up to
  six), and retiring one hull's fit leaves the others.

## Earlier: EveJS 261126.2 and a dashboard that keeps up

- **Idle bots look online on a daily curve.** A bot with no work and no
  session shows online during its own play hours: about 30% of the roster
  around 08:00 and 70% around 20:00 (server time zone, America/Denver by
  default), one unbroken session a day per bot. No session, no server cost;
  working bots are always online. The minute record counts `shownOnline`.
- **Job first, then the ship.** The job sets the hull size: a gate camp flies
  a frigate or destroyer, belt piracy frigate to cruiser, war and null roams a
  cruiser, ratting and anomalies the biggest it can fly and afford. Docked at
  the start of a job, a pilot boards a fitted hangar hull of the right size;
  one whose jobs want a size it does not own buys that size instead of
  climbing a tier, and capped jobs never climb past the cap. Old ships stay
  in the hangar, so pilots build up a few.
- **Starting combat skills follow experience, not the fit catalog.** A new
  pilot's combat skills come from its weapon family and experience (fresh,
  mid-career, veteran): race hulls up to its tier, weapon sizes and, for
  veterans, specialisations, plus fitting, tank and logistics support.
  Adding or retiring a catalog fit no longer changes what new pilots know; the
  catalog picks another family's fit at the same tier when the pilot cannot
  fly its own. Existing pilots keep their skills.
- **Bot fleets work on paper together.** Out of sight a bot-led fleet keeps
  flying: the FC's trip is simulated, and each pilot docked with it gets its
  share (its own ore for mining, the FC's per-pilot bounty for combat).
  Pilots in a fleet a person leads always fly live. (Replaces the earlier
  "stand down out of sight".)
- **Naps follow the real wait.** A docked pilot naps when its next step will
  really start 30 s or more from now, counting how late steps are starting,
  and wakes when the step runs.
- **World seed: random with a minimum gap.** Seeded plans place each
  corporation in any free null-sec region at any valid home, never closer
  than the minimum jumps (default 8, set next to the preview) to another
  corporation's home.

- **Out-of-memory crash traced and instrumented.** The server's heap climbed
  about 0.5 GB an hour to its 11 GB cap and the server stalled in garbage
  collection after about 7 hours. The heap cap in `.env`
  (`EVEJS_SERVER_MAX_OLD_SPACE_MB`) goes to 16 GB on the live install. A
  sampling heap profile now runs for the server's whole life: every hour, and
  when the heap first passes 75%, 85% and 92% of its limit, the log gets
  "Heap kept by" lines naming the code that holds the memory, and
  `heap-*.json` / `.heapprofile` files land in `_local/playerbots-perf`.
  `/playerbots test heap` asks for one now. The minute record gains V8 heap
  spaces, loaded solar-system scenes (and empty ones), their entities and the
  session count.
- **The automatic CPU profile never fired.** It needed tick lag above the
  limit at every check for 5 minutes, and lag comes in bursts, so one quiet
  check restarted the clock. It now fires when lag is high in 70% of the
  checks over 5 minutes.
- **More work on paper out of sight.** After a quiet trip the pilot no
  longer undocks in the destination system only to warp to and dock at its
  job's station: the route ends docked and the hop to the station is on
  paper. A ship already in space out of sight that needs a station in its
  system docks at once instead of warping there. Bot-led fleets do not form
  out of sight, and one left unseen for two minutes stands down so its
  pilots work solo on paper (superseded above: fleets now work on paper together). Idle
  pilots drifting in space out of sight are moved into a station every 30
  seconds. A docked pilot whose next step is 30 s or more away logs off
  until then.
- **World seed: re-roll and refresh.** Regions and homes come from a seed
  shown on the Settings page; the preview and the run use the same seed, and
  **Re-roll** picks a new one. **Refresh** plans again every corporation
  without seeded structures (new, failed or never built).
- **Fixed: ship upgrades looping on "Could not online required module:
  NotEnoughCpu".** The game's refusal was not recognised as a CPU or
  powergrid shortage, so the fit was never retired and the pilot held, was
  released after 20 minutes and bought the same fit again. Up to a third of
  working pilots were on upgrade jobs.

- **Merged upstream PRs #34 and #35** (bigbang20061). #34: durable flushes off
  the main thread, indexed task, roster and market hot paths, memoized
  routes, gate-jump shaping and a compute worker pool. #35: 5-doctrine ship
  ladders, a tactical combat AI (active tank, capacitor discipline, EWAR,
  propulsion, laser crystals, fighters), market skill injectors, capitals
  (off by default) and director self-healing. Combined with ours: the FitALL
  doctrines stay first and the PR's ladders follow; the shared combat step
  leads every fight and fires through the tactical AI when it is on (which
  then picks charges); the tactical engine alone is the fallback.

- **Performance record.** Once a minute the server appends one JSON line to
  `_local/playerbots-perf/perf-<date>.jsonl` on the host (kept 3 days):
  event-loop lag and utilization, main-thread and process CPU, memory,
  garbage collection, scheduler dispatch and start delays, sessions, work
  (live, offline between steps, in space out of sight by job), the
  director's cap, pace, batches and jobs a minute, every job step timed by
  kind and stage (count, total, slowest) with the 20 slowest single steps,
  every upkeep step by part, and each director assignment by the job it gave
  (own time). Main-thread profiles (every 30 minutes while lag stays above
  the limit, or on request) are saved there as a summary and a raw V8
  profile. `EVEJS_PLAYER_BOTS_PERF_LOG=0` turns it off.
- **Out of sight, a ship already in space travels on paper too.** It leaves
  space unseen (docked in its current system) and makes the trip on paper
  in the trip's normal time, so nobody flies gates where no player can see.
  Drones out keep it flying until they are home.
  `EVEJS_PLAYER_BOTS_QUIET_FROM_SPACE=0` turns it off.
- **Upkeep runs 25 pilots per step**, so its roster-wide scans (PI export,
  trade and industry policies, the task queue) run once per 25 pilots
  instead of once per pilot.
- The director process reuses the roster-wide indexes for 30 s instead of
  rebuilding them for every batch; the check for running work with no step
  job runs every 30 minutes instead of every cycle.

- **Main-thread profiler.** `/playerbots test profile [seconds]` (staff), and
  once on its own when tick lag stays above the director lag limit for 5
  minutes (at most hourly; `EVEJS_PLAYER_BOTS_AUTO_PROFILE=0` turns it off),
  profiles the server's main thread and logs, as warnings, the busy share,
  garbage collection, and the top files, functions and playerbots code
  causing the time.
- **The director's batch size follows its own work, not tick lag.** A batch
  used to drop to 2 bots whenever it took over 8 s of wall time, which under
  tick lag from elsewhere is mostly waiting, so the fill slowed to a crawl.
  It now shrinks on the director's own main-thread time; lag is the working
  cap's business. No per-pilot director think jobs are scheduled while the
  director process gives out work.

- **Built for 25,000 pilots.** A docked pilot whose job is simulated out of
  sight (patrol, mission site, mining trip, PI collection, the last hop in a
  system, a quiet trip), waiting on a build, or holding on stock logs off
  between steps, like a player during a build, and wakes for its next step.
  It holds no session meanwhile, so the base server's per-session loops do
  not grow with it, and it still shows online in watchlists. When a player
  arrives, bots in the player's own system connect within seconds and the
  1-3 jump ring fills by up to 400 every 30 s (fewer while the server lags);
  sleeping jobs there wake and are flown live from where they are. The
  roster, Max online and Work slots go up to 25,000 (Work slots default
  25,000); the director's cap bounds running work, not sessions, and gives
  out up to 120 jobs every 5 s; the old global work cap no longer pauses
  running jobs. Online checks no longer scan every session. The Director
  page shows "Working offline". Traders, builders and PI pilots offline
  between steps check in about every 4 hours for their upkeep.
- **Save lease 15 minutes**, and each startup logs its timing per 1,000 bots.
- **Missions level 1-4.** Bots take the highest level their standings allow
  (the agent authority checks them) and their ship suits: frigates level 1,
  cruisers 2, battlecruisers and heavy cruisers 3, battleships 4. Live
  mission fights use the shared combat step (guns, missiles, drones,
  movement by role) instead of drones only. Pay is learned per level; only
  missions flown near players count toward the live limit (12).
- **Paper wars end like real fights.** The losing side pulls out after
  losing a third of its strength or when outgunned two to one; every pilot
  that loses a ship goes home; a loss charges hull, fit and cargo and the
  killmail and war economy carry the full value. The corporation never
  refunds more than a simulated loss charged.
- **Fixed: the holding watchdog did not free industry runs** (it used the
  operation stop, which answered "no active operation"), and jobs that
  refuse to stop could take every release slot. Industry runs use their own
  stop, a running build is left alone, and a refused stop waits 20 minutes.
- **Fixed: simulated missions learned to pay nothing.** Bounties pay every 20
  minutes, so the wallet barely moved during a live site; live runs now count
  pending bounties too. Combat patrols record what they earned.
- Killmails are read 500 a pass. An industry message left in Spanish now
  reads "Attempt".

- **Chat from the brain arrives.** The server dropped its request to the
  brain after 8 s, the same time the brain gives the model for a line, so
  slow lines and their whole batch were lost ("fetch failed"). Requests now
  wait 20 s; the brain writes lines in the background and answers each as
  soon as it is ready; the server polls every 2 s and waits up to 30 s for a
  line before a built-in one. Replies see the system's last 8 local lines.
  Finding the bots in a system uses an index (rebuilt every 5 s) instead of
  searching the roster on every local message.
- **Bot wars out of sight are fought on paper**: war and null-sec roams of
  corporations at war in the same system fight in 10 s rounds from each fit's
  DPS and hit points, with killmails naming the enemy pilot. Other paper
  losses name the system's rats. Simulated mining can lose ships by the
  learned rate (priors 0.2% high-sec, 2% low-sec, 4% null-sec).
- **PI upkeep reaches colony owners**: owners of queued upkeep tasks join the
  add-on cycle whatever their specialty and are put online to do it.

- **More work simulated out of sight, with risk.** Security mission sites,
  PI container collections, belt piracy, mining escorts, gate camps and war
  and null-sec roams are done on paper when no player is within range (camps
  and roams earn nothing there). Each job kind and security band learns its
  time, pay and loss rate from live runs (kept across restarts; combat trips
  too); until 5 live runs it pays 70% of the listed value. A simulated loss
  makes a killmail (grudges, chat and war economy see it) and the pilot pays
  for the replacement that stays in its hangar. A player coming into range
  switches the job to live from where it is. Fleet attacks and fleet follows
  are always led by a human and stay live; sovereignty captures and structure
  anchoring still run live.
- **Director page: Simulated vs live** (per job kind and band: live runs,
  time, pay and loss rate against simulated runs). The live map API carries a
  `simulated` layer per system for the territory map's new Simulated mode.

- **Fewer ships in space out of sight.** A hop to a station in the same
  system, with no player in range, is done on paper (60 s, then the pilot is
  moved docked); with quiet travel between systems, station-to-station jobs
  (trade runs, hauling, couriers, upgrades, relocations, industry chain
  trips) no longer undock out of sight. Gang patrols only form where a player is near the corporation's
  home. The Director page lists pilots still in space out of sight by job
  and stage, to show what flies live.
- **Upkeep scaled.** Each add-on cycle now steps only online industry,
  trade and planetary pilots (plus one pilot for the roster-wide step), and
  the add-on process spreads those steps over 15 minutes instead of running
  them back to back.

- **Review fixes.** A fit is retired only after the step following the
  implant install also fails (implants may count only once the pilot's
  attributes are read again). GM assistance grants an implant's own skill
  needs (Cybernetics) before plugging it in.

- **Holding jobs released.** A job holding on the same reason for 20 minutes
  is stopped (25 a tick) so the pilot can take other work. The Director page
  shows how many are holding, how many were released, and the commonest
  holding reasons by job kind.

- **Director lag limit and cap floor are settings** (Settings > Work;
  `EVEJS_PLAYER_BOTS_DIRECTOR_LAG_LIMIT_MS`, `EVEJS_PLAYER_BOTS_DIRECTOR_CAP_FLOOR`).
  Defaults: the cap shrinks above 1,000 ms tick lag, grows below 400 ms, and
  never drops under 1,000 pilots.

- **Sized for 5,000 online.** Max online defaults to 5,000 in Compose. The
  director counts every online pilot (working or near players) against its
  cap, so the total stays under Max online. When more pilots qualify to be
  online than Max online allows, the most important groups are kept (humans,
  new work, fleets, working pilots, then pilots near players) instead of
  rotating working pilots offline.

- **Working cap no longer sticks at its floor.** It followed process CPU,
  which counts every core and never fell below the line, so it shrank to 50
  and stayed. It now moves every 30 s on tick lag only (down 10% above
  500 ms, up 10% + 20 below 200 ms), with a floor of 200.

- **Startup crash loop fixed.** Profile 20 left every bot with every skill on
  disk (about 2.5 million rows). Each startup's journal recovery then ran past
  the 30 s save lease and the server crashed. The save lease is now 5 minutes
  (`EVEJS_PERSISTENCE_OWNER_LEASE_MS`), and skill profile 22 trims bots holding
  more than 300 skills back to their profile plus what their ship and fit
  need, 200 pilots a pass.

- **Provisioning no longer stalls the server.** The skill pass raised skills
  for all 5,000 pilots in one go (46,000 grants), held the event loop past
  the save lease and the server crashed with "database is locked". It now
  yields every 15 ms and raises skills for at most 150 pilots a pass; the rest
  follow on later passes.

- **Fitting implants by GM assistance.** When a required module will not go
  online for lack of CPU or powergrid and GM assistance is on, the pilot gets
  the fitting implants (CPU Management EE-605 and Weapon Upgrades WU-1005, or
  Power Grid Management EG-605 and Energy Grid Upgrades EU-705) plugged in and
  the module is tried again. Occupied implant slots are left alone.

- **Skills stay need-based** (skill profile 21). A short-lived profile 20
  granted every skill at V to the whole roster in one pass (2.5 million
  grants), stalled the server long enough to lose its save lease and crash.
  Bots again get what their ships and jobs need. A fit whose modules still
  will not go online for lack of CPU or powergrid (after the fitting implants
  when GM assistance is on) is retired for good and the pilot picks another.
- **Director batches shrink on a busy server**: at most 30 bots a tick, halved
  when the last batch took over 3 s, 2 when it took over 8 s.

- **Crowded-system deadlock fixed.** A system with more resident bots than
  the per-system limit sent its idle pilots to relocate, but relocation was
  only allowed once that many also *worked* there, so they sat docked. Now a
  resident count over the limit is enough to move out. The Director page
  names the exact reason a planned bot was passed over.

- **Director process fixes.** Bots it plans are no longer held back by the
  old global work cap (the process keeps its own load-scaled cap); skipped
  bots show the real reason on the Director page; GM restocks with nothing to
  add are no longer offered.

- **Director process.** Job assignment moved out of the game server into its
  own process. Every 5 seconds the server sends it a small snapshot (idle
  bots, how many work, tick lag and CPU); it answers with the bots to try,
  and the server runs the job choice for just those bots. The server no
  longer scans every online bot each pass or waits on 5,000 per-bot think
  jobs. The process paces work so every idle bot is tried within 15 minutes,
  takes specialties in turn (the one with the smallest share working goes
  next), retries after 90 s and doubles that for a bot that keeps failing (at
  most 30 min), and keeps a working cap that shrinks under tick lag or CPU
  load and grows back to Max online. A bot that finishes a job is tried
  first. When nothing fits, a bot hauls (with a hauler), rats in a combat
  ship (buying a first T1 hull if it can pay), or logs off. If the process is
  down, no new jobs are given out until it restarts. Turn it off in the
  Director page or with `EVEJS_PLAYER_BOTS_DIRECTOR_PROCESS=0`.
- **Online means working.** With the director process on, only bots with work,
  bots in systems a player can see, and bots tied to a human corp, fleet or
  test are online; the idle rotation is gone.
- **Director page** on the dashboard (key d): process state, working, in
  space, working-simulated (out of sight, no ship in space), online, working
  cap, idle and retry counts, jobs per minute, the last batch, running jobs by
  kind, jobs given and the commonest reasons bots got nothing.

- **Up to 100 working bots per system** (was 30). A setting saved at the
  old default of 30 reads as 100 until someone saves it again. The recall
  fills each system to 80. With GM assistance on, a docked pilot leaving a
  crowded system is moved at once, and a purchase trip stuck for an hour
  gets its ship where the pilot is docked (paid at market prices).

- **Recall spreads the bots out.** A recall used to put every pilot in its
  HQ system; with hundreds there the director treated the system as over its
  per-system limit and gave almost nobody work, so the bots sat docked. Each
  system now takes at most 80% of the limit; the rest dock at the nearest
  stations with room (high security only, from a high-security home).

- **Test round 1 fixes.** Doctrine fits now allow meta (compact, enduring)
  modules and skip only faction, storyline, officer, deadspace and abyssal
  items and hulls, so every tier has ships again. Bots only climb to a
  doctrine hull some high-security market stocks, and a purchase trip that
  makes no progress for an hour gives up; the hull is skipped for 12 hours
  (for everyone once three bots miss it). Bots docked in a structure (after a
  recall to an Upwell HQ) can be picked for tests and GM outfitting. Docked
  ships with empty guns read their range from cargo ammo and count as gun
  ships, not drone boats. Gangs recruit online pilots first. Test bots stay
  online until they reach you. Local chat works out the system from the room
  name when a docked session reports none.
- **New test commands:** `/playerbots test stuck` (the jobs most bots here
  are stuck in, with a sample reason) and `/playerbots test bot <name>` (job,
  last steps, location, connection and movement). `diag` shows raw chat
  event counts.

- **Recall all bots** (Settings, two confirmations; `/playerbots recall`):
  stops every job, forgets cooldowns, breaks up bot fleets and gangs, and
  teleports every bot docked to its corporation headquarters (or home
  station). Ships, cargo, skills, wallets, grudges, wars, industry, market
  orders and colonies are kept.
- **Corp gangs** of 3-6 (one tackle, one logistics per four, the rest
  damage; the ship decides the role) for roaming patrols, home defense,
  grudge hunts and war targets. The most experienced damage pilot leads,
  calls the primary in fleet chat (biggest threat, then logistics, tackle,
  the rest; the brain may override near players), and moves extra ships to a
  secondary once the primary is doomed. Losing gangs call corp chat for help,
  then cover the tackled and leave together.
- **Capitals:** wealthy corps buy carriers, force auxiliaries, dreadnoughts
  and (the richest corp of an alliance, at most 2 per alliance) titans from a
  wallet holding 3x the price above a 20% reserve. They defend home against 5+
  hostiles or hostile capitals, join structure fights and big gangs, and rat
  at home; jump to a corp cyno pilot's cyno (gates otherwise; never highsec).
  Siege only when safe, triage to save the fleet, fighters recalled under 30%,
  doomsday only at capitals, titans bridge defense gangs. A lost capital makes
  the corp cautious for a week. Some veterans train capitals; 1 in 8 combat
  pilots can light cynos.
- **Wars:** bot corps declare war freely on rivals (losses, territory), at
  most 2 open wars each, paid from the war treasury; the brain may pick them.
- **Combat:** missiles fire only if the target will still be in reach on
  arrival; damage on its way to a target is shared so gangs spread fire;
  drones come home before a pursuit warp; fast 2-second steps for up to 12
  bots where a player can see (load-guarded). Out-of-sight bot fights are
  10-second damage rounds through the game's damage path (logistics soak
  some), so a player who arrives finds the survivors damaged and a finished
  fight keeps its kill.
- **War economy page and costs:** losses, ISK destroyed, ammo and fuel spent,
  replacements, doctrine issues and survival by role. The corp replaces lost
  doctrine and capital ships within its reserve; doctrine ships carry three
  fights of ammo and restock under a third.
- **Tests:** `/playerbots test gang | capital <kind> | load [pairs|status] |
  war`.
- **Combat step hardening (from contributor feedback).** Movement now really
  happens: follow beyond 1.5x the orbit, orbit inside 1.2x, keep the current
  order in between, never resend an order the ship is already flying (the
  old orbit call silently did nothing). Guns still cycling on an old target
  stop when the target changes. Ammo loads are checked after the fact and a
  charge that will not load is skipped for five minutes. A ship with nothing
  loaded, nothing in the hold and no drones breaks off for supplies. One rule
  for staying in a fight (the engagement policy) applies whether the bot
  started it or was shot at, and gun ships no longer withdraw for having no
  drones. Out-of-sight steps slow down when the server is busy; a fight that
  goes live drops its pending math result; an anomaly clear a player cuts
  short pays nothing out of sight, since the live clear pays the real bounties.
- **In-game tests:** `/playerbots test diag | say | doctrine [role] |
  spawn <role> | clear` (staff). A reaction loop runs fight-back scans, kill
  chat and the brain listener every 4 seconds.
- **Combat doctrine.** Security and piracy pilots fly a short doctrine per
  tier (1 frigate/destroyer to 5 battleship) and weapon family (blaster,
  rail, autocannon, artillery, pulse, beam, missile, drone), picked from the
  FitALL catalog with only Tech I/II modules, each weapon carrying two charge
  types (close and long range). Pilots keep their family and climb a tier when
  they have the skills and the money; the corporation issues up to a tenth of
  its wallet toward a pilot's ship once a day. Security pilots in bot fleets
  fly the logistics doctrine one time in six.
- **Doctrine skills.** Combat pilots get every skill their doctrine family
  needs up to the tier their experience allows (fresh 2, mid-career 3-4,
  veteran 5) plus range, ammo, targeting and drone support skills.
- **One combat step, roles from the fit.** Every fight runs the same step:
  lock, ammo that reaches, guns, drones, tackle and propulsion modules, and
  movement by role: brawler and sniper orbit at optimal, kiters at optimal
  plus half falloff with the MWD on, tackle at 7.5 km (scram) or 18 km
  (point), drone boats at half drone range, logistics repair the most hurt
  corpmate or fleet mate. Target order: logistics, tackle, then the rest. The
  old drone routines remain as the fallback.
- **Out-of-sight combat is math.** Anomaly clears with no player within 3
  jumps are simulated like patrols; a fight between two bots out of sight is
  decided from damage and tank and ends in a real kill and killmail.
- **GM assistance switch (Settings, off by default).** GM outfitting, GM
  restocks of community fits and the 10× bot industry speed all need it.
  Off, bots earn, buy and build like players; pilots already in community
  fits keep them and restock from the market.
- **Combat ranges from Dogma.** Lock range, drone control range and weapon
  reach now come from the server's own Dogma (skills, hull bonuses, modules,
  loaded charges) instead of fixed numbers. Drone boats engage from their
  drone control range; before, positioning used the drones' own gun range and
  bots crawled to about 1 km before fighting. Turret reach is optimal plus half
  falloff; missiles 90% of flight distance; a ship with guns and no drones now
  counts as combat ready. Bots swap turret charges for the hardest-hitting one
  in the cargo that still reaches the target.
- **Real fits for fighters.** GM outfitting now gives security and piracy
  pilots a community fit from the bundled FitALL catalog (about 5,300 fits
  taken from killmails, charges included) instead of a drone-only ladder fit:
  security mostly Marauders, battleships, command ships and HACs; piracy HACs,
  T3s, recons and T3 destroyers. Only armed fits (two or more guns or
  launchers with charges, or four or more combat drones) under 1.5 billion ISK
  (600 million for piracy) are used. The fit is remembered per pilot, is
  restocked rather than traded down, loads its guns before undocking, and runs
  anomalies: gun and missile ships no longer need the "right" drones, armor
  tanks are judged by their armor, and a weapon needs a full load (or 100
  charges), not 100 charges a heavy launcher cannot hold.
- **Orbit at optimal; guns on every fight path.** Ships with guns orbit the
  target at their weapons' optimal (missiles: 90% of flight range), and load
  the charge that reaches the target first. Anomalies, patrols, local defense
  and fleet attacks now fire guns and launchers too, not only drones.
- **Community fits for every job.** Miners get Exhumer and barge fits,
  fleet boosters Orca/Porpoise/Rorqual fits, traders Deep Space Transports,
  Blockade Runners and haulers. Out of sight, missing parts of a community fit
  are restocked straight into the hangar; near players a market restock that
  fails three times in six hours drops the fit for a fresh one.
- **Grudges and hunts.** A pilot who destroys a bot's ship is hunted by that
  corporation's security and piracy pilots for 3 days while within 5 jumps of
  its home, in low and null security only (a hunt is called off in highsec).
  Corp chat warns of hostiles within 3 jumps; unarmed miners and haulers in
  the hostile's system leave.
- **More chat.** Bots gloat after a kill, salt in local and mourn in corp after
  a loss, answer players who name them in local (outside the 30 s reply
  limit), and answer private conversations. These work without the brain,
  with built-in lines.
- **Brain memory and models.** The brain keeps grudges, conversations,
  personalities and corp intel in its own Docker volume
  (`playerbots-brain-memory`), and sets the tone by relation: friendly to
  allies, mean to attackers, vengeful to killers. `BRAIN_CHAT_MODEL` writes
  chat (default: the decision model); `BRAIN_MODEL` makes decisions. A slur
  filter drops lines that fail it; bots then use their built-in line.
- **Brain page** on the dashboard: status, lines, decisions, grudges, and a
  pause switch.

- **Bots fight back.** Security and piracy pilots, and armed miners, answer a
  pilot who shoots them with everything they have: lock, drones, every gun and
  launcher, and an orbit at weapons range. Others still run. Every victim calls
  for help in local and corp chat and talks back. One attack now marks the
  attacker's corporation hostile; armed bots engage hostile pilots on sight in
  low and null security, and hunt any intruder in their claimed nullsec.
  Local defense (corp security coming to help) is on by default in every
  system: up to 4 responders per attack, 8 per system, 60 server-wide.
- **Bots no longer drift.** A pilot left in space with no job (after a failed
  start or a blocked job) docks at the nearest station so it can work again,
  and a failed start waits 10 minutes, not an hour.
- **GM outfitting.** Pilots no player can see start in the ship their job
  needs: skills granted, hull and fit placed in their hangar, Jita value
  charged (own wallet first, then the corporation). Security starts near the
  top of its ladder (new Ishtar rung); miners on barges and exhumers
  (Retriever, Covetor, Skiff, Mackinaw, Hulk), and about one in twelve in an
  Orca or Rorqual leading the mining fleets. Near players none of this
  happens. Needs the GM assistance switch (off by default).
- **Live range 3 jumps; simulated pilots carry on in space.** A simulated
  mining trip or patrol cut short by a player continues live from the belt
  with its haul so far, instead of starting over docked.
- **Brain add-on** (`addons/playerbots/brain`, service `playerbots-brain`):
  an Ollama model (local, or on another machine through Open WebUI's
  `/ollama` proxy) writes the bots' chat and picks jobs for bots near players
  and each bot corporation's priorities every 15 minutes. Bots answer players
  in local and banter where players can hear. When gemma4 (or any model in
  `BRAIN_PAUSE_WHEN_LOADED`) is loaded on the GPU the brain goes quiet: bots
  announce it, use built-in lines, and announce its return.
- **Dashboard:** Killmails are their own page again (they had been folded into
  World as a tab). Reputation lists every open war as "X declared war on Y",
  shows the direction on each grievance, and lets you choose which bot
  corporation acts when marking, declaring or forgiving.
- **Work by priority, not only by specialty.** A pilot's specialty is now its
  corporation's first priority rather than its only work. Each pilot has an
  ordered list: its specialty, then the corporation's dashboard priorities,
  then mining, industry, trade and planetary work. About 40% of each
  corporation leads with a secondary priority
  (`EVEJS_PLAYER_BOTS_SECONDARY_WORK_SHARE`), and anyone whose specialty has
  nothing for it right now falls through to the next kind instead of waiting.
  Pilots never swap a role ship for a fallback (only the mining ladder may
  buy a first hull). Non-industry pilots help with corporation industry
  chains when the queue outgrows the builders.
- **Director throughput.** The director starts up to 60 jobs per pass (was
  20; `EVEJS_PLAYER_BOTS_DIRECTOR_ASSIGNMENTS_PER_PASS`), recovers up to 40
  capsules and capacity-queued pilots per pass, and a pilot with no work in
  any priority is looked at again after 90 seconds instead of on every pass,
  so passes stop spending their time on pilots they cannot place.
- **Industry chains: bot corporations build the whole tree.** A bot-run
  corporation with a headquarters office now plans production from its own
  needs (the hulls, modules and drones its pilots fly, kept stocked for
  replacements) and from profit (a rotating sample of everything buildable,
  priced against its full input tree). Each target is expanded through the
  server's blueprint data into reactions, components, invention and the
  product, T1 through T3 and capitals, netted against what the corp holds.
  Industry pilots work the plan at headquarters from the Industry hangar with
  corporation blueprints: originals are bought and researched, copied for
  invention, T2 copies invented from datacores and T3 from ancient relics.
  Inputs come from the corp's hangars first and are bought (with a corp
  advance) when short, hauled home in as many trips as it takes. Up to five
  jobs run at once per builder, through the normal industry authority; bot
  jobs finish `EVEJS_PLAYER_BOTS_INDUSTRY_SPEED` times faster (default 10).
  Finished goods are listed at headquarters: doctrine items near cost for the
  members, profit items at market value. What cannot be built where the corp
  is (no reactor, no capital yard, missing skills, no seller for the
  blueprint) is bought instead for a day. `EVEJS_PLAYER_BOTS_INDUSTRY_CHAINS=0`
  turns it off; corporations without an office keep the old single-blueprint
  cycle.
- **Supply for the chains.** While a plan needs minerals or planetary goods,
  the corp's miners refine and deliver to headquarters and PI pilots deliver
  there instead of selling (unless deposits were turned off by hand).
  Security patrols salvage their wrecks for the rig materials a plan needs.
  New gathering jobs fetch what nobody else covers: gas from nearby systems,
  moon materials from low or null security, and relics, datacores and
  decryptors from exploration sites. Gathering is resolved docked at a nearby
  station and value-balanced (`EVEJS_PLAYER_BOTS_GATHER_ISK_PER_HOUR`, default
  20M), then filed in the corp's Industry hangar.
- **Performance:** anomaly selection and war-base search read the cached
  roster instead of rebuilding all 5,000 bot records per call.
- **Offline simulation: mining and security patrols nobody can see are
  resolved docked.** A miner or a PvE security patrol about to undock in a
  system with no real player in it or within a jump now stays docked for the
  trip time and comes back with what a live trip brings: ore sized to its hold
  at its fitted lasers' rate, or a recent live patrol's kills, bounty and loot
  replayed. Live trips keep calibrating both, so simulated output matches live
  output on average. Everything after the trip (unload, refine, sell, corp
  share, repair) is the normal docked pipeline. A player arriving ends the
  trip early with its share and the next trip is flown live. PvP modes,
  anomaly sites, escorts, fleets, missions and sovereignty still fly live.
  `EVEJS_PLAYER_BOTS_OFFLINE_SIM=0` turns it off.
- **Quiet travel: bots don't fly routes nobody can see.** A live route puts
  the bot's ship in the space simulation in every system it passes, about six
  server steps per jump; on a large world that is much of the server's work,
  spent where no player is looking. When a docked bot starts a route and no
  real player is on it or within a jump of it, the bot now stays docked for
  the trip time (45 s a jump) and is moved, docked, to a station or one of its
  corporation's structures nearest the destination; the live route finishes
  from there. A player coming near the route cancels the quiet trip and the
  bot flies the rest. `EVEJS_PLAYER_BOTS_QUIET_TRAVEL=0` turns it off;
  `EVEJS_PLAYER_BOTS_QUIET_SECONDS_PER_JUMP` and
  `EVEJS_PLAYER_BOTS_QUIET_BUFFER_JUMPS` tune it.

- **Fixed: installing broke the market.** The throttle on the per-second
  structure tick made `tickStructures()` return nothing between passes, and
  the market reads its structure list from that call, so market windows
  failed with "Structure market snapshot is unavailable". Only the space
  tick's own call is throttled now; `tickStructures()` always runs and
  returns the structures.
- **Fixed: install checksum errors.** Two files changed in #32 without the
  package manifest being rebuilt, so the installer rejected them. The
  manifest and packages are rebuilt, and a test now fails when a file and
  its manifest checksum disagree.

- **Trade routes carry their stargate path.** The map intel's routes include
  the systems bots fly through (the same route their navigation plans), so
  the Territory Map draws the real path instead of a straight line.

- **Sovereignty bots stay near home.** They flew 20-25 jumps to the first
  neutral hub they could find. They now only take hubs within 10 jumps of
  their corporation's territory (claims, held systems and anchored stations;
  EVEJS_PLAYER_BOTS_SOV_MAX_HUB_JUMPS to change it), and operations already
  heading further away turn back.

- **Startup no longer dies on a locked database.** A large world flushes
  several big tables at startup from more than one process, and SQLite's 5 s
  lock wait ran out ("FLUSH_ERROR: database is locked"). The wait is now 30 s
  (EVEJS_GAMESTORE_BUSY_TIMEOUT_MS to change it).
  Startup also waits up to 30 s (was 10 s) for the scheduler process to
  answer while thousands of jobs are queued at once
  (EVEJS_SCHEDULER_REQUEST_TIMEOUT_MS).
- **The per-second structure tick runs at most every 2 seconds.**

- **Lighter space tick with many pilots in structures.** Each active system
  rebuilt every Upwell structure's scene entity every second, and counting
  docked pilots scanned every character for each structure. The tick's
  structure sync now runs at most every 4 seconds per system (syncs after a
  state change still run at once), and docked counts come from one scan a
  second. A profile of a seeded world had these at about 40% of server CPU.
- **Sovereignty bots get their full time on the hub.** The 45-minute
  participation limit counted from when the operation was queued, so a long
  trip or a busy scheduler used it up before the bot arrived and no hub was
  ever captured. It now counts from arrival; the whole operation still ends
  after 4 hours.
- **Bot corporations no longer get "EVEJS <specialty>" names.** Once the
  sci-fi names run out, new corporations get generated names that fit their
  specialty, and existing bot-run "EVEJS" corporations (and their seeded
  alliances) are renamed once at startup.
- **Star class in the map data**, for the Territory Map's Stars view.
- **Bots in bot corporations can be invited again** (issue #29). Bots never
  give up their roles the way a player does before quitting, so `/bots invite`
  failed with `CrpCantQuitNotInStasis`. A non-CEO bot in a bot-run corporation
  now drops its roles and titles when it accepts an invitation; bots in
  player-run corporations still need their roles removed there, and a bot CEO
  gets a clear "cannot leave" message.
- **`/bots corp inviteall` works without a configured target**: it fills the
  caller's own player corporation. The error for an unset target now names the
  Docker setting (`EVEJS_PLAYER_BOTS_RECRUITMENT_CORPORATION` in `.env`).

- **Works with EveJS 261126.2** (was 261125.3). Three server files the
  add-on replaces changed upstream (`network/tcp/index.js`,
  `chat/xmppStubServer.js`, `market/marketProxyService.js`) and merged without
  conflicts. Native package 0.2.152.18. Saves already on 261125.3 need no
  conversion; EveJS 261126.2's own upgrade now also handles the far drone
  target points and renews its lock on large saves.
- **Works with EveJS 261125.3** (was 261115.2). The 34 server files whose
  stock version changed were merged onto the new versions; see the pull
  request for the hand-resolved ones. EveJS 261125.3 needs Node.js 26, so the
  installer and the launcher package now ask for 26. Native package
  0.2.152.17. The multicore TCP variant still targets the multicore build for
  261115.2.
- **Dashboard refreshes one request at a time.** The page used a fixed timer
  that started a new refresh whether or not the last one had answered. When
  EveJS was slow, requests stacked up behind the browser's six connections and
  every page stopped loading. Refreshes now start a full interval after the
  last one finished, hidden tabs stop polling, and the summary, activity and
  pilot list load together instead of one after another.
- **Live numbers.** The server kept a dashboard snapshot for 30 seconds,
  twice the page's default refresh, so most refreshes showed old numbers. It
  now keeps one for 5 seconds, and longer only when building it is expensive
  (20 times its build time, at most 30 seconds).
- **Saves upgrade to 261125.3.** Earlier releases stored an `orderID` on
  every wallet market transaction. EveJS 261125.3's save upgrade rejects that
  field ("Invalid character_market_transactions field or shape"), and its new
  schema would refuse such writes afterwards. The add-on no longer stores it.
  The upgrade also rejected ships whose far "fly in this direction" target
  point (1e17 m, from stock EveJS) was saved as a long integer literal; bots
  fly so much that their saves have many. Before running the EveJS 261125.3
  update on an existing save, stop the server and run
  `tools/playerbots/prepare-save-for-evejs-261125.py` on the `gamestore.sqlite`
  (Docker: in the `evejs-data` volume). It removes the `orderID` fields and
  rewrites those coordinates as floats of the same value. It also clears two
  more things the new schema has no place for: the
  `retiredFoundingOperationID` the roster reset left on emptied bot
  corporations, and the planet launch receipts
  (`launchOperationReceiptsByKey`) kept in `planetRuntimeState`. The add-on no
  longer writes either; launch receipts, which stop a retried launch from
  firing twice, are now kept in memory until EveJS restarts.
- **EveJS keeps answering while the director plans.** With a 5,000-pilot
  roster the dashboard timed out almost all the time, and so did the add-on's
  own calls. A CPU profile of the live server showed 85% of its time in the
  director pass, which stopped yielding once it had been parked for 2 seconds
  in total. On a busy server that came within seconds, and the rest of the
  pass ran as one block of about 5 minutes. Passes now keep yielding to the
  rest of EveJS. Each pilot's turn is also much cheaper: the PI collection
  check no longer copies every planet launch ever made (45% of the time),
  player buy orders and the set of bot owners are kept for a few seconds
  instead of rereading all 5,000 character records per pilot (16%), and the
  mining escort check reads operations without copying them all (13%).
- **Map data for the Territory Map add-on.** The private API answers
  `GET /v1/map/static` (every solar system's position, security and region,
  and the stargate links) and `GET /v1/map/live` (the pilots in each system
  and current sovereignty), with the usual add-on token.
- **Territory claims and territory wars.** Corporations claim null-sec
  territory around an Upwell station they have anchored in null-sec: that
  system first, then up to five in all, each a stargate jump from one they
  hold. Bot corporations claim on their own, one system every 30 minutes,
  preferring unclaimed systems; a corporation that loses its last station in
  its territory loses its claims. The Territory Map can also claim and
  unclaim for any corporation (`POST /v1/map/claim` and `/v1/map/unclaim`,
  `GET /v1/map/corporations`). Claims are saved with the other Playerbots
  data. When two corporations claim the same system, a bot corporation among
  them declares a normal war on the other (war bill, 24-hour timer,
  Crimewatch; never on a corporation in its own alliance), and its war pilots
  go after rival pilots in contested systems first, or patrol them when none
  is online. `/v1/map/live` lists claims, contested systems and the war for
  each contested pair. `EVEJS_PLAYER_BOTS_TERRITORY_AUTOCLAIM=0` stops bot
  claims; `EVEJS_PLAYER_BOTS_TERRITORY_WARS=0` stops territory wars.
- **Structure reads no longer stall the server.** Every structure lookup
  ran a full structure tick (all timers, fuel and service modules, cloning
  their inventory). With thousands of pilots docked and shopping in Upwell
  structures, one director pass made thousands of lookups and froze the
  server for minutes at a time (80% of CPU in a profile). The tick now runs
  at most every 2 seconds; reads in between use the current data.
- **Claims are spent when captured.** A claimed system gets a neutral
  Sovereignty Hub to capture; sovereignty pilots go for their corporation's
  claims first. Once the corporation holds the system's sovereignty, the
  claim no longer counts against its five, so it can claim the next system.
  New claims may link to held systems as well as claims and stations, and a
  system claimed by one corporation and held by another is contested.
- **World seed (optional).** Settings → World seed gives every corporation
  a near-equal start in null-sec without simulating it: its own null-sec
  region (spread as far apart as possible; corporations that already have a
  null-sec station keep their region), an Astrahus headquarters, a Raitaru
  and an Athanor brought online with service modules and fuel, three
  claimed systems with sovereignty (founding an alliance where a corporation
  has none), 2B ISK, its bots docked in its structures, and a few market
  orders and manufacturing jobs. A preview shows the plan first, a typed
  confirmation starts it, and the director waits while it runs. Repeating it
  only finishes missing steps.
- **Quieter logs.** Per-pilot "Addon step" lines, hundreds a minute, are
  logged only when a step is slow.
- **Empire intel for the Territory Map.** `GET /v1/map/intel?corp=<id>`
  reports the cargo routes bots are running, where they mine and fight,
  kills in the last 24 hours, open wars and every structure by system, plus
  one corporation's online pilots, bot work, structures, territory, wars and
  threats (war targets, recent kills and contested claims in or next to its
  space), and the main job in each system. `POST /v1/map/command` sends a
  corporation's bots to mine a system, or to defend it (half gate camp its
  stargates, half patrol its belts and anomalies): idle pilots start at
  once, busy ones stop their current job and follow within two minutes.
  Combat operations accept a patrol system for this, and gate camps a
  stargate in it.
- **Pilots in crowded systems no longer stall the director.** About 3,700
  of 5,000 pilots sat in starter systems over the per-system cap, where the
  only work is a relocation trip, and those are limited to 100 at a time. The
  director still ran its full planning for each of them on every pass and then
  discarded it, so passes took so long that the pilots who could work were
  rarely reached; 4,130 pilots showed "Waiting for the director". While every
  relocation slot is taken, those pilots are now skipped. And the cap now
  restricts only the pilots beyond it: in a crowded system up to the cap (100
  by default) may still take work there. Before, every resident of a system
  over the cap could only relocate, so ten crowded starter systems held about
  4,700 pilots that could not work at all.
- **No long freeze from site upkeep after a restart.** The pass that removes
  the seeded sites of unloaded systems purged up to 500 sites in one call, and
  EveJS scans every item for each purged site. Right after a restart every
  unloaded system's sites qualify at once, so the first pass held the server
  for 45 to 55 seconds; EveJS 261126.2 then lost its database lease and exited
  ("database is locked"). A pass now purges five sites at a time for at most a
  quarter of a second, and comes back every 10 seconds instead of every minute
  while sites are still waiting.
- **Less steady load from online bots.** A second profile, after the
  director fixes, showed two costs that grow with the number of bots online.
  EveJS's 30-second chat presence pass sent each session a Local member list
  and built every list by scanning all sessions; it now skips playerbot
  sessions, which have no client to receive it (35% of the time). The
  add-on's 30-second corporation reconcile walked every connected bot in one
  pass, and the bot role cache it relied on held 5,000 entries and emptied
  itself whenever it was full, so with 5,000 bots online it almost never hit
  (21%). The cache now drops only its oldest entry and has room for the
  largest roster, and the reconcile runs in short slices.
- **No new work while the roster seeds.** By default the director now gives
  no pilot new work until gradual seeding reaches the roster target, so new
  pilots arrive on a quiet server. Running work finishes as usual. Turn on
  Settings > Autonomous work > "Work while seeding" (or set
  `EVEJS_PLAYER_BOTS_DIRECTOR_WHILE_SEEDING=1`) to keep assigning work
  during seeding.
- **Large rosters start reliably.** At startup the bot fleet upkeep asked,
  for every candidate pilot, whether it was due online, and each answer
  rebuilt the whole 5,000-pilot connection plan. That held EveJS for over a
  minute just after its scheduler started, its startup calls timed out, and
  it exited ("Authority scheduler command schedule ... timed out"). The plan
  is now built once and reused for a few seconds.
- **Large rosters no longer crash EveJS at startup.** EveJS connected every
  online bot in one pass before it did anything else. With 5,000 bots online
  that held the server for about 15 minutes; EveJS 261125.3 then lost its
  database lease and stopped ("persistence owner lease lost", "database is
  locked"). Bots now connect in short batches in the background, and the
  server answers health checks and keeps its leases meanwhile.
- **Bots no longer repeat empty sales.** A pilot holding goods with no buy
  order and no reference price ran a sale that sold and listed nothing, and the
  director gave it the same sale again at once. One live save had 156,635 such
  sales from 156 pilots (one pilot ran 7,169), each logged as "Sale completed:
  0 units". After a sale that sold and listed nothing, the pilot now waits two
  hours before trying that stock again and does other work meanwhile.
- **Less load from the dashboard.** Identical reads from several tabs or
  views share one request to EveJS, and EveJS skips reads the dashboard has
  already given up on instead of building answers nobody receives. When EveJS
  does not answer in time the page says it is busy and keeps the last data.

## Unreleased: corporation hangars

- Chat and dashboard orders accept `upgrade <bot> trade` (the hauler line) and
  `combat <bot> gate-camp`; the guide has a full command reference table.

- **Deposits go to corporation hangars.** Corporation Deliveries cannot be
  opened in EveJS, so mining and PI deposits now go into the corporation's
  office hangar at headquarters: ore and minerals to division 1 (Mining), PI
  goods to division 2 (Planetary). Corporation industry cycles default to
  division 3 (Industry) and corporation trade orders to 4 (Trade); 5 (Combat)
  is reserved.
- **Roles for bots in every corporation.** Each bot, in bot-run and player
  corporations alike, gets the roles to view and take from divisions 1-5 and
  deliveries; nothing else, and people's roles are untouched.
- **Offices and division names.** A bot-run corporation's CEO rents the office
  at headquarters when docked there with goods to deposit, and names
  divisions 1-5. Player corporations rent their own; without an office goods
  still fall back to Deliveries.
- `/bots corp deposit deliveries` and `hangar <n>` still choose by hand; an
  older saved default of Deliveries now moves to hangars.

## Unreleased: bot alliances

- **Corporations form alliances.** Alliance mode (Settings,
  `EVEJS_PLAYER_BOTS_ALLIANCE_MODE`): 0 dashboard plans only, 1 karma (default:
  corporations sharing an enemy and holding no grudge against each other ally,
  up to six), 2 population (each empire's bot corporations band together at
  once, four per alliance). Everything goes through the game's alliance
  authority: the founder's CEO creates the alliance (trained in Empire Control
  and handed the 1B fee as an operator grant), allies apply and are accepted,
  effective after 24 hours.
- Alliances take famous science-fiction names (Rebel Alliance, Interstellar
  Alliance, Outer Planets Alliance, ...), including those founded by
  sovereignty pilots.
- **Alliances page** on the dashboard: every plan with its logo, founder,
  allies and progress, and a form to set up your own: name (with
  suggestions), ticker, description, founder, allies and a logo picture.
- **A first alliance on the first run.** Unless the mode is 0, the first
  director pass founds one alliance of two to four bot corporations (same
  empire first) whose members join at once instead of after 24 hours.
- Tested on the test server: on the first pass Earth Alliance was founded with
  two member corporations; in population mode two more alliances were founded
  within seconds of start-up.

## Unreleased: grievances, gate camps and wider trade

- **Grievances.** Every attack on a bot by another corporation's pilot (bot or
  person) is recorded against the victim's corporation. Two attacks in a day
  mark the aggressor hostile for a week; three bring a war declaration through
  the normal war authority (it needs a structure as war headquarters and the
  usual bill). NPCs, corpmates and alliance mates never count.
- **Gate camps.** While its corporation is at war or has hostiles, up to three
  security pilots camp the headquarters system's stargates for 20 minutes at a
  time. They shoot only lawful targets: war targets and criminal or suspect
  pilots anywhere, and hostile corporations in low and null security space.
- **Risk tolerance** (Settings, `EVEJS_PLAYER_BOTS_RISK_TOLERANCE`, default 2):
  0 keeps headquarters miners in high-sec, 1 lets them into low-sec, 2 into
  null-sec, so corporations based in null mine at home.
- **Reputation page** on the dashboard: grievances, hostility and wars per
  corporation pair, with Mark hostile, Declare war and Forgive, plus the bots'
  security status (outlaws and upstanding pilots).
- **Trade runs reach further.** Hubs also stock minerals and fuel blocks, and a
  trader buys from another empire hub when it undercuts Jita. Pilots buying
  ship upgrades use their own hub whenever it stocks the whole fit.

## Unreleased: trade haulers and escorts

- **Traders fly haulers.** Trade pilots climb their own race's hauler line
  instead of the mining ladder: the biggest T1 industrial (with Expanded
  Cargohold IIs), a Deep Space Transport, a Freighter, then a Jump Freighter.
  The skill profile (v17) trains them for the whole line, prerequisites
  included, and every trader is topped up once to 20B ISK
  (`EVEJS_PLAYER_BOTS_TRADER_CAPITAL`) so a Jump Freighter is in reach.
- **Trade runs.** A trader in a hauler buys the modules, drones and charges
  bot pilots fit to their ships at the Jita seed market, hauls them to its own
  trade hub and lists them there at the Jita price plus 15%, for ten fits'
  worth of each item. Items sold anywhere else in the region are left alone
  (Jita stays the fallback). At most one run every 30 minutes; a quarter of
  the trader's wallet, up to 2B ISK, per run.
- **Escorts for capital haulers.** A trader in a Freighter or Jump Freighter
  setting off on any haul (trade run, order delivery, sale, haul or courier
  contract) forms an escort fleet of up to four combat corpmates: idle pilots
  docked within three jumps first, then security pilots on their way to a
  patrol. It waits for them before undocking (up to 5 minutes) and in each
  system before the next gate (up to 90 seconds). Bot-led mining and combat
  fleets now also wait at each gate (up to a minute).
- The trade guard allows one Freighter or Jump Freighter hull of up to 20B ISK
  per purchase; every other purchase keeps the 1B limits.

## Unreleased: home base

- **Bots live around their headquarters.** A corporation's home is its Upwell
  headquarters structure: one chosen with `/bots corp hq set` or on the
  dashboard, else the structure its bots built and marked. A corporation with
  no structure can use a saved NPC station instead; with neither, its pilots
  roam as before.
- A docked pilot with no job, more jumps from home than the home range, flies
  home before taking the next one ("Flying home to corporation
  headquarters"). Traders still follow the markets.
- Miners base their trips at the headquarters when its system has belts, is
  high-security and (for a structure) the structure has a quantum core;
  otherwise at the nearest high-security station with belts within range of
  home. Combat pilots look for anomalies starting from home.
- New setting **Stay within (jumps of HQ)**, default 5 (0 turns it off), and
  `EVEJS_PLAYER_BOTS_HOME_RANGE_JUMPS`. Shown in a new Headquarters panel in
  Settings.

## Unreleased: bot-led fleets

- **Bot corporations form their own fleets.** A bot mining from a station or
  ratting in a system leads; corpmates mining from the same station, or idle
  in that system with a fitting ship, join and fly fleet duty behind it. The
  commander waits for its pilots before undocking or warping off; full miners
  without a fleet hangar to fill stay with it and unload when the fleet docks.
  Fleets break up when the commander's job ends, it goes offline, its pilots
  leave, or after about three hours.
- Shown read-only on the Fleets page. New settings: **Bot fleets** on/off,
  **Bot fleets at once** (20) and **Pilots per bot fleet** (5), with matching
  `EVEJS_PLAYER_BOTS_BOT_FLEETS`, `..._MAX_BOT_FLEETS` and `..._BOT_FLEET_SIZE`.
- The engine no longer disbands a fleet that has no person in it when the bots
  formed it on purpose.
- Fix: fleet duty found a fleet's boss through a function the engine does not
  export; it now reads the boss from the fleet itself.
- Tested on the test server: two bots of one corporation formed a mining fleet
  on their own; the member crossed three systems, warped to the commander,
  mined, docked with it, repaired after a rat attack and unloaded at home.

## Unreleased: fleet duty

On the `dashboard-redesign` branch, after the redesign. Server and dashboard.

- **Fleets page.** Lists every fleet with bots, its fleet commander (FC), the
  FC's fleet hangar and what each bot is doing. The FC chooses **Mining**,
  **Combat**, **Hauling** or **Escort** and, optionally, a saved fitting.
- **Fleet duty** (new `fleet-duty` operation): bots fetch a fitting ship if
  they need one, travel to the FC, dock and undock with the FC, follow the FC
  in warp and work the grid: mine and unload into the FC's fleet hangar or a
  jet can, kill every rat (drones, fighters, guns), haul fleet jet cans to the
  FC, or escort. Badly damaged bots dock, repair and rejoin.
- Bots on duty take no director work, are not queued for work capacity, stay
  connected, and answer attackers instead of running home.
- New add-on API routes `GET /v1/dashboard/fleets` and
  `POST /v1/dashboard/fleet-command`, proxied as `/api/fleets` and
  `/api/fleet-command`. A new guide topic, *Running a bot fleet*.
- Tested on the test server with a headless FC in an Orca: undock, fleet warp,
  laser mining, jet cans, fleet hangar deliveries, combat, withdrawal and
  repair, cross-system travel, docking with the FC and standing down.

## Unreleased: dashboard redesign

On the `dashboard-redesign` branch of the ubermidas fork. A new front end for
the dashboard, the first step of the interface planned to ship with the C#
client. Browser files only: no server, API or game data changes.

- **New look.** Black by default, with an optional **white mode** (the sun
  button, <kbd>T</kbd>, or *Match my system theme* in the search). Calmer
  type, square-cornered cards, white primary buttons and one accent colour.
- **Icons everywhere.** A new set of SVG icons drawn for the add-on, on every
  menu entry, page title, panel, button and order, and a new Playerbots mark
  and favicon.
- **Grouped menu** (Monitor, Manage, Help) that shrinks to icons on narrow
  windows and moves to the bottom of the screen on a phone.
- **Search everything** with <kbd>Ctrl</kbd> <kbd>K</kbd> or <kbd>/</kbd>:
  pilots by name or ID, corporations, pages, guide topics and commands; it
  remembers recently opened pilots and corporations.
- **Keyboard shortcuts:** <kbd>G</kbd> then a letter for each page,
  <kbd>R</kbd> refresh, <kbd>L</kbd> pause live updates, <kbd>W</kbd> watch
  panel, <kbd>T</kbd> theme, <kbd>?</kbd> for the list.
- **Live updates you control:** pause them, or refresh every 10, 15, 30 or 60
  seconds. Remembered in the browser.
- **Notifications:** the bell keeps every order and answer from this visit.
- **Watch panel** on wide screens: pilots, online, in space and working with
  trend lines, **pinned pilots** (pin from the pilot panel) and the latest
  operations.
- **Activity:** headline numbers with trend lines, job and reason breakdowns
  with bars and icons.
- **Pilot panel:** a clearer header, Pin and Copy ID, quick Pause, Stop and
  Recall buttons, and one card per job with its options.
- **Corporations:** a filter box on the list; each corporation's page has a
  header with its numbers and tabs for Overview, Pilots, Logo and Command log.
  The Logo tab says whether the in-game add-on is installed and links to it.
- **CSV export** of the pilot list (Activity and a corporation's Pilots tab)
  and of History, for the current filters, up to 5,000 rows.
- **Settings:** switches for autonomous work and seeding, and the save bar
  shows when there are unsaved changes.
- **Guide:** a new *Getting around the dashboard* topic, and the pages that
  describe the dashboard follow the new layout.
- Empty lists say so with an icon and a next step; loading pages show
  placeholders; everything works with the keyboard and screen readers get
  labels for icon-only buttons.

## Unreleased: corporation logos

On the `corp-logos` branch of the ubermidas fork.

- **Picture logos for corporations.** A corporation's page on the dashboard
  has a **Logo** panel: choose a PNG, JPEG, WebP or GIF, check the preview and
  save. The browser makes square PNGs from 32 to 1024 pixels and the server
  stores them in EveJS's image folder, beside the alliance logos.
  **Remove logo** puts the emblem back.
- **Logos across the dashboard:** next to the corporation's name on the
  corporation list and page, pilot rows, the pilot panel, History and the
  killboard.
- **In game** the logos need the separate
  [corporation-logo add-on](https://github.com/ubermidas/evejs-corporation-logos), which patches the client at login to
  draw corporations with a PNG from it. The Logo panel says whether it is
  installed.

## Unreleased: housekeeping

On the `housekeeping` branch of the ubermidas fork, offered upstream.
Docker add-on 0.2.152, native package 0.2.152.16.

### Luna 0.2.152.14 to 0.2.152.16 by @ubermidas

Merged from the Windows native package (packaged by @xrizonx). The native
package built here installs the same files as that 0.2.152.16, except that
`sqliteStore.js` also keeps the customs inspection row layout that PR #14
relies on, and it upgrades earlier 0.2.152.13 to 0.2.152.16 installs in place.

- **Agent missions.** Fitted security, industry and trade pilots run level 1
  Security, Mining and Distribution missions for high-security agents within
  10 jumps. Rewards come through the game's own agent and wallet; a restart
  during turn-in pays the corporation share once. On by default, at most 12
  at a time (`AGENT_MISSIONS_ENABLED`, `MAX_AGENT_MISSIONS`).
- **Higher corporation income by default:** 75% of a bot's net profit to a
  human-led corporation (was 60%), 35% of each profitable job to a bot-led
  one (was 20%).
- **Far fewer disk writes.** Each bot task is its own saved row instead of
  one large record rewritten on every change (in Luna's test, 64 task
  updates fell from 71.8 MiB to 0.25 MiB of SQLite log writes). Bot,
  scheduler and map saves are written once instead of twice. Map statistics
  are saved every 60 seconds (`MAP_SAVE_SECONDS`, 2–120). EveJS's verbose
  trace files are off unless `VERBOSE_TRACE_FILES=1`.
- **Roster seeding CPU threshold** can be set from 25% to 900% (100% is one
  CPU core); the default stays 85%, and the dashboard shows the server's
  allowed range.
- **Lighter combat and mining:** combat reuses the scene's drone index and
  the roster's profile index, mining keeps its current asteroid instead of
  re-sorting every candidate, ship fit ladders are cached, and mission
  mining keeps fractional cycle time.

Going back to an older Playerbots release after the first task change needs
the GameStore backup taken before upgrading: older releases cannot read the
per-task rows.

### Install natively or with Docker

- `python3 install.py` (or double-click `install.cmd` on Windows) asks for
  your EveJS folder and whether EveJS runs in Docker or natively.
- **Native** installs go through EVEJS Launcher (the installer shows the
  package to import), or directly for `StartServer.bat` setups: the
  installer runs the package's own helper the way the launcher does, upgrades
  a direct install in place, and `--remove` restores the original files.
- The release ZIP carries the native package, so one download covers both.

### Luna 0.2.152.13 by @ubermidas

Merged from the Windows native package (packaged by @xrizonx); the native package built here installs
byte-identical files.

- The dashboard reads director assignments once per snapshot instead of once
  per pilot.
- The one-time portrait refresh skips a bot whose identical bundled portrait
  is already in place.
- The launcher-settings lookup is resolved once instead of checking the disk
  on every call.
- Native installs upgrade in place from both builds named 0.2.152.11.

### Faster under load

- Ranking idle pilots for work no longer copies every structure in the
  universe for each pilot, or builds a game session for every pilot just to
  check its corporation role. Both answers now come from 30-second caches.
- A corporation without a headquarters looks for a structure to buy at most
  once a minute per manager, instead of searching the market on every pass.
- Bots in a fight no longer force a disk write every second. Their combat
  notes are saved with the store's normal batching; the store is written at
  once only when a fight decision changes.
- Local defense skips two hit-point estimates it never used, and builds a
  ship-fit snapshot only when a responder engages.
- Fleet attack, fleet follow, mining escorts, industry cycles and supply
  checks look a bot up by ID instead of rebuilding the whole roster each step.

### Fixes

- Pilots outside the planetary collection group now collect their own
  launches once they are three days old, so older colonies no longer lose
  output when a launch decays after five days.
- A module's capacitor use is counted once per cycle, not once per
  activation effect.

### Easier to install and run

- One command installs or upgrades: `python3 install.py /path/to/evejs --start`.
  It rebuilds, starts the server, waits until it is healthy, then starts the
  bots.
- Upgrades no longer stop on files the previous Playerbots install wrote.
  Only files changed by hand need `--replace-conflicts`.
- New `addons/playerbots/playerbots.py` for start, stop, restart, rebuild,
  status and logs, in the right order every time. Launcher and Server Panel
  setups give their extra Compose files once, at install.
- Tests that need a full EveJS checkout report as skipped instead of failing.

### Documentation

- 29 Markdown files are now 8: README (overview and quick start), GUIDE
  (the operator's handbook), CHANGELOG, CONTRIBUTING, the roadmap, the
  Windows package README and the license notices. Older dated test logs stay
  in git history.

## Fork changes, 22–23 Nov 2026 (Windows 0.2.152.11)

By [@ubermidas](https://github.com/ubermidas), built for a local server.

- **New dashboard.** Six pages instead of ten. **Activity** shows what every
  bot is doing and why idle ones are idle. A **pilot panel** gives per-pilot
  orders, and a **Corporations** page commands whole corporations or chosen
  pilots. Errors are in plain words, and the dashboard asks for a server
  rebuild when it is newer than the server.
- **Orders survive restarts.** Corporation recall and work orders, from the
  dashboard or `/bots corp`, are re-issued about a minute after start-up.
- **Dashboard on 127.0.0.1 by default**, since it can command bots without a
  login. `/bots corp help` lists every corporation command.
- **Built-in Guide page** on the dashboard: plain-language topics, worked
  examples and a searchable command list with copy buttons.
- **Headquarters upkeep.** A structure caretaker fuels and powers structures
  before mining around headquarters. Every cored structure the corporation
  owns is maintained, headquarters first, and new headquarters get a
  generated name.
- **Sci-fi corporation names and emblems.** New bot corporations take an
  unused famous sci-fi company name with a unique ticker, and a random emblem
  from the game's logo shapes. Turn off with `SCIFI_CORPORATION_NAMES=0` and
  `CORPORATION_EMBLEMS=0`.
- **Installer cleanup.** Files an older release left behind move into the
  install backup, and rollback puts them back.

Known limits:

- `/playerbots resume` in chat does not release a pilot from a corporation
  recall; after a restart it is recalled again. The dashboard's **Resume**
  does release it.
- A recall that times out after 6 hours is re-issued after the next restart
  unless you cancel it on the corporation page.

## Corporation headquarters priority (merged upstream as PR #14)

- A bot corporation with no dockable structure buys, hauls and anchors an
  Upwell headquarters before other work. That headquarters becomes its
  mining base and deposit depot.
- Planetary work became background work: about 1 pilot in 8 collects
  launches and 1 in 20 sets up colonies.
- Customs inspection cases are saved one row at a time.

## Luna update by @ubermidas (Windows 0.2.152.10, packaged by @xrizonx)

Merged into the fork, so it ships with both the Docker add-on and the
Windows package.

- **Corporation recruitment:** `/bots corp inviteall [status|cancel]` and
  optional automatic recruitment into a chosen player corporation, with
  member and bot limits.
- **Corporation income:** player-led corporations get 60% of their bots' net
  profit (was 40%); bot-led corporations get 20% of each profitable job (was
  10%), with a minimum payout.
- **Portrait repair:** 32 bundled portraits, a one-time refresh of existing
  bots with their old portraits backed up, and background repair of missing
  ones.
- **Performance:** buffered combat progress and profit saves, task claims and
  bot lookups without full-roster scans, cheaper corporation membership
  counts.
- **Windows launcher package:** install, disable, remove and recover from
  EVEJS Launcher, with the multicore TCP build detected automatically.

## Earlier Windows package releases

- **0.2.152.9:** portraits repaired for offline and new bots in load-aware
  batches; bundled JPEGs reused at every size; custom portraits kept; fewer
  start-up passes.
- **0.2.152.7:** buffered combat progression saves. A pending tier and its
  duplicate-site checks show at once, and storage updates about once a minute
  and at graceful shutdown.
- **0.2.152.6:** `/bots corp inviteall cancel` for corporation officers.
  Automatic recruitment pauses until the next manual run or Game restart.
  Recruitment waits a second before rechecking load when a batch is paused.
- **0.2.152.4:** shared eligible-bot lists across six task claims; an atomic,
  hash-checked overlay upgrade that restores the previous bytes if it rolls
  back.

## 0.2.152 and earlier

See the git history and the upstream repository,
[kroryan/evejs-playerbots-addon](https://github.com/kroryan/evejs-playerbots-addon).
The former `PLAYERBOTS_CAPACITY_MODEL.md` and native validation notes, with
their dated test evidence, are in the history before this release; the
roadmap is kept as [`PLAYERBOTS_ROADMAP.md`](PLAYERBOTS_ROADMAP.md).
