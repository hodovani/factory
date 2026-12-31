# Fleet task list

- [x] T001 Build local task tracking
- [x] T002 Define clone identity and shared state (after T001)
- [x] T003 Add pulse, question, answer, and report commands (after T002)
- [x] T004 Add task worktrees and the builder limit (after T003)
- [x] T005 Add the watchdog and fleet startup and shutdown (after T004)
- [ ] T006 [P] Collect live view data (after T005)
- [ ] T007 [P] Format fleet data for the terminal (after T005)
- [ ] T008 Connect the live view and verify the fleet workflow (after T006, T007)

## T001 Build local task tracking

- Files: `fleet/tasks.ts`, `fleet/tasks.test.ts`, `fleet/cli.ts`, `.agents/skills/plan/SKILL.md`.
- Do: Read, validate, and list tasks. Record completion after the task branch merges. Keep all task tracking local (FR-001–FR-004).
- Check: `bun run --cwd fleet check`

## T002 Define clone identity and shared state

- Files: `fleet/state.ts`, `fleet/state.test.ts`.
- Do: Identify each clone from its common Git directory. Define state for pulses, questions, assignments, and reviews. Retry conflicting updates (FR-008–FR-011).
- Check: `bun run --cwd fleet check`

## T003 Add pulse, question, answer, and report commands

- Files: `fleet/messages.ts`, `fleet/messages.test.ts`, `fleet/cli.ts`.
- Do: Enforce who can answer, check for blocked terminals, record answers and reviews, and queue eligible messages from sandboxed agents (FR-006, FR-007, FR-009).
- Check: `bun run --cwd fleet check`

## T004 Add task worktrees and the builder limit

- Files: `fleet/worktrees.ts`, `fleet/worktrees.test.ts`, `fleet/cli.ts`, `fleet/tasks.ts`.
- Do: Save task bases before worktree creation. Start builders and reviewers in the task worktree. Respect the limit of three and exclude active assignments from backlog. Finish only after review, checks, and merge (FR-002, FR-003, FR-005, FR-008).
- Check: `bun run --cwd fleet check`

## T005 Add the watchdog and fleet startup and shutdown

- Files: `fleet/watchdog.ts`, `fleet/watchdog.test.ts`, `fleet/cli.ts`, `AGENTS.md`, `.agents/skills/fleet/SKILL.md`.
- Do: Deliver queued messages, report status changes once, start one fleet per clone, and stop only that clone's fleet. Document the commands and run the stand-in workflow in a separate session (FR-007, FR-009–FR-011).
- Check: `bun run --cwd fleet check`

## T006 Collect live view data

- Files: `fleet/view-data.ts`, `fleet/view-data.test.ts`.
- Do: Read Herdr Core events and local task files. Collect system metrics and available GitHub data. Keep the last reading and mark stale sources after a disconnect (FR-012, FR-013).
- Check: `bun run --cwd fleet check`

## T007 Format fleet data for the terminal

- Files: `fleet/view-format.ts`, `fleet/view-format.test.ts`.
- Do: Render sections and fit the terminal width. Keep the selected question visible. Remove control characters from agent text (FR-012, FR-013).
- Check: `bun run --cwd fleet check`

## T008 Connect the live view and verify the fleet workflow

- Files: `fleet/view.ts`, `fleet/view.test.ts`, `fleet/cli.ts`.
- Do: Add the live keys, attach, plain output, and demo mode. Restore the terminal on exit. Verify a real pulse in under one second and check the keys with the maintainer (FR-012–FR-014).
- Check: `bun run --cwd fleet check`
