# Tasks for the rate limit

- [ ] T001 Agree on the limiter interface
- [ ] T002 [P] Count requests in Redis (after T001)
- [ ] T003 [P] Return status 429 (after T001)
- [ ] T004 Load test with two servers (after T002, T003)

## T001 Agree on the limiter interface

- Files: `src/limiter/types.ts`, `test/limiter/fake.ts`
- Do: define `check(key)` and its result, and a fake for the other tasks (FR-001).
- Check: `npm run typecheck`

## T002 Count requests in Redis

- Files: `src/limiter/redis.ts`, `test/limiter/redis.test.ts`
- Do: count per key and minute. Let the request pass after 50 ms without an answer (FR-001, FR-004, FR-005).
- Check: `npm test -- redis`

## T003 Return status 429

- Files: `src/middleware/rate-limit.ts`, `test/middleware/rate-limit.test.ts`
- Do: call the limiter and send the error with `Retry-After` (FR-002).
- Check: `npm test -- rate-limit`

## T004 Load test with two servers

- Files: `test/load/rate-limit.ts`
- Do: send 150 requests in one minute to two servers and measure the added time (FR-003, FR-004).
- Check: `npm run load -- rate-limit`
