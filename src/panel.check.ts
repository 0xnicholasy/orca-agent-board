import { defineCheck } from 'orca/testing'
import { buildBoard } from './board'
import { demoPs, demoRepos } from './demo'
import { NOW, ps, repos } from './fixtures'

export default defineCheck({
  board: { requests: { 'board.get': buildBoard(ps, repos, NOW) } },
  empty: { requests: { 'board.get': { groups: [], total: 0, updatedAt: NOW } } },
  // Invented data for the plugin page screenshots, on each tab.
  demo: { requests: { 'board.get': buildBoard(demoPs, demoRepos, Date.now()) } },
  'demo-status': {
    requests: { 'board.get': buildBoard(demoPs, demoRepos, Date.now()) },
    persisted: { plugin: { groupBy: 'status' } }
  }
})
