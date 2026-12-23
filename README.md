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

- **Projects**: one collapsible section per project, ordered by its most urgent chat. The header
  counts the chats that need you, failed or are working, and shows a blue dot when there are unread
  replies.
- **Status**: every chat in four groups, the way the Orca phone app sorts them:
  - **Needs you**: the agent is waiting for an answer or a permission.
  - **Failed**: the last turn failed or was interrupted.
  - **Working**: the agent is running.
  - **Done**: finished, unread ones first.
  - **Cleared**: finished chats you cleared in Orca. Orca's sidebar shows them with no status, so they are kept apart from Done, in a section that starts folded. A cleared chat that starts working or needs you again moves back up.

Rows follow Orca's own sidebar: an icon for the chat's status, its title with how long ago it changed
state on the right, the first line of the agent's last reply, then its workspace. On the Status tab
the row also names its project, with the emoji from Orca's project icon setting. A bold title with a
blue dot has an unread reply. Click a row to open its workspace. The search box filters by title,
project, workspace or reply.

![Projects tab](media/screenshot-projects.png)
![Status tab](media/screenshot-status.png)

## Shortcuts

The keyboard button at the top of the panel lists these keys, written for your platform. On the Projects tab the project filter shows each project's jump key next to its name.

The section keys (next / previous, 1 to 9, chat in section) follow the panel's tab: on the **Projects** tab they move between projects, on the **Status** tab between Needs you, Failed, Working, Done and Cleared. The panel remembers its tab, so this holds with the panel closed. Keys you rebind in Orca's keyboard settings still show their defaults there, since plugins cannot read the bindings.

| Keys | What it does |
| -- | -- |
| `Cmd+Shift+U` (`Ctrl+Shift+U` on Windows and Linux) | Open the next chat that needs you: Needs you first, then Failed, then finished but unread. Press again for the one after; it wraps round. Works with the panel closed. The result shows for 4 seconds in the status bar's **Agents** item (also clickable), including "No chat needs you right now." when the queue is empty. |
| `Cmd+Alt+]` / `Cmd+Alt+[` | Next / previous section: a project on the Projects tab (most urgent first), a status group on the Status tab (empty ones skipped). Starts from the chat in the workspace Orca shows now and opens the section's first chat; wraps round. |
| `Cmd+Alt+1` … `Cmd+Alt+9` | Projects tab: go straight to project 1 to 9, numbered as the project filter lists them (alphabetical, so a number changes only when a project is added, closed or gone). Status tab: `1` Needs you, `2` Failed, `3` Working, `4` Done, `5` Cleared. Opens the section's first chat. |
| `Cmd+Alt+.` / `Cmd+Alt+,` | Next / previous chat in the current section (the project, or on the Status tab the status group), wrapping round. A terminal agent's own pane gets focus. Orca gives plugins no way to select a native chat tab, so for two native chats in the same workspace the status bar names the chat and says to pick it in Orca's chat tabs. |
| `Cmd+Shift+J` | Show the Agents panel in the right sidebar. |
| `/`, arrow keys, `Enter` | In the panel: jump to the search box, move through sections and chats, open a chat or fold a section. |

On Windows and Linux, `Cmd` is `Ctrl` and `Alt` is `Alt`. Every shortcut is also in the command
palette under "Agents:", and each key can be changed in Orca's keyboard shortcut settings. A shortcut
that opens a chat also marks its row in the panel and unfolds its section; when the panel is narrowed
to one project, it switches to the chat's project.

The marked row is the chat Orca shows, and it follows you when you move to another workspace in
Orca itself. Orca tells plugins which workspace is focused but not which of its chat tabs shows, so
in a workspace with several chats only a chat you opened from the board is marked; otherwise no row
is.

The filter button at the top of the panel narrows the board to one project (both tabs). It is
remembered across restarts; a remembered project with no chats left shows every project again.

A project whose chats are all finished has a close (×) button when you point at its header, and
**Close N finished** at the bottom of the panel closes every finished project at once. Closing only
hides the project on the board and from the shortcuts. Nothing changes in Orca. A closed project comes back by itself when one of
its chats starts working, needs you, fails or gets a new reply, or a new chat starts in it.
**Show N closed** at the bottom of the panel brings every closed project back, the way
Orca's own sidebar shows hidden worktrees.

## Requirements

- Orca 1.4.300 or newer.
- Orca's command-line tool, `orca`. On macOS the plugin finds it inside `/Applications/Orca.app`
  by itself, and on Windows in the `resources\bin` folder of the running Orca. Otherwise it must be
  on your `PATH`. Install it from Orca's settings. Without it the panel says "Could not find Orca's
  command-line tool (orca)."
- Tested on macOS. On Windows, loading the board has been tested. Linux should work with `orca` on
  the `PATH`, but has not been tested yet; please open an issue if it does not.

## Access

The plugin runs a small Node worker (Orca's `trusted-worker` profile), so Orca asks you to approve:

- `workspace:read`: list your workspaces and their agent status.
- `workspace:write`: open a workspace when you click a row or press a shortcut.
- `agent:read`: hear agent status changes as they happen.
- `storage:own`: remember which finished projects you closed and how you left the panel.

The worker also runs the `orca` CLI as your user, read-only (`orca worktree ps` and
`orca repo list`), plus `orca worktree activate` when you open a Git worktree the plugin host does
not list, and `orca plugin list` / `orca plugin open` when you press the show-panel shortcut. It
makes no network requests, and the panel has no network access. Orca's plugin storage on your machine
holds the finished projects you closed and how you left the panel: its tab, search, project filter,
folded sections, scroll position and the id of the marked chat.

## How it works

- `src/worker.ts` runs `orca worktree ps --json` and `orca repo list --json`. The CLI is the only
  source that lists Orca's native chat sessions with their titles; the plugin host API's
  `agents.list` covers terminal agents only.
- `src/board.ts` turns that output into groups (pure functions, covered by `src/board.test.ts`), including the project, status-group and chat stepping the shortcuts use.
- `src/panel/` is the panel, a small React page in Orca's theme colours. `src/ui/` holds the controls
  it shares with [Git Tasks](https://github.com/0xnicholasy/orca-git-tasks).
- `panel/` is the page Orca loads, built from `src/` with `npm run build` and committed, because Orca
  installs a plugin straight from its repo. `npm test` fails when it is out of date.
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
- Every open chat Orca's CLI reports is shown, including chats its desktop activity list leaves
  out (`activity.listed: false`). That covers chats started from the phone and finished chats
  cleared from the activity feed; 0.1.0 hid them, which left most open chats off the board.
- Every reload logs how many chats it showed and which it left out and why (archived, closed
  workspace, removed, no open chat, duplicate): run `orca plugin logs <plugin key>` and look for
  `left out`.
- The show-panel shortcut runs `orca plugin open <key> --panel board`, looking the plugin's key up
  once with `orca plugin list`. That is one CLI run per press, never on a reload.

## Resource budget

Each CLI call starts a Node process: about 0.5 CPU-seconds and 115 MB. A naive version that ran
two of them on every agent event made Orca lag (about 40 a minute with 8 agents working). Now:

- Orca closes the panel's page while it is hidden, so it does nothing then. While visible it asks the
  worker every 5 seconds.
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
npm install                    # build and test tools, not needed to use the plugin
npm run build                  # src/ to panel/
npm run preview                # the panel on invented data in a browser (?scenario= and ?theme=)
npm run types                  # type-check
npm test                       # panel, board and worker tests
orca plugin validate . --json
```

A development copy loads as `local.agent-board`; uninstall the directory copy first so the two do
not both bind `Cmd+Shift+U`. The screenshots come from the preview page and the invented data in
`src/demo.ts`.

## License

[MIT](LICENSE)
