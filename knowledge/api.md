# The API

**Endpoint:** `POST https://fablet.run/api/ask`

**Authentication:** your own apps send `Authorization: Bearer <FABLET_ACCESS_TOKEN>`. Requests without a valid token are only accepted from the Fablet website itself, with demo limits.

**Request body (JSON):**

- `prompt` (string, required): the task or question. Up to 8000 characters for apps, 2000 for the demo.
- `model` (string): an allowed OpenRouter model id. Defaults to `DEFAULT_MODEL`.
- `system` (string, apps only): standing instructions for the model.
- `docs` (boolean, default true): search the knowledge files and answer with sources.
- `tools` (boolean, default true): let the model call the APIs in `tools.json`.
- `schema` (object): a JSON Schema. The answer is returned as JSON and validated against it.
- `stream` (boolean): return live events instead of one JSON response.

**Response (JSON):**

`{"answer": "...", "data": {...}, "valid": true, "errors": [], "sources": [...], "steps": [...], "model": "...", "usage": {...}}`

`data`, `valid` and `errors` are only present when you send a `schema`.

**Live events (`stream: true`):** the response is `text/event-stream`. Events arrive in this order:

- `step` with `{"type": "docs", "sources": [...]}` when documents were found
- `step` with `{"type": "tool_call", "name": "...", "args": {...}}` for each tool call
- `step` with `{"type": "tool_result", "name": "...", "ok": true}` when the tool replies
- `delta` with `{"text": "..."}` for each piece of the answer
- `result` with `{"data": ..., "valid": true, "errors": []}` when a schema was sent
- `done` with `{"model": "...", "usage": {...}, "sources": [...]}`
- `error` with `{"error": "..."}` if something fails

**Limits:** the demo allows a few questions per visitor per hour and a total per day. Apps with a token get higher limits. Errors come back as `{"error": "..."}` with a matching HTTP status.

**Workflows:** `POST /api/workflow` runs the built-in multi-agent workflow. See Multi-agent workflows.

**Runs:** every response includes a `run_id`. `GET /api/runs?ids=<id>` returns the recorded timeline and measurements. See Run timeline and evaluation.

**Your own agents:** `POST /api/agent` runs agents and workflows you define, with approvals, memory and limits. See Your own agents and workflows.

**Sandboxes:** `POST /api/sandbox` runs Python or Bash in a fresh isolated machine. Agents can use the built-in `run_code` tool. See Sandboxes and code execution.
