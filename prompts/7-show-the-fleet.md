Use the fleet skill to run a demo that shows what my fleet can do. It takes a small project, several different agents and me in front of the view.

## The project

A lunch picker in the folder `demo/`: one web page, without packages, that picks a place for the team lunch and remembers the last picks.
Keep it small. The show is the fleet, not the app.

## Prepare

1. Make the branch `demo-lunch`.
2. Find the agents that work on this computer and spread them over the roles in `fleet.config.json` and over the tasks, with a line `Agent: <name>` in the task: at least two different ones when I have them, for example one for T002 and another for T003, and a reviewer that is not the builder. Show me the plan. With only one agent, use it for all roles and say so.
3. Write a spec of at most eight requirements and grill me with three questions only. These limits win over the skills.
4. Write `tasks.md` with these tasks. Use the next free IDs in place of T001 to T006:

```markdown
- [ ] T001 Agree on the format of a place and of the history
- [ ] T002 [P] Pick a place, and not one of the last three (after T001)
- [ ] T003 [P] Draw the page (after T001)
- [ ] T004 [P] Write 40 made-up places (after T001)
- [ ] T005 Connect the parts and test them in the page (after T002, T003, T004)
- [ ] T006 Put the page online (held: only the user publishes)
```

5. Put these instructions into the tasks, so that each part of the fleet has something to show:
   - Every task: send a pulse at each step, with the progress.
   - T002: before you write code, ask me with `--only-user`: "What happens when all places were picked lately?" Options: "Pick the oldest one: there is always a lunch" and "Pick nothing: the page asks for new places".
   - T003: ask which title the page gets, with two options, without `--only-user`. The lead answers this one itself.
   - T004: write the places in four groups of ten, check each group for doubles, and send a pulse after each one. So there is time to stop this agent.
   - T005: the reviewer is a different agent than the builder.
6. After my yes, commit and start the fleet. I open `bun fleet view` in my own terminal.

## Guide me

Give me this list, with the real names, to follow in the view:

| Look at | What I see |
|---|---|
| FLEET | The builders of T002, T003 and T004 run at the same time, on different agents |
| QUESTIONS | One question for me. I press Tab and then a number |
| QUESTIONS, "by the lead" | The title of the page. I can change it |
| PULSE | What each agent does now |
| BACKLOG | T005 waits, and T006 is held |
| HEALTH | I stop the builder of T004 on purpose with `hc kill <repo>.t004`, while it works. The watchdog tells the lead, and the lead starts it again |
| REVIEW / MERGE | Another agent checks the work |

## At the end

Open the page with me. Then show me one table: each task, its agent, its time, its questions and what the review found.
Ask me if I want to keep `demo/` or remove it. To remove it, run `bun fleet down` first. Then show me the list of branches and worktrees of this demo, and delete them after my yes.
