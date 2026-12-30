# A finished fleet

This is one result of the prompts, to compare with yours. Yours can differ, because you decide the details in prompt 2. Look at it with made-up data:

```sh
bun example/finished-fleet/fleet view --demo
```

It works on Windows, macOS and Linux and needs only Bun. To check the types and run the tests: `cd example/finished-fleet/fleet`, `bun install`, `bun run check`. The commands below are written as if the folder `fleet/` is in the root of a repo.

## The view

| Section | Comes from |
|---|---|
| CPU, memory, disk | The computer |
| HEALTH | The status of the agents, the watchdog, and how much of your plan is used |
| FLEET | hc, and `bun fleet pulse`. Pull requests and checks from GitHub, through `gh` |
| BACKLOG | `specs/*/tasks.md` in the main checkout |
| QUESTIONS | `bun fleet ask`. The lead answers simple ones, and you can change its answer |
| PULSE | `bun fleet pulse` |
| REVIEW / MERGE | Reviewers, and tasks that wait for one |
| CRON | The schedules in `.github/workflows` |
| ACTIVITY, OPEN PRS | GitHub. Without it, the commits of the last 24 hours |

Tab goes through the questions. `1` to `4` answers, `t` types an answer. The arrow keys select an agent and Enter opens its terminal. `Ctrl+\` brings you back, and the agent keeps working. `q` closes the view.

For the usage of Claude Code, set `bun fleet claude-status` as its status line command. Codex needs nothing.

An agent is **stalled** when it says that it works but nothing changed for 15 minutes. An agent that waits for its own helpers is not stalled.

## The watchdog

`bun fleet up` starts it in hc. It tells the lead when an agent crashed, stalled or finished without a reaction, and when a task is ready to start.
It says each thing once. It does not start agents, approve requests or make decisions.
If the lead itself crashes, the view shows it. Start it again with `bun fleet up`.

## Choose your agents

`fleet.config.json` says which agent plays which role:

```json
"roles": { "default": "claude", "builder": "codex", "reviewer": "muse" }
```

To add an agent, add its start command under `agents`:

| Field | Meaning |
|---|---|
| `command` | How to start it in a terminal, with the flags that you want |
| `readOnly` | The command for the reviewer and the critic, with flags that forbid file changes. Without it, "changes nothing" is only an instruction |
| `ready` | Set it to `"quiet"` for an agent that does not report its status to hc. The fleet then waits five seconds before it types the task |

The status in the view comes from the agent itself. For an agent that does not report one, the view uses its pulses, and it cannot see that the agent waits for a permission.

The roles are plain text in `roles/`. A change works from the next start.

## Permissions

An agent can ask you to trust its folder before it starts. The view shows that under "Needs you". Answer it, and the agent gets its task after that. The fleet never types into an open question.

Agents ask before they run commands, as you set it in each agent. That is slow at first, but you see what they do. Allow the commands that you trust, for example `bun fleet` and your test command, in the settings of your agent.

hc is not a sandbox. An agent can do what your account can do. Use a container or a separate computer for code that you do not trust.

## Where things are

| Thing | Place |
|---|---|
| Pulses and questions | A document in hc, one per repo |
| Task branches | Worktrees next to the repo: `<repo>-T001` |
