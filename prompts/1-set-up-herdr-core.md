Set up herdr-core (the command is `hc`) in this repo, so that agents can run in the background and each role has its own agent.
Build it yourself from this text. Do not read or copy `example/finished-fleet/`.

## First

1. Check `git`, `bun` (1.3 or newer), `hc` and the coding agents on this computer (`claude`, `codex`, `muse`, `opencode`, `gemini`).
2. If something is missing, show me the install command for my operating system and wait. herdr-core is at https://github.com/herdrdev/herdr-core and Bun is at https://bun.sh.
3. Read `hc --skill` and `hc run --help`. hc is a preview, so trust its help more than this text.
4. Ask me which agent plays each role: lead, builder, reviewer, critic. Offer only the agents that you found.

## Build

Make the branch `fleet-setup` first. Prompts 1 to 5 commit there.

- `fleet.config.json`: the agent for each role, the start command of each agent, `builders: 3` (the limit) and `stalledMinutes: 15`. An agent can have a second command, `readOnly`, with flags that forbid file changes. For Claude Code that is `claude --disallowedTools "Edit,Write,NotebookEdit"`.
- `roles/lead.md`, `roles/builder.md`, `roles/reviewer.md`, `roles/critic.md`: at most ten lines each. The lead plans, checks and merges, and writes no feature code. The builder does one task in its own worktree. The reviewer and the critic change no files.
- `fleet/hc.ts`: a small client for hc. Start `hc connect` and send JSON-RPC 2.0, one message per line. `hc schema` prints all methods and their parameters.
- `fleet/cli.ts` with `bun fleet setup` (checks the tools) and `bun fleet start <role> "text"`. Add `fleet/package.json` with `"type": "module"` and `"main": "cli.ts"`, so that `bun fleet` works.

Use Bun and TypeScript. The fleet itself needs no packages. Only `typescript` and `@types/bun` are dev dependencies in `fleet/package.json`, with a script `check` that runs `tsc --noEmit` and `bun test`. It must work on Windows, macOS and Linux, and also when the project is not a TypeScript project.

## Facts about hc that cost time to find

- Start an agent with `terminal.run` and `line: "<start command>"`, not with an hc template. Give it `name`, `cwd`, `outlive_parent: true`, `env: { PATH }` from this terminal, and the labels `fleet` (the short name of this repo; prompt 4 makes it unique for each clone), `role`, `agent` and `task`.
- Also give it `parent` and `caller` with the value of `HC_TERMINAL_ID`, when that is set. Without a parent, `hc wait --children` does not see the agent.
- Names are unique in all of hc and have at most 32 characters. Start them with a short name of this repo: `my-app.lead`.
- An agent is ready for its first message when `status.state` is `idle` or `done`. Then send the role text and the task with `terminal.send`.
- Look after every message if the agent really started. Codex can take the Enter as a part of the pasted text, and then the message waits in its input line. If the state is still `idle` and `turn` did not go up after three seconds, press Enter one more time with `terminal.keys`. Never do that when a question is open: Codex can open with "Update now" as the first choice.
- An agent can open with a question such as "Trust this folder?". Some agents show it in `status` (`state: "blocked"`), others only in `records` (an entry with `state: "blocked"`) while `status` is null. Look at both. Never send text then: the text could answer the question. Tell me to open it with `hc attach <name>`. Until prompt 4 there is no watchdog, so `start` then keeps waiting for up to five minutes and sends the text when the question is gone.
- An agent that never reports a status gets its first message after five quiet seconds.
- Codex needs `--no-daemon` in hc (see `hc --skill`). Add `-c check_for_update_on_startup=false`, or it can open with an update question that stops every start. Its sandbox also blocks hc, and it asks a person before it commits in a worktree. Prompt 4 handles both. Do not switch the sandbox off for that. Its read-only flag is `--sandbox read-only`. In that sandbox it cannot run `bun test` or `bun fleet`, so a read-only Codex writes its result as its last message, and the lead reads it with `hc read`.
- On Windows in Git Bash, put the `cmd` folder of Git first in the PATH of the agent. Without it, Claude Code does not find Bash. Find the folder from `git --exec-path` (`../../../cmd`), because Git can be on any drive.

## Done when

- Tests pass for: the role file, the config (with a sample, not with my file, because my file changes), and "an agent with an open question gets no text".
- `bun fleet setup` says what is ready and what is missing.
- `bun fleet start critic "Say hello in one line"` works, and you show me the answer with `hc read`. Then remove the critic.

Show me the result and commit after my yes. The next step is `prompts/2-spec-and-grill-your-fleet.md`.
