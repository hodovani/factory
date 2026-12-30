# How the grilling went

A made-up example. These questions changed the [first draft](spec-before-grilling.md).

| Question | Answer | What changed |
|---|---|---|
| Who is a "client": a user, an IP address or an API key? | The API key | D-001, FR-001 |
| How many requests, in which time? | 100 per minute, one limit for all | FR-001 |
| The API runs on several servers. Do they share the count? | Yes, in Redis | D-002, FR-004 |
| What happens when Redis is down? | Let requests pass and log it | D-003, FR-005 |
| How does a client know when to try again? | The `Retry-After` header | FR-002 |
| How fast is "fast"? | At most 5 ms more for 99% of requests | FR-003 |

The fourth question matters most. Both answers are easy to build, and without it each agent picks one.
