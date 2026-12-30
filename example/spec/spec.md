# Rate limit

Some clients send too many requests and slow down the API for everyone. Each API key gets a fair share,
and a client that is over it learns when to try again.

## Requirements

- FR-001. Allow 100 requests per API key in each minute. (D-001)
- FR-002. Answer request 101 with status 429 and a `Retry-After` header in seconds.
- FR-003. Add at most 5 ms to 99% of requests.
- FR-004. All servers share one count. (D-002)
- FR-005. When Redis does not answer in 50 ms, let the request pass and write one log line per minute. (D-003)

## Out of scope

Different limits per customer, a page that shows the usage, blocking IP addresses.

## Decisions

- D-001. Count per API key. Reason: many users of one company share an IP address. Rejected: per IP address.
- D-002. Keep the count in Redis. Reason: the API runs on several servers and already uses Redis. Rejected: a count in each server.
- D-003. Let requests pass when Redis is down. Reason: a missing limit is better than an API that is down. Rejected: refusing all requests.

## Open

Nothing.

## Done when

- `npm test -- rate-limit` passes.
- A load test with 150 requests in one minute gets 100 answers and 50 errors with status 429.
