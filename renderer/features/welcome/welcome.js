// Welcome view (shown when there's no active session with transcript).
// The actual HTML lives in index.html — this just controls the context blurb.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { currentWorkspace } from '../../state/helpers.js';

export function renderWelcomeContext() {
  if (!dom.welcomeContext) return;
  const activeWorkspace = currentWorkspace();
  const inProject = activeWorkspace && activeWorkspace.id !== state.standaloneWorkspaceId;
  dom.welcomeContext.textContent = inProject
    ? `Your next message will open a new chat inside ${activeWorkspace.title}.`
    : 'Type a message below to begin.';
}
