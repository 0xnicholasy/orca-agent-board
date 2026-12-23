// The Agents panel: every chat across all projects, grouped by project (each project rolled up to its
// most urgent chat, as herdr does) or by status (as the Orca phone app does).
import { createRoot } from 'react-dom/client'
import { TooltipLayer } from '../ui/tooltip'
import { BoardView } from './board-view'
import { start } from './state'
import '../ui/ui.css'
import './panel.css'

// The saved view first, so the panel opens where it was left instead of jumping there.
void start().finally(() =>
  createRoot(document.getElementById('app')!).render(
    <>
      <BoardView />
      <TooltipLayer />
    </>
  )
)
