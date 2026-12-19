# Quick start

1. **Add your OpenRouter key.** In Cloudflare, open your Pages project, then Settings, Variables and secrets. Add a Secret named `OPENROUTER_API_KEY` and a Text variable `DEFAULT_MODEL` with an OpenRouter model id such as `deepseek/deepseek-v4-flash`.
2. **Bind a KV namespace named `RATE`.** It stores rate limits so nobody can spend your credits by spamming the demo.
3. **Add an access token for your own apps.** Add a Secret named `FABLET_ACCESS_TOKEN` with a long random value. Apps send it as `Authorization: Bearer <token>`.
4. **Add your documents.** Put Markdown files in the `knowledge` folder and list them in `knowledge/index.json`.
5. **Add your APIs.** Describe each API in `tools.json`.
6. **Redeploy.** New settings take effect on the next deployment.

Then send your first task:

```
curl https://fablet.run/api/ask \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"How do I call Fablet from my app?","docs":true}'
```
