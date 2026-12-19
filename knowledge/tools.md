# Your APIs as tools

Tools are HTTP APIs the model may call while it works. The site owner lists them in `tools.json` at the root of the site, or in a Text variable `FABLET_TOOLS` that overrides the file.

Each tool has:

- `name`: letters, numbers and underscores, for example `get_order`.
- `description`: what it does, so the model knows when to use it.
- `method`: `GET` or `POST`.
- `url`: the address to call. Use `{name}` placeholders for parameters and `{origin}` for your own site.
- `parameters`: a JSON Schema for the inputs.
- `auth_env` (optional): the name of a Cloudflare Secret. Its value is sent as `Authorization: Bearer ...`, so keys never appear in the file.

For `GET`, parameters fill the placeholders in the URL. For `POST`, the parameters are sent as the JSON body.

The model can call at most three rounds of tools per task, each call times out after 8 seconds, and only URLs listed in the configuration can be called. Every call and result is reported as a live event.

The demo includes one tool, `fablet_status`, which calls this site's own `/api/status` endpoint and returns the models that are switched on, the number of documents and the server time.
