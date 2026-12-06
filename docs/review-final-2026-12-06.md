---
title: "Playerbots final review, 6 December 2026"
---

This round checked the advertised features (README, docs and this week's
changes) for three things: code that works around a problem instead of
fixing it, choices I made that you didn't ask for, and requests I may have
read too literally. Everything below is deployed to the live folder as d10
and is not running until you run RebuildPlayerbots.bat.

Tests: 553 pass, 33 skipped, 3 fail. The 3 failures also fail on the code
from before this round. They need a full stock EveJS tree, which this
environment doesn't have (the hiring override test, and the legacy
pr-01-mining and pr-02-hull-reuse harnesses).

# Bugs found and fixed

| Problem | Cause | Fix |
| --- | --- | --- |
| ISK losses, gains and prices were wrong | In Docker the server looked for the market database at a host-side path that doesn't exist in the container. Every price fell back to the item's base price, so ship values, GM costs, budgets and loss values were all off. | The compose override points the server at the config the Docker market daemon actually uses (`EVEJS_PLAYERBOTS_MARKET_CONFIG`, default `/app/docker/market-server.toml`). ISK stays out of the news. |
| Absorbed corporations were never deleted | Only the members and wallet division 1 moved. The old CEO stayed behind, so the corp stayed open with one member, plus six wallet divisions, its hangars and its structures. The docs said "pilots and assets", but assets had never been built. | Every pilot, every wallet division, every hangar stack and every structure moves to the absorber. Then the old CEO resigns alone, the game's own liquidation closes the corp, and the CEO joins the absorber. The news story runs once, after the corp is closed. |
| A fit too heavy for one pilot was banned for everyone | When a module wouldn't go online, the fit was retired for every pilot, including ones with the skills to fly it. | Before a fit is chosen, the game's fitting engine checks CPU and powergrid with that pilot's skills and implants. A fit that doesn't fit gets its plain-module twin. A module that still won't go online at fitting time switches the pilot to the plain twin on the same hull. The fit is only retired if the twin fails too. |
| One bad listing could stop a reconcile | An error while listing docked data pilots in Local or a guest list stopped the whole space reconcile pass. | That error is caught and the listing is tried again on the next pass. |
| Plain fits were lost after a restart | The remembered fit didn't keep its plain flag, so a restocked pilot could get the original back. | The flag is stored and read back. |

# Workarounds still in place

These treat a symptom or rely on a backstop. None of them hides a broken
feature, but you should know about them.

- **Database busy timeout of 180 seconds.** Big group saves lock the
  database at startup. The long wait stops the crash, but the saves are
  still big.
- **Autoscale ignores job lateness unless the server is busy.** Lateness
  used to cut bots when the cause was the scheduler's dispatch backlog, not
  load. The backlog itself is fixed (bot steps are published before the
  save). The busy check stays as a guard.
- **The fit check passes when there is no fitting data.** If the fitting
  engine returns nothing, the fit counts as fitting and onlining is the
  real test. The perf log's `fitChecks` shows how often this happens
  (`unknown`).
- **Hangars of an absorbed corp with no matching office go to Corporation
  Deliveries.** If the absorber has no office at that station, the goods go
  to its Corporation Deliveries there. EveJS can't open Deliveries in the
  client yet, so those goods belong to the absorber but can't be seen.
  Renting an office needs the absorber's CEO docked at that station.
- **Structures change owner by a record update.** EveJS has no structure
  transfer flow, so the owner and alliance fields are rewritten.
  Structure profiles and access lists aren't re-pointed.
- **News auto-join uses a made-up join message.** Players are added to the
  news channel with a join presence the server builds itself. It hasn't
  been checked that the client shows the channel.

# Choices I made without asking

| Choice | Why | Open question |
| --- | --- | --- |
| "Purchased corporations" means corporations absorbed by a friendly corp | It is the only flow where a bot corp takes over another | Is there another flow you meant? |
| "Fully deleted" means the game's liquidation | It marks the corp closed, removes members, offices and alliance, and keeps the name for employment history, like the live game | Should the corp record be erased entirely instead? That breaks employment history on characters. |
| Absorbed structures go to the absorber | Destroying or unanchoring them felt like a bigger call | Keep, or unanchor them? |
| The CPU/PG check counts the implants the pilot has now | Matches what the game uses to online modules | None |
| No kill report when nobody died in the six hours | An empty report isn't news | Do you want "quiet six hours" reports? |
| Local news mentions every 20 minutes; the daily digest goes to every player seen online in the last 7 days; a bot member with the rights posts corp bulletins | Earlier rounds | Still open from last round |

Your answers (6 December): liquidation as built; the absorber takes the
structures; no report for a quiet six hours; "purchased" means absorbed.
Changed from your answers: Local mentions come at a random 5 to 40 minutes
apart; the daily mail goes to every player account, on its first
character; corp bulletins only after the CEO turns them on, with
`/bots corp news on` or a checkbox on the corporation's Overview in the
dashboard.

# Requests that might have been read too literally

- **"~500 bots on at a minimum."** Built as at least 500 bots working
  (off-hours and resting pilots are called in, emptiest corps first). You
  confirmed "Working".
- **"Kill reports every 6 hours."** It is a fixed six-hour clock from the
  first run, not tied to the time of day.
- **"Plain fits unless the bot can fit it."** Now covers skills, CPU and
  powergrid. Slot counts, calibration and drone bay are still left to the
  normal fitting steps.
- **"Ignore ISK losses and gains."** Taken as both fixing the prices
  underneath and keeping ISK out of the news, as you said.

# What to check in game after the rebuild

1. Prices: a bot's GM outfit cost or a loss value in the dashboard matches
   the market, not the base price.
2. A failing bot corp gets absorbed: Show Info calls it closed, its pilots
   are in the absorber, and the absorber's office has the hangar goods.
3. Perf log: `fitChecks.refused` rises and `unknown` stays near 0. Bots
   leave to-market and end up fitted.
4. Working bots stay at 500 or more with no player online.
5. You are in Galactic News, and the kill report arrives within six hours
   of the first kill.
6. Kill a bot in space. If nothing happens, `blockedBotHits` in the perf
   log says why (tethered, wrong scene).
