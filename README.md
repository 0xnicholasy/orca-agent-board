# Agent Board

An [Orca](https://www.onorca.dev) plugin that adds an **Agents** panel to the right sidebar: every
agent chat across all your projects in one list, so you can see which one needs you without
clicking through workspaces.

![The Agents panel grouped by project, beside the same chats grouped by status](media/cover.png)

**[Open in Orca's plugin directory](https://orca.dev/plugins/0xnicholasy/orca-agent-board)**

## Install

From the plugin directory page above, choose **Open in Orca**. Or by hand:

1. In Orca, open **Settings → Plugins**.
2. If the community catalog is not added yet, choose **Add marketplace** with URL
   `https://github.com/stablyai/orca-community-plugins.git` and ref `main`.
3. Search for **Agent Board** and choose **Install**.

From a terminal: `orca plugin install 0xnicholasy/orca-agent-board`.

Orca shows the access the plugin asks for before it installs (see [Access](#access)). Then show the right sidebar
(`Cmd+L` on macOS) and pick the **Agents** icon.

## What it shows

Two tabs:

- **Projects**: one collapsible section per project, ordered by its most urgent chat, with a count
  of chats in each state and of unread replies.
- **Status**: every chat in four groups, the way the Orca phone app sorts them:
  - **Needs you**: the agent is waiting for an answer or a permission.
  - **Failed**: the last turn failed or was interrupted.
  - **Working**: the agent is running.
  - **Done**: finished, unread ones first.

Each row shows the chat's title, its project (with the emoji from Orca's project icon setting) and
workspace, how long ago it changed state, and the first line of the agent's last reply. Unread
replies are marked **New**. Click a row to open its workspace. The search box filters by title,
project, workspace or reply.

![Projects tab](media/screenshot-projects.png)
![Status tab](media/screenshot-status.png)

## Shortcuts

| Keys | What it does |
| -- | -- |
| `Cmd+Shift+U` (`Ctrl+Shift+U` on Windows and Linux) | Open the next chat that needs you: Needs you first, then Failed, then finished but unread. Press again for the one after; it wraps round. Works with the panel closed. The result shows for 4 seconds in the status bar's **Agents** item (also clickable), including "No chat needs you right now." when the queue is empty. |
| `Cmd+L` | Orca's own shortcut: show or hide the right sidebar, where the Agents panel lives. |
| `Tab`, `Enter` | Move between rows and section headers in the panel; Enter opens a chat or folds a section. |

The command is also in the command palette as "Agents: Go to Next Chat That Needs You", and the
key can be changed in Orca's keyboard shortcut settings. Plugins cannot open a sidebar panel from a
shortcut, so showing the panel itself stays on `Cmd+L`.

## Requirements

- Orca 1.4.300 or newer.
- Orca's command-line tool, `orca`. On macOS the plugin finds it inside `/Applications/Orca.app`
  by itself. Elsewhere it must be on your `PATH`; install it from Orca's settings. Without it the
  panel says "Could not find Orca's command-line tool (orca)."
- Tested on macOS. Windows and Linux should work with `orca` on the `PATH`, but have not been
  tested yet; please open an issue if they do not.

## Access

The plugin runs a small Node worker (Orca's `trusted-worker` profile), so Orca asks you to approve:

- `workspace:read`: list your workspaces and their agent status.
- `workspace:write`: open a workspace when you click a row.
- `agent:read`: hear agent status changes as they happen.

The worker also runs the `orca` CLI as your user, read-only (`orca worktree ps` and
`orca repo list`), plus `orca worktree activate` when you open a Git worktree the plugin host does
not list. It makes no network requests and stores nothing outside Orca.

## How it works

- `src/worker.ts` runs `orca worktree ps --json` and `orca repo list --json`. The CLI is the only
  source that lists Orca's native chat sessions with their titles; the plugin host API's
  `agents.list` covers terminal agents only.
- `src/board.ts` turns that output into groups (pure functions, covered by `src/board.test.ts`).
- `src/panel.tsx` draws a section per project, or the status groups on the Status tab.
- Status changes are instant. The worker listens to Orca's `agent.status.changed` event, moves the
  chat's row to its new group at once and pushes the board to open panels, with no CLI run. A later
  CLI answer that is older than the event does not move the row back. An event for a chat the board
  does not have yet (a new chat) makes the next request reload.
- Closed workspaces drop out at once: `workspace.removed` hides that workspace's chats, and every
  reload leaves out worktrees the CLI still reports but Orca no longer lists.
- Closed chats drop out within one check (5 seconds while the panel is visible). Closing a chat
  from Orca's sidebar raises no event, so each check also asks `agents.list` per workspace
  (in-process, about 30 ms for 35 workspaces).
- Opening a row calls the host's `workspace.open`, falling back to `orca worktree activate` for a
  Git worktree the host does not list.

## Resource budget

Each CLI call starts a Node process: about 0.5 CPU-seconds and 115 MB. A naive version that ran
two of them on every agent event made Orca lag (about 40 a minute with 8 agents working). Now:

- The panel does nothing while hidden. While visible it asks the worker every 5 seconds.
- The worker answers from its last board unless Orca's in-process workspace status (a few
  milliseconds, no process) shows a workspace changed state or unread flag.
- A change reloads at most once per 15 seconds. While an agent works, a reload also happens every
  90 seconds to pick up new replies. Statuses do not wait for this (they come from events); only
  titles and reply previews can lag that far.
- The project list (names, emoji) is re-read every 10 minutes.
- A board that did not change is not redrawn; ages redraw every 30 seconds.

Measured with 8 agents working: 1 CLI run in 2 minutes, down from about 40.
`orca plugin logs 0xnicholasy.agent-board` prints `cli load` for each run.

## Develop

```sh
git clone https://github.com/0xnicholasy/orca-agent-board
cd orca-agent-board
orca plugin types .            # writes .orca/types for the type-checker
orca plugin dev load .         # prints the access list and the --approve fingerprint
orca plugin test . --json      # unit tests (board, worker, panel)
orca plugin check . --json     # renders the panel for each scenario in src/panel.check.ts
orca plugin validate . --json
npx -p typescript@5 tsc -p .   # type-check
```

A development copy loads as `local.agent-board`; uninstall the directory copy first so the two do
not both bind `Cmd+Shift+U`. The screenshots come from the `demo` and `demo-status` scenarios
(`src/demo.ts`, invented data):
`orca plugin shot . --panel board --scenario demo --theme dark` with Orca's window minimized.

## License

[MIT](LICENSE)
