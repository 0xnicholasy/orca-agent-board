// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Board } from './board'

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
     * Shows the workspace a row's chat lives in, as clicking it in Orca's sidebar does. `key` is the
     * row's chat: the project shortcuts start from it while its workspace has focus.
     */
    'board.open': {
      input: { worktreeId: string; workspaceKind: string; path: string; hostId: string | null; key?: string }
      output: { opened: boolean; reason?: string }
    }
  }
  interface PluginPanelEvents {
    /**
     * The worker's board changed without a CLI run: an agent changed status or a workspace was
     * removed. Panels draw it at once instead of waiting for their next request.
     */
    'board.changed': Board
    /** A shortcut opened this chat: panels mark it and bring its project into view. */
    'board.focus': { key: string; project: string }
  }
}
