# Models and OpenRouter

Every model is reached through OpenRouter, using the site owner's OpenRouter key. The key is stored as a Cloudflare secret and is never sent to the browser.

- `DEFAULT_MODEL` is used when a request does not name a model.
- `ALLOWED_MODELS` is an optional comma-separated list of model ids that requests may choose from. Requests for any other model are refused.
- To see the models that are switched on, send `GET /api/ask` or `GET /api/status`.

Give your OpenRouter key a credit limit in the OpenRouter dashboard. That caps what can ever be spent, even if a limit elsewhere fails.
