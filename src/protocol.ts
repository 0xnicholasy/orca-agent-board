// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Board, GroupId } from './board'
import type { Preflight } from './cloud'

export type SessionWhere = 'cloud' | 'new' | 'here'
export type SessionPlace = {
  id: string
  name: string
  project: string
  projectId: string | null
  path: string
  branch: string | null
  hostId: string | null
  /** A Git worktree, not a plain folder. */
  git: boolean
  /** On this computer. */
  local: boolean
}

declare module 'orca' {
  interface PluginRequests {
    /**
     * Every chat and agent across all projects, grouped by status. Answers the last board unless
     * Orca's workspace status changed (then reloads, at most once per 15 seconds). `force` is the
     * Refresh button: it reloads now.
     */
    'board.get': { input: { force?: boolean }; output: Board }
    /**
     * Shows a row's chat: a terminal agent's pane, else the workspace it lives in, as clicking it in
     * Orca's sidebar does. `key` is the
     * row's chat: the project shortcuts start from it while its workspace has focus.
     */
    'board.open': {
      input: {
        worktreeId: string
        workspaceKind: string
        path: string
        hostId: string | null
        key?: string
        /** When the chat entered its current state: finds a terminal agent's pane to focus. */
        since?: number
      }
      /**
       * `others` counts the other chats on the board in the same workspace when the chat's own pane
       * could not be focused: Orca then shows whichever of its chat tabs was open last.
       */
      output: { opened: boolean; reason?: string; others?: number }
    }
    /**
     * Closes finished projects on the board only (nothing changes in Orca). Each stays hidden until
     * a chat in it changes or a new one starts. Answers the new board.
     */
    'board.dismiss': { input: { projects: string[] }; output: Board }
    /** Shows every closed project again. Answers the new board. */
    'board.restore': { input: Record<string, never>; output: Board }

    /** Where a session can start. `cloudUnavailable` says why the cloud cannot be used from here. */
    'session.options': { input: Record<string, never>; output: { workspaces: SessionPlace[]; focused: string | null; cloudUnavailable: string | null } }
    /** What the workspace holds that a cloud session would not see. */
    'session.preflight': { input: { workspaceId: string }; output: Preflight }
    /**
     * Starts Claude on a goal: in the cloud, in a new workspace of the same project, or in the
     * workspace itself. A goal that is only a claude.ai/code link adds that session to the list.
     * `key` is the row of a cloud session, null for a chat on this computer.
     */
    'session.start': { input: { goal: string; verify: string; workspaceId: string; where: SessionWhere }; output: { key: string | null } }
    /** Sends a message to a cloud session. Rejects when Claude Code did not confirm it. */
    'cloud.reply': { input: { key: string; text: string }; output: { sent: true } }
    'cloud.check': { input: { key: string }; output: { ok: true } }
    /** Makes a workspace in the session's project and continues the session there. */
    'cloud.bring': { input: { key: string }; output: { workspaceId: string } }
    /** Shows the terminal that is creating the session. */
    'cloud.terminal': { input: { key: string }; output: { focused: boolean } }
    /** The person has the session open: it is no longer new. */
    'cloud.seen': { input: { key: string }; output: { ok: true } }
    /** Takes a session off the board. It goes on in the cloud. */
    'cloud.remove': { input: { key: string }; output: { ok: true } }
  }
  interface PluginPanelEvents {
    /**
     * The worker's board changed without a CLI run: an agent changed status or a workspace was
     * removed. Panels draw it at once instead of waiting for their next request.
     */
    'board.changed': Board
    /** A shortcut opened this chat: panels mark it and bring its project and status group into view. */
    'board.focus': { key: string; project: string; group?: GroupId }
  }
}
