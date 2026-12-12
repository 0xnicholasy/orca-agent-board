// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Board, GroupId } from './board'

export {}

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
