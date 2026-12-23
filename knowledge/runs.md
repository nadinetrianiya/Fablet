# Run timeline and evaluation

Every run is recorded: the live demo, `POST /api/ask`, `POST /api/workflow`, `POST /api/agent`, `POST /api/sandbox` and `POST /api/lab`. When a run ends, the `done` event (or the `error` event) includes a `run_id`. Non-streaming `/api/ask` responses include `run_id` too.

`GET /api/runs?ids=<id>,<id>` returns up to 20 of your runs. There is no way to list everyone's runs: a run can only be read with its own random id.

Each run record holds:

- **steps**: the timeline, each with `t` (milliseconds since the start), `type`, `label` and `detail`. Types include `input`, `search`, `tool`, `result`, `retry`, `plan`, `agent`, `review`, `approval`, `memory`, `limit`, `sandbox`, `done` and `error`.
- **metrics**: `tool_calls`, `tool_errors`, `retries`, `errors`, `tokens`, `prompt_tokens`, `completion_tokens`, `cost` (from OpenRouter, when it reports it) and `score` (the reviewer's 1–10 score, for workflow runs).
- **status** (`done` or `error`), `duration_ms`, `model`, the first 600 characters of the input and the first 4,000 characters of the output.

Records are kept for 7 days and then deleted automatically.

On the website, the Run timeline shows each step of your runs, and Evaluation scores them: completion, time, tool calls, errors, tokens and cost, and review score. You can put two runs side by side, for example the same prompt with two different models.
