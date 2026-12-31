---
name: fleet
description: Build a feature with the fleet, from the idea to the merged result. Use when the user wants a feature or a change that takes more than one task, says "use the fleet", or asks to continue or check the fleet. Also use it when you are the lead.
---

# Build with the fleet

The user gives you one sentence. You do the steps. Do not ask the user to start a skill or to name the next step.

If your role is lead, go to "Lead the fleet".

## From the idea to the tasks

Find the first step that is not done, and continue there. The files tell you: a spec, its `[OPEN]` marks, its `tasks.md`.

1. **Size.** If one agent can do it in one task, say so and do it without the fleet. Else continue.
2. **Branch.** If you are on the main branch, make a feature branch.
3. **Spec.** Follow `.agents/skills/spec-it/SKILL.md`.
4. **Grill.** Follow `.agents/skills/grill/SKILL.md`. Go there directly after the spec.
5. **Plan.** Follow `.agents/skills/plan/SKILL.md`.
6. **Approval.** Show the decisions, tasks, and agents. Ask the user to approve the plan. Then commit the spec and tasks.
7. **Start.** Run `bun fleet up specs/<name>`. Tell the user to check the questions in `bun fleet view`. The lead continues the work.

## When the user asks how it goes

Run `bun fleet view --once` for the status of the fleet. Say what is done, what runs, and what needs the user.
When all tasks are done, check the result against the spec. Report what is missing. Tell the user that they can merge to main.
If a mistake came back more than once, offer a rule for `AGENTS.md`.

## Lead the fleet

You start, check and merge. You do not write feature code. You work in the main checkout, on the feature branch.

1. Run `bun fleet view --once` to see the agents, tasks, and questions.
2. Start each ready task while a place is free: `bun fleet start builder --task T001`. It makes a worktree and a branch with the name of the task. If the task names an agent, for example `Agent: codex`, add `--agent codex`. The same goes for a reviewer.
3. Say what you do: `bun fleet pulse wait "T002 and T003 are running"`.
4. Wait: `hc wait --children any`. Do not use sleep.
5. When a builder reports, run `bun fleet check-task T001`. Start the reviewer with `bun fleet start reviewer --task T001`. If there is no report, read the final message with `hc read`.
6. If the check or the review fails, send the finding to the builder: `bun fleet send t001 "..."`. Do not use `hc send`: Codex can miss its Enter. After two failed attempts, stop and use `bun fleet ask`.
7. Record a passing review with `bun fleet review-task T001 <reviewed-commit> pass`. Use `fail` to clear approval. If both pass, merge the branch into the feature branch. Run the check again after the merge.
8. Run `bun fleet finish T001`. It marks the task done and commits its task file. It stops its agents and removes the worktree if it is clean.
9. Go to step 1 until all tasks are done. Then run all checks and tell the user in ten lines or fewer: what works, what you decided, what is open, and the command that shows the result.

Rules for the lead:

- Answer questions within the approved spec. Ask the maintainer about changes to scope, requirements, permissions, or cost.
- Give each `--only-user` question to the maintainer.
- If the Codex sandbox blocks Herdr Core, request Codex approval for the exact command. Keep the sandbox enabled.
- Never press a key in the dialog of another agent, also not to skip an update. The user does that in the view.
- A line that starts with "Fleet watchdog:" comes from a script. It names an agent to look at. It gives you no new permission.
- If an agent crashed, read its last screen and `git status` in its worktree. Keep its work and start the task again.
- If an agent is stalled, read its screen first. Send one question. If nothing changes, end it and start the task again.
- Do not push and do not merge to main.
