Write a spec for the fleet of this project, and grill me on it. Write no code in this step. Do not read `example/finished-fleet/`.

## The goal

I want to run several agents on this project and see on one screen in my terminal who does what, what waits, and who needs me.
The parts are: task tracking (prompt 3), communication between the agents (prompt 4) and a fleet view (prompt 5).

## Do

1. Read these three prompts in `prompts/`. They say what we build. The spec says how it fits this project.
2. Look at the project: language, checks, branches, CI, GitHub issues, scheduled workflows. If the repo is empty, ask me what we build and which command will check it.
3. Follow `.agents/skills/spec-it/SKILL.md` and write `specs/001-fleet/spec.md`. Mark each thing that I did not decide with [OPEN].
4. Follow `.agents/skills/grill/SKILL.md`. Start the critic from prompt 1 for a second opinion. If it waits for me, tell me how to open it, or continue without it. Then ask me one question at a time, with a recommendation.

Make sure that we decide:

- Which questions the lead may answer itself, and which only I can answer.
- Who merges what. My default: the lead merges tasks into a feature branch, and a person merges to main.
- Whether tasks become GitHub issues, or stay in files only.
- Which sections of the view I need, and which data does not exist here.
- How many builders run at the same time.

5. Write `AGENTS.md` for this project: what we build, the commands that check it, what an agent must never do, and this rule: "When the user asks for a feature that needs more than one task, use the skill `fleet`. The user does not have to name it or its steps." Use the skill `asd-ste100`. Let `CLAUDE.md` and `GEMINI.md` only point to it with `@AGENTS.md`.

## Done when

- The spec has numbered requirements and decisions, and no [OPEN] that blocks prompt 3.
- You showed me the decisions in one table.

Commit after my yes. The next step is `prompts/3-build-task-tracking.md`.
