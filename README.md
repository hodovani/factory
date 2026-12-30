# Software factory starter

Step-by-step prompts that make your coding agent build you a fleet: task tracking, agents that talk to each other, and a live view
in your terminal that shows who does what and who needs you. You paste them one by one. Your agent writes the code in your repo,
fitted to your project, so you own it and can change it.

It works with Claude Code, Codex, Muse Code and other terminal agents, on Windows, macOS and Linux.

```text
 ─ ⚓ FLEET ─────────────────── 2 active · 2 need you · 1 of 8 tasks done
 ◆ 002-rate-limit · Limit requests per API key · 1/8 tasks
 └ ⠋ lead       claude  rate-limit  #12 • CI 5/7  wait 2m
   ? t003       claude  T003        ███░░░░░ 40%  asks you 4m
   ⠋ t002       codex   T002        #14 • CI 4/7  █████░░░ 60%  test 6m

 ─ BACKLOG ───────────────────────────────── 1 ready · 1 waiting · 1 held
 ready   T005 Show the limit in the docs
 waiting T006 Load test · waits for T002, T004

 ─ QUESTIONS Tab ───────────────────────────────── 1 open · 2 answered
 ◇ Q2 · t003 · What happens when the counter store is down?
```

## Before you start

You need Git, [Bun](https://bun.sh) 1.3 or newer, a coding agent, and
[herdr-core](https://github.com/herdrdev/herdr-core), the program that keeps the agents running. Its command is `hc`.
The [GitHub CLI](https://cli.github.com) is optional. With it, tasks become issues and the view shows pull requests.

```sh
# macOS and Linux
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

```powershell
# Windows
powershell -c "irm https://releases.herdr.dev/core/install.ps1 | iex"
```

For a new project, click **Use this template** on GitHub. For a project that you already have, copy `prompts/` and `.agents/` into it,
and `.claude/` if you use Claude Code.

## The prompts

Start your agent in the repo. Paste a file, or say "follow prompts/1-set-up-herdr-core.md". Go on when its checks pass.

| # | Prompt | What your agent builds |
|---|---|---|
| 1 | [Set up herdr-core](prompts/1-set-up-herdr-core.md) | Background agents, and an agent for each role |
| 2 | [Spec and grill your fleet](prompts/2-spec-and-grill-your-fleet.md) | A spec with your decisions, and the rules in `AGENTS.md` |
| 3 | [Build task tracking](prompts/3-build-task-tracking.md) | Task files, a backlog and GitHub issues |
| 4 | [Connect the agents](prompts/4-connect-the-agents.md) | Pulses, questions, reports, worktrees and a watchdog |
| 5 | [Build the fleet view](prompts/5-build-the-fleet-view.md) | The live screen in your terminal |
| 6 | [Build your first feature](prompts/6-build-your-first-feature.md) | Real work. From here you type one sentence: "I want ..." |
| 7 | [Show the fleet](prompts/7-show-the-fleet.md) | A demo: different agents build a small app together, ask you a question and recover from a crash |

## After that

Say what you want: "I want people to export their data as CSV". The `fleet` skill does the rest: it writes the spec, grills you,
plans the tasks and asks one time if it may start. Then the agents build, and you answer their questions in `bun fleet view`.

## See where it goes

`example/finished-fleet/` is one finished result, to compare with yours. This shows it with made-up data:

```sh
bun example/finished-fleet/fleet view --demo
```

`example/spec/` shows a [spec](example/spec/spec.md) before and after grilling.

## The skills

`.agents/skills/` has `fleet`, which runs the whole workflow with `spec-it`, `grill` and `plan`, plus copies of [`humanizer`](https://github.com/blader/humanizer) and
[`asd-ste100`](https://github.com/danyuchn/asd-ste100-skill) under their own MIT licenses.

## Good to know

- hc is not a sandbox. An agent can do what your account can do.
- Each agent uses your own plan or API credit. The prompts limit the fleet to three builders.
- herdr-core is a preview (0.x), so its commands can change.

## License

[MIT](LICENSE). The copied skills keep their own license files.
