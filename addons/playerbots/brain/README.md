# Playerbots brain

A language model that gives the playerbots a voice and a player's judgment,
running outside the EveJS server. The `playerbots-brain` container (part of the
playerbots add-on) talks to an Ollama model (on this machine or another one),
any OpenAI-compatible chat API, or the Claude API.

## What it does

- **Chat, always.** A bot that is attacked or interrupted calls for help in
  local and corp chat and talks back to the attacker. Hunters announce
  intruders in claimed space. Bots answer players who talk in local (one reply
  per system every 30 s) and hold conversations in Local where players can
  hear: a line at a time, each written after reading the last, by any pilot in
  sight there; a player who speaks joins in. Every line knows the pilot's ship,
  fit, hold, job, money, place and grid. Pilots out of sight (on paper) write
  no lines. The model writes every line for that bot.
- **Memory.** Bots remember what players asked to be called ("call me Luna"),
  what happened to them (a diary), their talks with each pilot and player,
  their own last lines, and what they said about players. Older memories are
  summed up by the brain, never dropped.
- **Corporation guides.** Every corporation has a system prompt: the rules its
  leadership writes (`/bots corp voice set ...` or the dashboard's
  Corporations page) and lessons the brain learns for it on its own from its
  losses, kills, fights and sightings (every 30 minutes, two corporations at a
  time). Chat lines, banter and fleet calls in danger follow it.
- **Decisions.** For bots within 3 jumps of a player the model picks the next
  job (mining, industry, trade, planetary, combat). Every 15 minutes it sets
  each bot corporation's priorities (dashboard priorities still win). Armed
  corpmates engage an attacker. The server's own rules decide whenever the
  brain is slow, paused or off.
- **Light on the server.** The server queues small JSON events and posts them
  once a second; it never waits for the brain to do game work.
- **Quiet when the GPU is busy.** When a model named in `BRAIN_PAUSE_WHEN_LOADED`
  (gemma4 by default) is loaded on the Ollama server, the brain stops sending
  work. One bot in each system with players says the brain is offline, bots
  use short built-in lines, and they say so again when it is back.

## Setup: pick a model server

Turn the brain on in `.env` next to `compose.yaml`:

```
EVEJS_PLAYER_BOTS_BRAIN_URL=http://playerbots-brain:26010
```

Then open the dashboard's **Brain** page, **Model server**, and choose:

- **Local Ollama container**: runs Ollama in this compose project. Add one
  line to `.env` and rebuild: `COMPOSE_PROFILES=local-brain` (CPU only) or
  `COMPOSE_PROFILES=local-brain-gpu` (an NVIDIA GPU; needs Docker Desktop GPU
  support or the NVIDIA container toolkit). The brain pulls missing models
  into the `playerbots-ollama` volume on first use.
- **Remote Ollama**: an Ollama (`http://<host>:11434`) or Open WebUI
  (`http://<host>:3000/ollama`, with an Open WebUI API key: Settings,
  Account, API Keys; an admin turns keys on under Admin Settings, General) on
  another machine. Nothing is pulled there.
- **OpenAI-compatible API**: OpenAI, or any server with its chat API (vLLM,
  LM Studio, llama.cpp server, OpenRouter...). Give its address (empty for
  OpenAI's own) and API key, then **Test connection** and pick a model.
- **Claude API**: Anthropic's API with your API key. The brain starts with
  the fastest Claude model so chat lines arrive in time.

API keys stay in your `.env` or the brain's own volume; they are never part
of the add-on, never sent back to the dashboard, and only sent to the address
they were saved with.

**Test connection** lists the server's models; pick the decision and chat
models and **Save**. Changes apply at once, without a restart. They are kept in
the brain's own volume (`brain-settings.json`); the API key is never shown
again. The `.env` values below are only the starting point before anything is
saved there (a `BRAIN_OLLAMA_URL` other than the local container starts in
remote mode).

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `BRAIN_PROVIDER` | `ollama` | Where words come from: `ollama`, `openai` (any OpenAI-compatible chat API) or `anthropic` (the Claude API) |
| `BRAIN_API_URL` | empty | OpenAI-compatible or Claude API address; empty uses the provider's own (`https://api.openai.com/v1`, `https://api.anthropic.com`) |
| `BRAIN_API_KEY` | empty | The OpenAI or Claude API key (falls back to `BRAIN_OLLAMA_API_KEY`). Kept in your `.env` or the brain's volume, never in the add-on |
| `BRAIN_GUIDE_MS` | `1800000` | How often the brain grows corporation guides (two corporations at a time) |
| `BRAIN_OLLAMA_URL` | empty | Remote Ollama (or Open WebUI `/ollama`) address; empty starts with the local container |
| `BRAIN_OLLAMA_API_KEY` | empty | Open WebUI API key, when going through Open WebUI |
| `BRAIN_MODEL` | `qwen2.5:14b` | Decisions: job picks, corp strategy, personalities |
| `BRAIN_CHAT_MODEL` | `BRAIN_MODEL` | A second candidate; the brain still runs only one model (see below) |
| `BRAIN_JOB_DECISION_MS` | `180000` | How often job picks run for bots near players |
| `BRAIN_MEMORY_FILE` | `/data/brain-memory.json` | Grudges, conversations, personalities and corp intel (volume `playerbots-brain-memory`) |
| `BRAIN_BLOCKLIST_FILE` | empty | Extra patterns, one per line, for the line filter |
| `BRAIN_KEEP_ALIVE` | `10m` | How long the model stays in VRAM after the last request |
| `BRAIN_PAUSE_WHEN_LOADED` | (empty) | Comma list of models that make the bots go quiet when loaded (`gemma4` is ignored: the old default) |
| `BRAIN_LINE_TIMEOUT_MS` | `8000` | Longest the brain waits for one chat line |

The brain runs **one model** for chat and decisions, so the GPU never swaps between two. With a separate chat model set, it starts with the smaller of the two (by size on disk, nothing is loaded to compare) and switches only when **Test connection** measures the other one as faster. To pick one yourself, set the same model for both.
| `BRAIN_CONCURRENCY` | `2` | Chat lines written at once |
| `BRAIN_SETTINGS_FILE` | `/data/brain-settings.json` | The dashboard's saved choices (they win over `.env`) |
| `COMPOSE_PROFILES` | empty | `local-brain` or `local-brain-gpu` starts the local Ollama container |
| `EVEJS_PLAYER_BOTS_BRAIN_REPLY_WAIT_MS` | `10000` | How long a bot named in local waits for a written answer |
| `EVEJS_PLAYER_BOTS_BRAIN_URL` | empty | Where the server finds the brain (`http://playerbots-brain:26010`); empty turns it off |
| `EVEJS_PLAYER_BOTS_BRAIN_CHAT_WAIT_MS` | `9000` | How long a bot waits for a written line before a built-in one |

GPU use on a Titan RTX with qwen2.5:14b: about 9 GB of VRAM while active and
roughly 5 to 10 % of the GPU's time with one player online. A 27B chat model
next to a 14B decision model (about 17 GB + 9 GB) does not fit in 24 GB, so
Ollama swaps them: the first line after a decision batch can take several
seconds, and a line that misses the wait uses a built-in one. Job decisions
are batched every 3 minutes to keep swaps rare.

The dashboard's Brain page picks the model server, shows status, recent lines
and decisions, the worst grudges, and pauses the brain.
