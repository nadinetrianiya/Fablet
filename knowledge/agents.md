# Your own agents and workflows

`POST /api/agent` runs agents you define yourself. On the website, the “Build an agent” section uses the same endpoint.

```json
{
  "prompt": "Is the API up, and which model is on?",
  "agents": [
    { "name": "Status checker", "instructions": "Check with fablet_status and report in two sentences.", "model": "optional model id", "tools": ["fablet_status"], "docs": true }
  ],
  "approval": true,
  "memory_id": "24 random hex characters",
  "limits": { "max_seconds": 60, "max_tokens": 2000 }
}
```

- **Custom agents.** Each agent has a name, instructions, a model from the allowed list, the tools it may use (from `tools.json`, plus the built-in `run_code` sandbox tool) and whether it searches the docs.
- **Custom workflows.** Send 2 to 4 agents. They run in order: each one gets the task and the previous agent's result. The last agent's answer is streamed back.
- **Approval steps.** With `"approval": true`, the run pauses before any tool call and sends an `approval` event with a `pending_id`, then a `paused` event. Continue with `{"resume": {"id": "<pending_id>", "approve": true}}` (or `false` to deny). A paused run waits for up to one hour.
- **Memory.** With a `memory_id`, the first agent sees short notes from earlier tasks, and a note of this task is saved afterwards. Notes are kept for 30 days. `GET /api/memory?id=` lists them and `DELETE /api/memory?id=` clears them.
- **Limits.** `max_seconds` and `max_tokens` stop the run when it reaches either one. The website demo allows up to 60 seconds and 3,000 tokens.

Events: `agent`, `step`, `delta`, `approval`, `paused`, `decision`, `memory`, `limit`, `done` (with `run_id`) and `error`. Every run appears in the Run timeline and Evaluation.
