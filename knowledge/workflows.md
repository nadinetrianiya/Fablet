# Multi-agent workflows

`POST /api/workflow` runs a built-in team of five agents on one goal. Each agent is a real model call, and every step is streamed as a live event.

1. **Orchestrator.** Splits the goal into two focused research questions.
2. **Research agent** and **Analyst agent.** Each answers one question at the same time, from the documents and with any tools it needs, citing passages as [n].
3. **Writer.** Turns both findings into one result, streamed word by word, keeping the citations.
4. **Reviewer.** Checks the draft against the findings, says whether it is approved and gives it a score from 1 to 10.

Request body: `{"goal": "what you want", "model": "optional model id"}`. The goal can be up to 1000 characters.

Events: `agent` with `{"id", "status", "note", "output"}` for each agent as it works and finishes, `plan` with the two questions, `delta` with pieces of the writer's text, `review` with `{"ok", "score", "notes"}`, then `done` with the model, token usage and sources, or `error`.

A run makes about six model calls, so the website demo allows only a few runs per visitor per hour. Your own apps use the same access token as `/api/ask`.

To design your own agents and workflows, see Your own agents and workflows.
