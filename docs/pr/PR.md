# Pull request: opened as kroryan/evejs-playerbots-addon#36

- **From:** `ubermidas/evejs-playerbots-addon`, branch `industry-chains`
- **Into:** `kroryan/evejs-playerbots-addon`, branch `main`
- **Since the last merge:** base `071b3e0` (upstream `main` up to Merge PR #35), every commit since (`git log 071b3e0..industry-chains`)
- **To open it:** GitHub → kroryan/evejs-playerbots-addon → Pull requests → New → "compare across forks" → head `ubermidas:industry-chains`, then paste the title and body below.

## Title

EveJS 261130.2 port: bots that fight back, a scheduler that keeps up, a calmer dashboard, and a brain you can point anywhere

## Body

This brings the add-on to **EveJS 261130.2** (save schema 36, native package 0.2.152.19) and collects everything on @ubermidas's fork since PR #35. Upstream PRs #34 and #35 by @bigbang20061 are already merged in.

### What players notice

- **Miners fight back.** A miner that is shot calls for help, launches its combat drones (never its mining drones) and fights. It warps out when its tank drops below about 40%, and goes back to work once the attacker has left.
- **Bots judge the odds like a player.** When a battlecruiser or bigger shows up within 100 km, the bots near it add up both sides and decide to watch, leave or engage.
- **Bots appear where they work.** When a player arrives, simulated miners and combat patrols show up at their belt or gate instead of undocking a minute behind the player.
- **Bots near a player go first.** Their steps take an urgent lane with extra slots, so the area around the player stays live and responsive.
- **Local chat.** Bots answer when you use their first or last name (3+ letters, accents ignored). Replies come from the brain, with built-in lines as a fallback.

### What keeps it running

- **The scheduler runs 64 steps at once** (was 16). The compose file now passes 64; it used to override the code with 24. The handler entry budget can now be tuned (`EVEJS_SCHEDULER_HANDLER_ENTRY_BUDGET_MS`, default 25 as before).
- **Bot steps no longer wait for saves.** Writes go out on the 2 s group-save slot. The "flushTableSync is not allowed in the world process" stall is gone, and the log names any table whose save holds up the game loop.
- **The overnight out-of-memory is fixed.** EveJS cached the skill map of every character it ever looked at. Bots out of space now release theirs every minute, and a type's required skills are remembered once.
- **The roster stops growing at 75% heap** (`EVEJS_PLAYER_BOTS_SEED_HEAP_PERCENT`).
- **The director hands out work at a steady pace.** It is throttled on lag instead of stopping, spreads work across corporations, and moves pilots sent to another region again.
- **Naps last until the step runs**, so pilots no longer wake into live space early.
- **More compute threads:** cores minus two, at most 6.
- **Bots live out of sight, as far as the server can carry it.** A live budget (1,500 pilots to start) keeps the busiest systems fully live with no player online. It grows with headroom and shrinks when the game loop slows or memory fills. While nobody plays, bot steps get up to 100 ms of each game-loop turn instead of 25.
- **The director keeps handing out work.** Its pass no longer waits about 11 s for the operation history to save, so it no longer levels off at 45% working.

### Brain

- **Local or remote Ollama, chosen on the dashboard.** The Brain page has a settings panel (mode, address, model, key, which is masked) and a "Test" button.
  - **Local:** a bundled Ollama container (compose profiles `local-brain` and `local-brain-gpu`).
  - **Remote:** any Ollama, or Open WebUI's `/ollama` proxy with its API key.
- The brain saves its memory again (personas, grudges).
- **It says why a call failed** (too slow, refused, unreachable). The brain uses one model for chat and decisions, so the GPU never swaps: the smaller of the two at start, or the faster one **Test connection** measures.

### Dashboard

- A calmer palette and a readable layout on every page.
  - Each page opens with a plain verdict.
  - A **Developer details** switch shows the raw data and the API calls behind each page.
- **New Processes page:** an at-a-glance overview, plus an Advanced tree that shows every part line by line.
- **Rebuilt pages:** Activity ("right now"), Performance ("where the time goes") and Brain ("how it works", logs, settings).

### Also

- `/playerbots test spawn sniper` finds long-range fits.
- The diagnostics show brain stage counters and threat sightings.
- Ship upgrades no longer loop on modules they cannot online, and recognise an out-of-CPU or out-of-powergrid shortage.
- The rebuild helper waits through Docker's "unhealthy" phase on a large world.
- The Windows helpers take an `EVE_HOME` folder (default `C:\EVE`).
- The dashboard, README, GUIDE and CONTRIBUTING ask people to report problems as GitHub issues, not in Discord.

See `CHANGELOG.md` → "Unreleased: EveJS 261130.2" and "Earlier: EveJS 261126.2" for the full list.

### Upgrading

- **Requires EveJS 261130.2.** Install over a fresh 261130.2 folder with `install.py` (Docker) or the Windows native package. The first start upgrades saves to schema 36.
- **Rebuild the image afterwards.** The code is baked into `evejs-local`.
- **New optional settings** (all have defaults; see the README table):
  - `EVEJS_SCHEDULER_URGENT_EXTRA_SLOTS`
  - `EVEJS_SCHEDULER_HANDLER_ENTRY_BUDGET_MS`
  - `EVEJS_PLAYER_BOTS_MINER_DEFENSE`
  - `EVEJS_PLAYER_BOTS_THREAT_SIGHTING`
  - `EVEJS_PLAYER_BOTS_APPEAR_AT_SITE`
  - `EVEJS_PLAYER_BOTS_WAIT_FOR_SAVES`
  - `EVEJS_PLAYER_BOTS_SEED_HEAP_PERCENT`
  - `EVEJS_PLAYERBOTS_COMPUTE_THREADS`
  - `EVEJS_PLAYER_BOTS_BRAIN_REPLY_WAIT_MS`
  - `EVEJS_PLAYER_BOTS_LIVE_BUDGET`, `EVEJS_PLAYER_BOTS_LIVE_MAX_P95_MS`, `EVEJS_PLAYER_BOTS_LIVE_MAX_HEAP_PERCENT`
  - `EVEJS_SCHEDULER_IDLE_ENTRY_BUDGET_MS`
  - the brain's `BRAIN_OLLAMA_URL` and `BRAIN_OLLAMA_API_KEY` (or set them on the Brain page)
- **Breaking:** `addons/playerbots/brain/compose.override.yaml` is gone. The brain and the optional Ollama services now live in `addons/playerbots/compose.override.yaml`. Remove a copied old file if you have one.

### ⏳ Give the bots time to settle

**Important: Playerbots can take a long time to populate and begin working as intended.** Nothing is broken while they ramp up. Timings measured on a single-player server with 5,000 pilots on one game thread:

| After | What to expect |
| --- | --- |
| A rebuild or restart | **5–30 minutes** before the server reports healthy. A large world loads slowly, and the helper waits up to 30 minutes. |
| An existing roster | About **1,600 pilots working within 20 minutes**, and about 2,300 after **an hour**. Right after a start every pilot waits for its first step, so many show "asleep between steps". That backlog drains over **several hours**: here it took about 7 hours to fall from ~1,750 to ~200. |
| A new roster | Seeding adds 5 pilots every 15 s by default: 500 pilots in about **25 minutes**, 5,000 in about **4 hours**. New pilots then buy ships, train and fit them before most jobs. Expect **most of the first day** before markets, industry chains and corporations feel lived-in. |

In short: allow about **an hour** before bots look busy, and **a few hours, up to a day** for a new or large roster, before judging how they behave. These timings were measured before this release's last scheduler and director fixes, which should shorten them. A slower machine or a bigger roster takes longer. Watch progress on the dashboard's **Activity** and **Processes** pages.

### Testing

- `node --test tests/*.test.cjs` against a 261130.2 tree with the overlay: 355 pass, 1 skipped, 0 fail.
- Both packages build: `build-addon-package.py` (manifest checked against a pristine 261130.2) and `build-windows-native.py`.
- Run live on a single-player server with about 5,000 pilots:
  - the memory leak fix held (heap about 52% after a day's load, was climbing past 85%);
  - director at 25 per tick, about 2,200 working before the history-save fix;
  - miners defending and fleeing as above;
  - dashboard pages checked at desktop and phone width.
- Being checked live as this is written: the director's history-save fix, the live budget, the idle step budget and the single-model brain.

### Credits

- **[@ubermidas](https://github.com/ubermidas)** (Luna) led this release and wrote the Luna updates: the direction, every design decision, and testing on a live 5,000-pilot server.
- **Claude** (Anthropic's AI, through Claude Code) wrote most of the code, tests and documentation with @ubermidas. Its commits are authored "Claude".
- **[@bigbang20061](https://github.com/bigbang20061)**: upstream PRs #34 (non-blocking persistence, hot-path indexes, route memoisation, gate-jump shaping) and #35 (five-doctrine ship progression, tactical combat AI, market skill injectors, director self-healing), both merged into this branch.
- **[@00Brynhild00](https://github.com/00Brynhild00)**, for their contributions to this release.
- **rizonx ([@xrizonx](https://github.com/xrizonx))**: the native Windows package.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01LW3yDnqKrYu1GrPAs2hE9g
