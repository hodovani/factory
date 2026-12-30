Build the fleet view: one live screen in my terminal that shows the whole fleet. Follow `specs/001-fleet/spec.md`. If it conflicts with this text, the spec wins.
Build it yourself. Do not read or copy `example/finished-fleet/`.

## The design

The picture is shortened: the real view lists all agents, questions and pull requests that it counts.

```text
┌─ Fleet · my-app ─────────────────────────────────────────────────────────────────────────────┐
│ cpu ██░░░░  31% 16 cores  ram ████░░ 39.7/64.0 GB  disk 740/950 GB 78%                       │
│ ─ HEALTH ────────────────────────────── 0 crashed · 1 stalled · watchdog on · checked 6s ago │
│ claude · 5h 24% (Mon 16:32) · week 41% (Fri 01:52)                                           │
│                                                                                              │
│ ─ ⚓ FLEET ─────────────────────────────── 2 active · 2 need you · 1 of 9 tasks done · 14:32 │
│ ◆ 002-rate-limit · Limit requests per API key · 1/9 tasks                                    │
│ └ ⠋ lead       claude  rate-limit  #12 • CI 5/7  wait 2m                                     │
│   ? t003       claude  T003        ███░░░░░ 40%  asks you 4m                                 │
│   ! t004       claude  T004        #13 ✗ CI 6/7, 1 failed  ██████░░ 80%  needs you 3m        │
│   ⠋ t002       codex   T002        #14 • CI 4/7  █████░░░ 60%  test 6m                       │
│   ~ t008       muse    T008        ██░░░░░░ 20%  stalled 17m                                 │
│                                                                                              │
│ ─ BACKLOG ───────────────────────────────────────────────────── 1 ready · 1 waiting · 1 held │
│ ready   T005 Show the limit in the docs                                                      │
│ held    T007 Mail customers · the user decides the date                                      │
│ waiting T006 Load test · waits for T002, T004                                                │
│                                                                                              │
│ ─ QUESTIONS Tab ──────────────────────────────── 1 open · 2 answered · 1 by the lead in 24 h │
│ ◇ Q2 · t003 · What happens when the counter store is down?                                   │
│     1 Let requests pass · recommended                                                        │
│     2 Refuse requests                                                                        │
│ ✓ Q1 · t002 · Name of the key · limit:<key>                                                  │
│                                                                                              │
│ ─ PULSE ───────────────────────────────────────────────────────────── latest from each agent │
│ ⠋ t002       › [test] counter resets after one minute                                        │
│                                                                                              │
│ ─ REVIEW / MERGE ───────────────────────────────── reviewers, and tasks that wait for review │
│ wait t003-reviewer  codex  reviews T003 · checks the header                                  │
│                                                                                              │
│ ─ CRON ─────────────────────────────────────────────────────── 2 scheduled · next in 11h 27m │
│ github Nightly load test   0 2 * * *   in 11h 27m   ✓ 12h ago                                │
│                                                                                              │
│ ─ ACTIVITY ────────────────────────────────────────────────────────────────── merged in 24 h │
│ ▃    ▃     ▃█▃  ▃▆▃    11 merged · peak 3/h                                                  │
│                                                                                              │
│ ─ OPEN PRS ────────────────────────────────────────────────────────────────────────── 3 open │
│ #13 ✗ CI 6/7, 1 failed   Return error 429                                                    │
│                                                                                              │
│ Tab answer a question · ↑↓ select · Enter open the agent · q quit                            │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Colors: section titles yellow and bold, lines and notes gray, agent names bold, branches green, numbers of pull requests blue, a problem red, what needs me yellow, the activity magenta. Use the 16 colors of the terminal, so that it fits my theme.

## Where the data comes from

| Section | Source |
|---|---|
| First line | `node:os` and `statfs`, every 5 seconds |
| HEALTH | The status rules and the watchdog. Usage of Codex: the last `rate_limits` in `~/.codex/sessions`. Name each limit by its `window_minutes`; `primary` can be the week and `secondary` can be null. Usage of Claude Code: build `bun fleet claude-status`, a status line command that saves `rate_limits` from its input in `.fleet/` (ignored by Git). Read the input with `for await (const part of process.stdin)` and test the command with a real pipe: `Bun.stdin.text()` ended without output on Windows. Ask me before you add it to my settings. Show "unknown" when there is none |
| FLEET, PULSE, REVIEW / MERGE | hc: `events.subscribe` gives a snapshot and then each change. Do not poll. Pulses come from the shared document |
| BACKLOG | `specs/*/tasks.md` |
| QUESTIONS | The shared document |
| CRON | `cron:` lines in `.github/workflows`, in UTC. Last runs from `gh run list` |
| ACTIVITY, OPEN PRS | `gh pr list`, every minute. Without `gh` or a GitHub remote, use the commits of the last 24 hours |

Facts about `events.subscribe`: after it, that connection answers no other call, so use a second one. A `doc` event has only the name and the version, so read the document again. A `turn` event has its own `state`: do not copy it over the state of the terminal. `terminal.list` with `all: true` also gives the finished agents.

Leave a section out when this project has no data for it.

## Build

- Keep three parts separate: collect the data, make lines from it (no input or output, so that tests are easy), and the live screen with the keys.
- `bun fleet view` is live. `bun fleet view --once` prints it one time as plain text with all lines, for agents. `bun fleet view --demo` uses made-up data.
- Tab goes through the questions. `1` to `4` answers, `t` types an answer. Enter on an agent runs `hc attach`, and `Ctrl+\` comes back to the view. Stop reading keys first and start it with `Bun.spawn` and `await child.exited`. Do not use `spawnSync`: on Windows it gave a blank screen without keys.
- Show `asks you` only for a question with `--only-user` or a question of the lead. Otherwise show `asks the lead`. Mark an answer of the lead with `· by the lead`.
- Every line has exactly the width of the window. Measure cells with `Bun.stringWidth`, not characters: emoji, Chinese text and `⚓` take two cells.
- When the window is small, shorten the longest section and show `+3 more`. If that is not enough, leave out whole sections, the least important first. The selected question and its options always stay visible.
- Draw only the lines that changed. Give the terminal back in a clean state on `q`, on `Ctrl+C` and after an error.
- When hc or GitHub worked before and stops, keep the last data, say so in red and try again.
- `bun fleet up` opens the view at the end, when it runs in a terminal of a person.

## Done when

- Tests pass for: line widths at 60x20, 106x40 and 200x90, a small window, the keys, and text from an agent with control characters.
- `bun fleet view --demo` looks like the design. Compare it section by section and show me `--demo --once`.
- With a real agent in hc, a new pulse shows in less than one second.
- I tried the live view in my own terminal: Tab, a number, Enter, `Ctrl+\` and `q`.
- The tasks of this prompt are ticked in `specs/001-fleet/tasks.md`.

Commit after my yes. Then ask me to merge `fleet-setup` into `main`, because each feature starts from there. The next step is `prompts/6-build-your-first-feature.md`.
