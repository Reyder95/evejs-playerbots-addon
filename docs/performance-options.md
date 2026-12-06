# EveJS performance with thousands of bots: options

5 December 2026. Written from the live server's own records (perf log and CPU
profiles in `_local/playerbots-perf`).

## What "the client" means here

The EVE game client is CCP's program and can't be changed. Everything below
is about the EveJS server: the Node.js process that plays the universe for
the client. That's where the time goes.

## Where the time goes today

One Node.js process does everything on one thread: space simulation, chat,
corporations, the market, saving data and every playerbot. With 1,326 bots
online and no players:

- The event loop averaged 121 ms per turn, and in a busy minute it was late
  by over a second in 14 of 20 checks.
- Bot jobs that were due ran up to 47 minutes late (p95). That's why about
  1,100 bots sit "working" while docked: their next step is queued behind
  everyone else's.
- The heap held 10.6 GB of its 16.5 GB limit, and garbage collection used
  16 to 22% of the CPU.
- Deep copies of game data (`common/clone.js`) used 20 to 33% of the CPU.
  EveJS returns a full copy every time something reads a character, a
  corporation or a container, so the same data is copied thousands of times
  a minute and then thrown away.
- Each bot is a full fake player session. Chat, crimewatch and Local treat it
  like a connected client, so work that grows with "everyone in the system"
  grows with the bot count, and some of it grew with its square.

Today's build removed four of those costs (about 45% of the busiest minute
in the 19:24 profile). The rest of this note covers what comes after.

## The options, smallest first

**1. Keep fixing hot spots.** Read the hourly profiles and remove the top
cost each time, like today's fixes. It's cheap and safe, and each fix wins 5
to 15%. Returns shrink, because the structure stays the same. Effort: hours
per fix.

**2. Stop copying on read.** Give EveJS read-only views ("peek" reads that
return the stored object and promise not to change it) and use them
everywhere a caller only reads. Some exist already (`peekCharacterRecord`).
Expected gain: most of the 20 to 33% copy cost and much of the garbage
collection. The catch: it touches many base EveJS files. Done in the add-on,
each one becomes an overlay to carry through every EveJS update, so it's
best proposed upstream. Effort: 1 to 3 weeks.

**3. Bots out of sight become data.** A bot no player can see doesn't need a
session, a ship in a scene, Local membership or crimewatch timers. Part of
this exists (quiet travel, simulated stages), but most bots still log in as
sessions. A bot would take a session only when it enters a system with a
player in it, and otherwise move, mine, trade and fight as numbers. This is
the change that lets the roster grow: cost follows what players can see,
not how many bots exist. Effort: 3 to 6 weeks, mostly in the add-on.

**4. Take the bots off the game thread.** The director already plans in its
own process. Bot job steps, market planning and the brain bridge could run
in a worker too, sending the game only the actions to apply. The game thread
then serves players first and bots never make it late. Effort: 4 to 8
weeks. It works best after option 3, because session work can't leave the
game thread.

**5. Split the universe.** Run regions (or busy systems) in separate workers
or processes, with saved data in a real database instead of in-memory tables
written out to files. The live log already shows "database is locked" on
saves. This is how a server scales past one CPU core. Effort: months, and
it changes EveJS itself, so it needs the EveJS maintainers.

**6. Full redesign.** Rewrite the server in a compiled language (Rust, Go or
C#) around an entity system, keeping the EVE client protocol and every
feature. It would be the fastest end state, but EveJS has thousands of
services and every one would need rewriting and checking against the client
again. Expect years for a small team, with no working build until most of it
is done. I don't recommend it. Options 2 to 5 reach most of the same gain one
step at a time, and the server keeps working throughout.

## Recommendation

Do option 3 first (the add-on can do it alone, and it's the step that lets
the roster grow), then option 2 for the copy cost, then option 4. Leave
options 5 and 6 unless real players regularly number in the dozens.

In the meantime, 1,300 online bots is past what this machine keeps up with:
bot jobs ran late. As a guess, try "Max online" around 800 on the dashboard
and watch the lateness figure in the perf log, until option 3 is in.
