---
name: grill
description: Question a spec before anyone builds it. Use after a spec is written and before tasks are made, or when the user says "grill this". Asks one question at a time and writes each answer into the spec.
---

# Grill a spec

Find the gaps in a spec while they are cheap to fix. Write no code.

## Before you ask

1. Read the spec. If the repo can answer a question, read the repo and do not ask the user.
2. Get a second opinion from a new agent that sees only the spec. If `bun fleet` exists, use `bun fleet start critic "Read <path of the spec>"`, wait with `hc wait`, read its report with `hc read` and end it. If not, continue alone.
3. List the open decisions. Put first the ones that change other answers.

Check each area: who uses it, what is out of scope, what happens on failure, limits (size, time, cost),
security and private data, empty and first-run states, how we prove that it works.

## Ask

- Ask one question at a time and wait for the answer.
- Give one line of context and two or three options. Put your recommendation first and say why.
- If an answer is vague, ask for a number or an example.
- If an answer conflicts with an earlier decision, say so before you continue.
- Stop after 8 questions, or when no open decision would change the code. The user can stop at any time.

## Record

Write each answer into the spec immediately:

- Add it under `## Decisions` as `D-001`: the rule, the reason, and what you rejected.
- Change the requirements that it affects. Remove their `[OPEN]`.
- Move questions without an answer to `## Open`. Say what waits for each one.

## Close

Show the decisions in a table. Name the requirements that changed and what is still open.
If something open blocks the build, say so. Otherwise continue with the `plan` skill. Do not wait to be asked.
