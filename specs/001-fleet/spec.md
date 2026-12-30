# Fleet for the factory repo

The maintainer needs one terminal screen to see which Codex agents are working, which tasks are waiting, and which questions need a person. The fleet runs in this Bun and TypeScript repo and keeps working locally when GitHub is unavailable.

## Requirements

- FR-001. Read tasks from `specs/*/tasks.md`. Reject IDs that repeat anywhere in the repo and unknown or later dependencies with the line number.
- FR-002. List unassigned open tasks as ready, waiting with dependency IDs, or held with a reason. List ready tasks first.
- FR-003. Finish a task only if its branch tip differs from its saved base and is an ancestor of the current branch. Record completion in a commit that changes only its task file.
- FR-004. Track tasks only in local `tasks.md` files. Omit the `track` command and GitHub issue actions from task completion. Task tracking works without GitHub. (D-004)
- FR-005. Let the lead merge task branches into the feature branch after review and checks pass. Only a person merges the feature branch into main. (D-002)
- FR-006. Let the lead answer questions within the approved spec. Route changes to scope, requirements, permissions, or cost and all `--only-user` questions to the maintainer. (D-003)
- FR-007. Save answers with their source and deliver them to the agent that asked. Queue delivery while Herdr Core reports a blocked terminal. A person can attach to resolve a terminal dialog.
- FR-008. Run each builder in its task worktree. Allow at most three builders at once. A builder occupies a slot from launch until its terminal exits or the fleet ends it. (D-005)
- FR-009. Keep pulses, questions, and task review results separate for each clone. Preserve concurrent changes and queue permitted messages when a Codex sandbox blocks Herdr Core.
- FR-010. Report a crash, error, stall, idle task without a response, or available builder slot once per occurrence. Treat 15 minutes without progress as a stall, except while a parent waits for a busy child.
- FR-011. Start one lead and watchdog per clone. Refuse startup on main and stop only this clone's fleet on shutdown.
- FR-012. Show system metrics, Health, Fleet, Backlog, Questions, Pulse, Review/Merge, Cron, Activity, and Open PRs when their sources supply data. Hide Cron until a scheduled workflow exists. Show unknown usage when no usage reading is available. Use local commits for Activity when GitHub is unavailable. (D-006)
- FR-013. Show a new pulse within one second of publication. Preserve the selected question on resize and label stale data when a source disconnects.
- FR-014. Let a person answer questions and attach to an agent from the live view. Restore the terminal on exit or error. Provide plain-text and demo output.

## Out of scope

A web dashboard, custom CI or scheduled workflows, automatic merges into main, and roles that require extra coding agents.

## Decisions

- D-001. Use Codex for all four roles. The reviewer and critic use its read-only sandbox. This matches the installed fleet setup.
- D-002. The lead merges reviewed task branches after checks pass. A person merges into main. This keeps task integration moving and preserves control of main. Per-task approval by a person is not required.
- D-003. The lead answers within the approved spec. The maintainer decides changes to scope, requirements, permissions, or cost and answers `--only-user` questions. This keeps routine decisions moving. Requiring a person for every answer would pause routine work.
- D-004. Keep tasks in local files. One task source works offline and needs no issue synchronization. GitHub issue mirroring is out of scope.
- D-005. Allow three concurrent builders, as in the current config. Two or fewer would leave less room for independent tasks.
- D-006. Use the full view where data exists. The repo has no scheduled workflows, so Cron starts hidden. A fixed subset would hide available information.

## Open

Nothing.

## Done when

- `bun run --cwd fleet check` passes the task format, backlog, and merge checks. A task branch with no commits beyond its base cannot be finished.
- A separate Herdr Core session completes a stand-in task from start to finish, including an answer and a review report.
- The view passes the width, key, and control-character tests. A real pulse appears within one second, and the maintainer checks the live keys.
