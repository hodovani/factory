Build the task tracking of the fleet. Follow `specs/001-fleet/spec.md`. If it conflicts with this text, the spec wins.
Build it yourself. Do not read or copy `example/finished-fleet/`.

## The task file

Each spec has a `tasks.md`. One line is one task:

```markdown
- [x] T001 Agree on the data format
- [ ] T002 [P] Read the input (after T001)
- [ ] T003 [P] Write the report (after T001)
- [ ] T004 Send it to customers (held: the user decides)
```

- `[P]`: it can run next to others. Two such tasks never change the same file.
- `after`: the tasks that must be done first. `held`: a person stopped it, with the reason.
- An ID is unique in the whole repo. Below the list, each task has `Files`, `Do` and `Check` (one command).

## Build

1. `fleet/tasks.ts`: reads all `specs/*/tasks.md`. It refuses a double ID, and a task that waits for an unknown or later ID. The error names the line.
2. The backlog: each open task without an agent is `ready`, `waiting` (with the IDs that it waits for) or `held` (with the reason).
3. `bun fleet backlog`: prints it, ready tasks first.
4. `bun fleet track specs/<name>`: shows the GitHub issues that it would make, and creates nothing. With `--create` it makes one issue per task with the label `fleet`, and one tracking issue with a checklist. It skips issues that exist, so I can run it again. Use the `gh` command, so that we never handle a token.
5. `bun fleet finish T002`: works only when the branch `T002` is merged into the current branch. A new branch without commits also looks merged, so save the commit where the task started as a Git ref (`refs/fleet/base/T002`) before you make the worktree, and refuse when nothing was added. Do not save it with `git config`: agents that start at the same time collide on its lock. A squash merge does not count as merged. The command ticks the task, commits only `tasks.md` and closes the issue.
6. Check `.agents/skills/plan/SKILL.md`: it must describe the same format. Correct it if we decided something else.

Without GitHub, everything except `track --create` still works.

## Done when

- Tests pass for: the format, a double ID, a wrong `after`, the three backlog states, and `finish` on a branch that is not merged.
- You wrote `specs/001-fleet/tasks.md` for the work that is left (prompts 4 and 5), and `bun fleet backlog` shows it.
- `bun fleet track specs/001-fleet` shows the issues. Run `--create` only after my yes.

Commit after my yes. The next step is `prompts/4-connect-the-agents.md`.
