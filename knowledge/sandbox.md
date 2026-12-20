# Sandboxes and code execution

Every sandbox is a fresh, isolated Linux machine from E2B (e2b.dev). It has no internet access, has a time limit, and is deleted when the run ends. API keys stay on Fablet's server and are never passed into it.

**Run code yourself:** `POST /api/sandbox` with `{"language": "python" | "bash", "code": "..."}`. The response is a stream of events: `sandbox` (`started`, then `stopped`), `output` with `stdout`, `stderr`, `exit_code` and `ms`, then `done` with a `run_id`, or `error`. The website demo allows 20 seconds per run.

**Let agents run code:** give an agent the built-in `run_code` tool in `POST /api/agent` (or switch it on in “Build an agent”). The first call starts a sandbox for that run; files written there stay available until the run ends, then the sandbox is deleted. With approval steps on, every `run_code` call waits for your approval.

`GET /api/sandbox` tells you whether sandboxes are set up. The server needs the `E2B_API_KEY` secret.
