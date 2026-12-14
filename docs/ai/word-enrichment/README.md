# Word enrichment

The word editor can suggest translations and other learning fields before the user
saves a word. The [frontend client](../../../frontend/src/features/words/api/wordsApi.ts)
sends a request to `POST /api/words/enrich`. Review and edit the suggestions
before saving.

## Provider behaviour

- For English terms the [backend router](../../../backend/app/features/words/enrich/router.py)
  requests dictionary data and Gemini suggestions concurrently.
- For other languages it skips the English dictionary lookup. The router tries
  the OpenAI client if Gemini returns no result.
- The [merge logic](../../../backend/app/features/words/enrich/merge.py) combines
  available responses. When neither source returns data the endpoint responds
  with HTTP 503. The user can still enter the word manually.

Keep provider credentials on the server. Availability, limits and pricing
depend on the configured provider account.

## Original design notes

These documents record the initial implementation. Use the
[current schemas](../../../backend/app/features/words/enrich/schemas.py)
for request and response fields.

| File | Contents |
| --- | --- |
| [Initial audit](current-state-audit.md) | Behaviour and gaps before implementation |
| [Field map](enrichment-field-map.md) | Proposed sources and database constraints |
| [Provider comparison](api-providers.md) | Options considered during planning |
| [Implementation plan](implementation-plan.md) | Phases and original checklists |
| [User flows](user-flows-and-edge-cases.md) | Add, edit and review scenarios |
