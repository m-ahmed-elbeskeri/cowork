// ⌘F-style search within the active conversation. Walks the rendered message
// tree, wraps matches in <mark> tags, and lets the user step through with
// arrow buttons.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';

export function openConversationSearch() {
  if (!dom.conversationSearchBar) return;
  dom.conversationSearchBar.classList.remove('hidden');
  state.conversationSearch.active = true;
  dom.conversationSearchInput?.focus();
}

export function closeConversationSearch() {
  if (!dom.conversationSearchBar) return;
  dom.conversationSearchBar.classList.add('hidden');
  state.conversationSearch.active = false;
  state.conversationSearch.query = '';
  state.conversationSearch.matches = [];
  state.conversationSearch.currentIndex = 0;
  dom.messagesContainer?.querySelectorAll('mark.search-hl').forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = '';
  if (dom.conversationSearchInput) dom.conversationSearchInput.value = '';
}

export function performConversationSearch(query) {
  state.conversationSearch.query = query;
  dom.messagesContainer?.querySelectorAll('mark.search-hl').forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  state.conversationSearch.matches = [];

  if (!query || !dom.messagesContainer) {
    if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = '';
    return;
  }

  const lowerQuery = query.toLowerCase();
  const richTexts = dom.messagesContainer.querySelectorAll('.message-rich-text');
  const allMarks = [];

  richTexts.forEach((container) => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);

    textNodes.forEach((textNode) => {
      const text = textNode.textContent;
      const lower = text.toLowerCase();
      let pos = 0;
      const fragments = [];
      let found = false;
      while (pos < text.length) {
        const idx = lower.indexOf(lowerQuery, pos);
        if (idx === -1) { fragments.push(document.createTextNode(text.slice(pos))); break; }
        found = true;
        if (idx > pos) fragments.push(document.createTextNode(text.slice(pos, idx)));
        const mark = document.createElement('mark');
        mark.className = 'search-hl';
        mark.textContent = text.slice(idx, idx + query.length);
        fragments.push(mark);
        allMarks.push(mark);
        pos = idx + query.length;
      }
      if (found && textNode.parentNode) {
        const frag = document.createDocumentFragment();
        fragments.forEach((f) => frag.appendChild(f));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    });
  });

  state.conversationSearch.matches = allMarks;
  state.conversationSearch.currentIndex = 0;

  if (allMarks.length) {
    highlightCurrentMatch();
    if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = `1 of ${allMarks.length}`;
  } else if (dom.conversationSearchCount) {
    dom.conversationSearchCount.textContent = 'No results';
  }
}

export function highlightCurrentMatch() {
  const { matches, currentIndex } = state.conversationSearch;
  matches.forEach((m) => m.classList.remove('search-hl-active'));
  if (!matches.length) return;
  const current = matches[currentIndex];
  current.classList.add('search-hl-active');
  current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (dom.conversationSearchCount) {
    dom.conversationSearchCount.textContent = `${currentIndex + 1} of ${matches.length}`;
  }
}
