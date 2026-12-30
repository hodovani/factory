---
name: plan
description: Split a grilled spec into tasks that several agents can build at the same time, and make GitHub issues for them. Use after the grill skill, or when the user asks for a plan or tasks.
---

# Plan the tasks

1. Read the spec. If an `[OPEN]` changes the code, stop and use the `grill` skill first.
2. Split the work into 3 to 8 tasks. One agent can do one task in one session, and one command can check it.
3. Put shared names, types and formats into the first task. The other tasks wait for it.
4. Give each file to one task only. If two tasks need the same file, let one wait for the other, or join them.
5. Write `specs/<name>/tasks.md`. Start with one line per task, exactly in this form. `[P]` means that it can run next to others. Add `(held: reason)` to a task that a person stopped:

```markdown
- [ ] T001 Agree on the data format
- [ ] T002 [P] Read the input (after T001)
- [ ] T003 [P] Write the report (after T001)
- [ ] T004 Connect the parts (after T002, T003)
```

6. Below the list, write a section per task: `Files`, `Do` with the FR numbers, and `Check` with one command.
7. Check that each FR is in at least one task. Continue the task numbers from the last spec: an ID is unique in the repo.
8. If `bun fleet track` exists, run `bun fleet track specs/<name>`. It checks the file and shows the issues. It creates nothing.
9. Show the user the result and ask one question: "Shall I start the fleet?" After a yes, commit the spec and the tasks. If this project uses GitHub issues, run the command again with `--create`. Then run `bun fleet up specs/<name>`, and tell the user to open `bun fleet view`.
