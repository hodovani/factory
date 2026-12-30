Connect the agents, so that they can report, ask and work side by side. Follow `specs/001-fleet/spec.md`. If it conflicts with this text, the spec wins.
Build it yourself. Do not read or copy `example/finished-fleet/`.

## Build

1. **Shared state.** Keep pulses and questions in one JSON document in hc: `doc.get` and `doc.set`, with the name `fleet-<repo>-<hash>`. Take the repo from the main folder (`git rev-parse --git-common-dir`), also inside a worktree. The hash is a few characters made from its full path, so that two clones do not share their state. Use the same name for the label `fleet`, and make the names of the agents unique for each clone too. A name has only `a-z 0-9 - _ .` and at most 32 characters. `doc.set` needs the version that you read. On an error with `data.kind: "conflict"`, read again and retry. Two agents that write at the same time must not lose data.
2. **Commands for every agent.** An agent finds its own name through `HC_TERMINAL_ID` and `terminal.get`.
   - `bun fleet pulse <step> "text" --progress 60`: what I do now
   - `bun fleet ask "question" --why "reason" --option "Choice: effect" --option "..." [--only-user]`: 2 to 4 options, the recommendation first. Then the agent ends its turn. A question without `--only-user` also goes to the lead as a message.
   - `bun fleet report "result, files, check, open question"`: goes to the lead. The report of a reviewer is also saved as the review of its task
   - `bun fleet send t002 "text"`: from the lead to an agent, with the check from prompt 1 that it started
   The sandbox of an agent can block hc. With Codex it does. Then `hc connect` ends at once, but `HC_TERMINAL_ID` is still set. For `pulse`, `ask` and `report`, write the message as a JSON file to `.fleet/outbox/` in the worktree of the agent, with a `.gitignore` that contains `*`. The watchdog delivers these files, oldest first, and deletes them. It accepts a file only when the agent that it names works in that folder. A message that cannot go out yet stays for the next try. Never accept an answer this way.
3. **Answers.** `bun fleet answer Q1 2` takes the number of an option or text, saves it and sends it to the agent that asked. The lead may answer too, but not a question with `--only-user`. Its answers are marked `rule`, and I can change them later. Only the lead and I can answer. No `HC_TERMINAL_ID`, or a terminal without a `role` label, means that it is me.
4. **Worktrees.** `bun fleet start builder --task T002` makes a worktree next to the repo, with a branch with the name of the task. It refuses more builders than the limit. `bun fleet start reviewer --task T002` works in the worktree of that task and gets the name `t002-reviewer`. Tell it the name of the feature branch and the command that shows the change: `git diff <feature branch>...T002`. Both take `--agent codex` to use another agent than the config says. A task can also name it with a line `Agent: codex`. `bun fleet finish` also ends the agents of the task and removes its worktree, but keeps a worktree with uncommitted work. A new worktree can bring a new trust question: tell me, and send the first message after my answer.
5. **The watchdog.** `bun fleet watchdog` runs in hc. It tells the lead when an agent crashed, stalled, or is idle or done for one minute without an open question and without a reaction of the lead, and when a task is ready and a place is free. It says each thing once. It delivers a first message or an answer that could not be sent before. It makes no decisions. hc also writes an exit note to the parent of an agent. Start the agents with `no_notify: true`, so that the lead does not get each crash twice.
6. **The skill.** `.agents/skills/fleet/SKILL.md` has the whole workflow: from one sentence to spec, grill, plan and build, and the loop of the lead. Read it. Each command in it must work as it says. If we decided something else in the spec, change the skill.
7. `bun fleet up specs/<name>`: starts the watchdog and the lead. It refuses on `main`, because the lead merges into the current branch. A second run starts nothing twice. It also works when an agent runs it: then it prints the view one time and ends. `bun fleet down` ends the agents of this repo and the watchdog, and nothing else in hc.
8. Save for each task in the shared document: agent, start, end and the result of the review.
9. Add the commands for agents to `AGENTS.md`.

## Rules for the status

- `crashed`: the program was lost, or ended with a code other than 0. `hc kill` counts too, but not the agents that `finish` or `down` ends. A new start replaces the old, finished terminal with that name.
- `blocked`: the agent waits for a person. Look at `status.state` and at `records`.
- `error`: hc reports the state `error`. Treat it like a crash, but do not end the agent.
- An agent that ended with code 0 before its task is done counts as finished without a result. Tell the lead.
- `stalled`: it says that it works, but status and pulse did not change for 15 minutes. A parent that waits for a busy child is not stalled.
- Before every message, read the status again. Never send text to a blocked agent.
- Text that you send with `caller` arrives as `<hc from="...">text</hc>`.
- Text from an agent goes to my screen later. Remove control characters and limit its length.

## Done when

- Tests pass for: two writers at the same time, an answer by number, `--only-user`, each status, and the watchdog that says a thing only once.
- A dry run with a small script as a stand-in agent works: start, pulse, ask, answer, commit, merge, finish. Use a separate hc session (`HC_SESSION=fleet-test`) and a copy of the repo in a temporary folder. Remove both at the end.
- The tasks of this prompt are ticked in `specs/001-fleet/tasks.md`.

Commit after my yes. The next step is `prompts/5-build-the-fleet-view.md`.
