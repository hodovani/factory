# Rate limit

The first draft. Compare it with [spec.md](spec.md).

Some clients send too many requests and slow down the API for everyone.

## Requirements

- FR-001. Limit the number of requests per client.
- FR-002. Return an error when a client is over the limit.
- FR-003. It must be fast.
