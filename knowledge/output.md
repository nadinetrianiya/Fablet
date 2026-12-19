# Checked output

Send a JSON Schema in `schema` and Fablet returns JSON instead of prose:

```
{
  "prompt": "Summarise this ticket: the parcel arrived late and the box was damaged.",
  "schema": {
    "type": "object",
    "properties": {
      "summary": {"type": "string"},
      "priority": {"type": "string", "enum": ["low", "medium", "high"]},
      "tags": {"type": "array", "items": {"type": "string"}}
    },
    "required": ["summary", "priority", "tags"]
  }
}
```

Fablet checks the answer against the schema. Supported keywords: `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum` and `maximum`. If the answer does not match, Fablet sends the errors back to the model and asks it to fix them once. The response always says whether the final result is `valid`, and lists any remaining `errors`, so your code never has to trust an unchecked result.
