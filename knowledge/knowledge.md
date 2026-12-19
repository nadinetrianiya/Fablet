# Answers from your documents

Put Markdown files in the `knowledge` folder of the site and list them in `knowledge/index.json`:

```
[
  {"id": "pricing", "title": "Pricing", "file": "pricing.md"},
  {"id": "returns", "title": "Returns policy", "file": "returns.md"}
]
```

For each question, Fablet splits the files into passages, scores them against the question and gives the best matches to the model. The model is told to answer only from those passages and to cite them as [1], [2] and so on. The response includes the list of sources that were used.

Turn document search off for a request with `"docs": false`.

The documentation you are reading is itself stored this way, so you can ask the live demo questions about Fablet and see the sources it used.
