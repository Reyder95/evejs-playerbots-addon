# Living universe: design decisions

The original maintainer's brief: "we want this to feel alive, not
hard-coded. The universe should feel more alive." These are the answers
Indra gave on 2026-12-04 when asked how to read that. Build to them; ask
before departing from them.

## What "alive" means here

Bots and corporations act from their own personality, memory and goals
rather than one shared rulebook; things happen without a player starting
them and leave lasting consequences; the same situation does not always
produce the same response.

What a player should feel first: **talking pilots**, **stories over time**,
**bots that know you**. (Busy space matters less than these.)

## Hard rules (never bend)

- CONCORD and game law (pirates may choose crime, as players can).
- Player corporations are untouched: bots never change their settings,
  styles or assets, and are never poached from them.
- The chat slur filter stays (standing instruction).

Griefing a real player is **not** a hard limit: a bot's grudge may go as
far as a player's would, within game law.

## Who decides

- Each bot picks its own day, weighted toward what its corporation wants.
- Choices: personality plus some dice. A bot is mostly consistent with
  itself but can surprise.
- Performance: optimize first, full detail near players, cheap
  simulation elsewhere. Keep the 5,000 roster.

## The brain

- Keep the GPU (TITAN RTX, 24 GB, remote Ollama) busy all the time with a
  continuous life loop; player chat and fleet orders always jump the queue.
- Model choice: pick by testing speed and quality on that card.
- Remove the pause when `gemma4` is loaded.
- Each bot carries: its own memory, its live situation, its corporation's
  context and a persona.

## Talking

- Bots talk unprompted: to each other (visible), to players (greet, ask for
  help, offer work, trash-talk, recruit), and ambient comments on events.
- Volume scales with how many bots are in local.
- Topics: their own lives, universe news, players they know (gossip), real
  EVE culture (slang, WTB/WTS, recruitment).
- Recruitment ads work for real: bot corps recruit; players recruit bots
  into their corp (corp member cap, a slow trickle); corp-less bots apply to
  players. Corp-less bots are recruited first, otherwise a few from bot
  corps in the system. Bots in player corps are never taken. The brain
  decides when a switch is right from past interactions.
- WTB/WTS works for real: bots answer players' ads (contract or sell order
  at the player's station), post their own, and trade with each other.
- Personalities change slowly from what happens. Losses make a bot
  cautious **or** more cunning and prepared, never a caution loop.

## Bots that know you

- Memory: personal history with each player (chats, deals, fights, help,
  betrayals), gossip that spreads to corp-mates and friends (less
  reliable), public reputation. Big things are remembered forever; small
  talk fades.
- On their own, bots may seek a player out (help, deals, invites,
  warnings), hold grudges (hunt, gank where legal, trash-talk, bounties),
  offer paid work, and ask for help.
- Commands integrate with relationships: friends obey readily even outside
  corp/alliance; enemies refuse; but a player's own corp-mates always follow
  that player's fleet orders (they grumble and their loyalty drops). Hiring
  goes through the brain: "quit your corp and join mine" works over a
  conversation until the bot agrees or its mind changes. What moves it:
  the relationship, its corporation's state, and offers (which must be
  kept).
- Behaviour shows personality: risk-taking, social (fleets vs solo),
  greed, loyalty. Loyalty in bot corps follows corp status and wealth; bots
  in a real player's corp are 95% loyal (the 5%: they may quit by their own
  choice if treated badly; never poached).

## Corporations and the universe

- Bot corps rise and fall; pilots move between them; politics (alliances
  form and split, betrayals, mergers); the CEO's personality shapes the
  corp and CEOs get replaced. A corp that goes broke or empty is absorbed
  by a bigger friendly corp: its pilots, every wallet division, its
  hangars (into the absorber's office at the same station, or its
  Corporation Deliveries there) and its structures move over, then the old
  CEO resigns alone and the game liquidates the corporation (closed,
  offices and alliance cleared). A corp whose hangars do not all move stays
  open and is tried again on the next pass.
- Careers change rarely: only after big events.
- Population: keep about 5,000; bots retire and rookies appear.
- Hours: each bot has a home timezone and keeps human hours, and more bots
  come online when players are online.
- Events nobody started: pirate incursions (pirate bot corps surge into a
  region), market shocks, big wars (scale left to the brain and politics),
  personal events (retire, return, rich, broke, career change).

## Following the story

In-game news channel, EVE mail to the players it touches, corp bulletins,
a dashboard timeline, and chat.

## Delivery

All at once.

## Built (2026-12-04)

- Server: `playerBotLifeRuntime` (traits, loyalty, relations, mood, quit,
  career, retire), `playerBotSocialRuntime` (life intents, ads, recruiting,
  WTB, work, grudges, `mayCommand`), `playerBotStoryRuntime` (log, news
  channel, mail, bulletins, incursions, shocks, wealth, absorption, CEO
  change, coalitions). Hooks: brain bridge (snapshot `lives` + `story`;
  commands `life`, `news`, `corp-politics`, `regard`, `join-corp`,
  `accept-work`), reaction loop (story tick, jobs), war economy (loss/win
  → life), corp help (loyalty), proactive engage (risk), miner defense
  (risk), fleet invites and orders (relations), online curve (time zones,
  player boost) and the director (off-hours pilots start nothing new),
  trade runs (market shocks), pirate downtime (incursions).
- Brain: `life.js` (life loop + headlines), prompts `lifePrompt`,
  `newsPrompt`, chat context (nature, mood, loyalty, feeling), tools
  `join_corp` and `accept_work`, corp politics in the corporation review,
  banter scaled by local and covering the news. No pause for gemma4.
- Dashboard: Story page.
- Model: one model for everything on the 24 GB TITAN RTX. Kept
  `mistral-small3.2` (24B, fits with room for context, good at JSON and
  chat); the 27B chat model in `.env` would swap with the decision model
  on a single 24 GB card. The LAN Ollama was not reachable from the build
  environment, so this was not benchmarked.

Not built (no game support found): bounties, player-to-player private
convo invitations from bots (they use local or EVE mail).

