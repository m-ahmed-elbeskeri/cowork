import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { showToast } from '../../ui/toast.js';
import { activeWorkspace } from '../../state/helpers.js';
import { isFeatureEnabled } from '../../lib/project-types.js';
import {
  openWorkspaceReview,
  closeWorkspaceReview,
  refreshWorkspaceReview
} from '../workspace-review/workspace-review.js';

export const ACTIONS = {
  OPEN_KANBAN: 'open-kanban',
  OPEN_CHANGES: 'open-changes',
  OPEN_LOGS: 'open-logs',
  OPEN_PREVIEW: 'open-preview',
  OPEN_PROFILES: 'open-profiles',
  CLOSE_REVIEW: 'close-review',
  REFRESH_REVIEW: 'refresh-review',
  START_DEV_SERVER: 'start-dev-server',
  STOP_DEV_SERVER: 'stop-dev-server'
};

export function currentDevServer() {
  return state.review?.snapshot?.devServer || null;
}

export function buildWorkspaceActions() {
  const hasWorkspace = Boolean(state.activeSession?.workspaceId || state.draftWorkspaceId || state.standaloneWorkspaceId);
  const dev = currentDevServer();
  // Project-type gating: a research/writing/presentation project that has
  // turned `review` and `devScripts` off shouldn't see palette entries
  // that open the workspace board or start a dev server. We compute these
  // once and filter the action list at the bottom of the function.
  const ws = activeWorkspace();
  const reviewOn = isFeatureEnabled(ws, 'review');
  const devScriptsOn = isFeatureEnabled(ws, 'devScripts');
  const all = [
    {
      id: ACTIONS.OPEN_KANBAN,
      label: 'Open kanban board',
      hint: 'Plan issues and link them to chats',
      group: 'Workspace',
      shortcut: '',
      disabled: !hasWorkspace,
      run: () => openWorkspaceReview('kanban')
    },
    {
      id: ACTIONS.OPEN_CHANGES,
      label: 'Open changes review',
      hint: 'Inspect git status and patch',
      group: 'Workspace',
      disabled: !hasWorkspace,
      run: () => openWorkspaceReview('changes')
    },
    {
      id: ACTIONS.OPEN_LOGS,
      label: 'Open dev server logs',
      hint: 'Configure, start, and monitor a preview process',
      group: 'Workspace',
      disabled: !hasWorkspace,
      run: () => openWorkspaceReview('logs')
    },
    {
      id: ACTIONS.OPEN_PREVIEW,
      label: 'Open app preview',
      hint: 'Run the dev server and preview localhost output',
      group: 'Workspace',
      disabled: !hasWorkspace,
      run: () => openWorkspaceReview('preview')
    },
    {
      id: ACTIONS.OPEN_PROFILES,
      label: 'Open agent profiles',
      hint: 'Choose or create model/instruction presets for new chats',
      group: 'Agents',
      run: () => openWorkspaceReview('profiles')
    },
    {
      id: ACTIONS.REFRESH_REVIEW,
      label: 'Refresh workspace review',
      hint: 'Reload kanban, git, and dev server state',
      group: 'Workspace',
      disabled: !state.review?.open,
      run: () => void refreshWorkspaceReview()
    },
    {
      id: ACTIONS.CLOSE_REVIEW,
      label: 'Close workspace review',
      hint: 'Hide kanban and review panel',
      group: 'Workspace',
      disabled: !state.review?.open,
      run: () => closeWorkspaceReview()
    },
    {
      id: ACTIONS.START_DEV_SERVER,
      label: 'Start dev server',
      hint: 'Launch the saved project preview command',
      group: 'Workspace',
      disabled: !hasWorkspace || Boolean(dev?.running),
      run: () => {
        openWorkspaceReview('logs');
        showToast('Use Start in the review panel after checking the command.');
      }
    },
    {
      id: ACTIONS.STOP_DEV_SERVER,
      label: 'Stop dev server',
      hint: 'Stop the running preview process',
      group: 'Workspace',
      disabled: !dev?.running,
      run: () => openWorkspaceReview('logs')
    },
    {
      id: 'focus-profile-select',
      label: 'Change agent profile',
      hint: 'Select a new-chat profile in the composer',
      group: 'Agents',
      run: () => dom.agentProfileSelect?.focus()
    }
  ];

  // Drop entries whose feature is gated off for the active project type.
  // Kanban / changes review / open-changes / preview / refresh-review /
  // close-review all live behind the `review` feature; dev-server start /
  // stop / open-logs / open-preview live behind `devScripts`. Profiles
  // and agent-profile select stay regardless — they're not tied to the
  // dev workflow.
  return all.filter((entry) => {
    if (!reviewOn && [
      ACTIONS.OPEN_KANBAN,
      ACTIONS.OPEN_CHANGES,
      ACTIONS.REFRESH_REVIEW,
      ACTIONS.CLOSE_REVIEW
    ].includes(entry.id)) return false;
    if (!devScriptsOn && [
      ACTIONS.OPEN_LOGS,
      ACTIONS.OPEN_PREVIEW,
      ACTIONS.START_DEV_SERVER,
      ACTIONS.STOP_DEV_SERVER
    ].includes(entry.id)) return false;
    return true;
  });
}
