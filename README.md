# Fablet

**One API for AI on your own systems.** Live at **[fablet.run](https://fablet.run)** · Docs at **[fablet.run/docs](https://fablet.run/docs)**

Fablet connects AI models (through OpenRouter) to your own APIs and documents. You send a task through one API, follow every step live, and get back an answer in the shape you asked for. Everything on the website is a real, working feature. It runs live against the same server code in this repository.

## What it does

| Feature | Endpoint | What happens |
|---|---|---|
| Ask a model | `POST /api/ask` | Streams an answer from the chosen model, with document search, tool calls and optional JSON-schema checking |
| Multi-agent workflow | `POST /api/workflow` | Orchestrator plans → two research agents work in parallel → writer streams the result → reviewer scores it |
| Your own agents | `POST /api/agent` | 1 to 4 agents you define (instructions, model, tools), with approval steps, memory and time/token limits |
| Sandboxes | `POST /api/sandbox` | Runs Python or Bash in a fresh, isolated machine (E2B) with no internet access, deleted after each run |
| Run timeline | `GET /api/runs?ids=` | Step-by-step record of a run: searches, tool calls, results, output, timing, tokens, cost and score |
| Memory | `GET / DELETE /api/memory?id=` | Short notes that carry over between tasks, per private memory id |
| Status | `GET /api/status` | Models, document count, tools and server time |

All streaming endpoints use Server-Sent Events. See [fablet.run/docs](https://fablet.run/docs) for request bodies and event types.

## How it is built

- **Static site:** `index.html` (single page, no build step), plus `docs.html`, `privacy.html`, `terms.html` and `404.html`.
- **Server:** Cloudflare Pages Functions in `functions/api/*.js`, with shared code in `functions/_lib/`:
  - `llm.js`: OpenRouter calls, streaming and tool-call assembly
  - `knowledge.js`: keyword search over the Markdown files in `knowledge/`
  - `tools.js`: HTTP tools defined in `tools.json`
  - `schema.js`: JSON-schema validation with one retry
  - `runs.js`: run records for the timeline and evaluation
  - `memory.js`: memory notes
  - `sandbox.js`: E2B sandboxes over the Connect protocol
  - `util.js`: JSON helpers and rate limits
- **Storage:** one Cloudflare KV namespace bound as `RATE` (rate limits, run records for 7 days, memory notes for 30 days, paused approvals for 1 hour).
- **Docs:** the Markdown files in `knowledge/` are both what the agents search and what `/docs` shows.

## Setup (Cloudflare Pages)

1. Connect this repository to Cloudflare Pages (no build command, output directory `/`).
2. Bind a KV namespace as **`RATE`**.
3. Add variables:

| Name | Type | Required | Purpose |
|---|---|---|---|
| `OPENROUTER_API_KEY` | Secret | yes | Model calls through OpenRouter |
| `DEFAULT_MODEL` | Text | yes | For example `deepseek/deepseek-v4-flash` |
| `ALLOWED_MODELS` | Text | no | Comma-separated list of models to switch on |
| `E2B_API_KEY` | Secret | for sandboxes | Sandboxes and the `run_code` tool |
| `FABLET_ACCESS_TOKEN` | Secret | for apps | Bearer token for calling the API from your own apps |
| `SITE_URL` | Text | no | For example `https://fablet.run` |
| `DEMO_PER_HOUR`, `DEMO_FLOW_PER_HOUR`, `DEMO_AGENT_PER_HOUR`, `DEMO_SANDBOX_PER_HOUR` (and `_PER_DAY`) | Text | no | Limits for the public demo |

API keys live only in Cloudflare Secrets. They are never sent to the browser or into a sandbox.

## Calling it from your app

```bash
curl -N https://fablet.run/api/ask \
  -H "Authorization: Bearer $FABLET_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"Which models are switched on?","stream":true}'
```

## Links

- Website: https://fablet.run
- Docs: https://fablet.run/docs
- X: https://x.com/fabletrun
- Privacy: https://fablet.run/privacy · Terms: https://fablet.run/terms
