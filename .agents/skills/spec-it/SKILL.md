---
name: spec-it
description: Write a short, testable spec before any code. Use when the user describes a feature, a product or a change that more than one agent will build, or says "write a spec".
---

# Write a spec

Write no code. A spec says what and why. The plan says how.

1. Read AGENTS.md and the code that the change touches. Look at `example/spec/` for the size and the tone.
2. If the goal is not clear, ask at most three questions, one at a time.
3. Make the next folder: `specs/001-short-name/`. Count up from the last one.
4. Copy `template.md` from this skill to `spec.md` in that folder and fill it in.
5. Give each requirement an ID (`FR-001`). One requirement is one behavior that a test can check. Use numbers: "in less than 1 second", not "fast".
6. Write `[OPEN]` and the question where the user did not decide. Do not guess.
7. Remove each requirement that the user did not ask for.

Keep it on one page. Show the user the spec and the open questions. Then continue with the `grill` skill. Do not wait to be asked.
