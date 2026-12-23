# Overview

Fablet is one API that connects leading AI models to your own systems. You send a task to a single endpoint, Fablet calls the model you pick through OpenRouter, and you get the answer back as plain text or as JSON that has been checked against a schema you provide.

What works:

- **Any OpenRouter model.** OpenAI, Anthropic, Google Gemini and many more, picked per request.
- **Your own APIs as tools.** The site owner lists HTTP APIs in `tools.json`. The model can call them while it works, and every call is reported as a live event.
- **Answers from your documents, with sources.** Markdown files in the `knowledge` folder are searched for each question. The model answers from the best matching passages and the response lists the sources it used.
- **Live events.** With `stream: true` you receive each step as it happens: documents found, tool calls, tool results, then the answer word by word.
- **Multi-agent workflows.** An orchestrator, two research agents, a writer and a reviewer work on one goal together, live.
- **Your own agents.** Build agents and workflows with their own instructions, models and tools, with approval steps, memory and limits.
- **Sandboxes.** Run Python or Bash in a fresh, isolated machine with no internet access, deleted after each run. Agents can use it with the run_code tool.
- **Run timeline and evaluation.** Every run is recorded step by step and measured: time, tool calls, tokens, cost and review score.
- **Checked output.** Send a JSON Schema and Fablet returns JSON that is validated against it. If the first answer does not match, Fablet asks the model to fix it once, then reports whether the final result is valid.
- **Data extractor.** On the homepage, paste messy text such as an email, a receipt or a job post and get back JSON in a fixed shape, checked against its schema.
- **Ask Fablet.** A chat assistant on every page of the homepage. It answers questions about Fablet from these docs and lists the sources it used.
- **Web reader, batch runs and A/B tests.** Read any public web page and ask about it, run one instruction over up to five items at once, or score two sets of instructions against each other with a judge model.
- **Shareable runs.** Every run has its own page at `/run?id=<run_id>` that shows the task, every step and the result. Anyone with the link can open it until the run is deleted after 7 days.

The live demo on the homepage uses exactly the same endpoint as your apps, with stricter limits.
