<p align="center">
  <h1 align="center">Open Claude Cowork</h1>
</p>

<p align="center">
  <a href="https://platform.composio.dev?utm_source=Github&utm_medium=Banner&utm_content=open-claude-cowork">
    <img src="assets/open_claude_cowork_banner.png" width="800">
  </a>
</p>

<p align="center">
  <a href="https://platform.composio.dev?utm_source=github&utm_medium=gif&utm_campaign=2101&utm_content=open-claude-cowork">
    <img src="open-claude-cowork.gif" alt="Secure Clawdbot Demo" width="800">
  </a>
</p>

<p align="center">
  <a href="https://docs.composio.dev/tool-router/overview">
    <img src="https://img.shields.io/badge/Composio-Tool%20Router-orange" alt="Composio">
  </a>
  <a href="https://platform.claude.com/docs/en/agent-sdk/overview">
    <img src="https://img.shields.io/badge/Claude-Agent%20SDK-blue" alt="Claude Agent SDK">
  </a>
  <a href="https://github.com/anthropics/claude-code">
    <img src="https://img.shields.io/badge/Powered%20by-Claude%20Code-purple" alt="Claude Code">
  </a>
  <a href="https://twitter.com/composio">
    <img src="https://img.shields.io/twitter/follow/composio?style=social" alt="Twitter">
  </a>
</p>

<p align="center">
  An open-source desktop chat application powered by Claude Agent SDK and Composio Tool Router. Automate your work end-to-end across desktop and all your work apps in one place.
  <br><br>
  <a href="https://platform.composio.dev?utm_source=github&utm_medium=description&utm_campaign=2101&utm_content=open-claude-cowork">
    <b>Get your free API key to get started →</b>
  </a>
</p>

<p align="center">
  <i>Pst. hey, you, join our stargazers :)</i>
  <br>
  <a href="https://github.com/ComposioHQ/open-claude-cowork">
    <img src="https://img.shields.io/github/stars/ComposioHQ/open-claude-cowork.svg?style=social&label=Star&maxAge=2592000" alt="GitHub stars">
  </a>
</p>

---

## What's Inside

This repo includes two powerful AI tools:

| | **Open Claude Cowork** | 🦑 **Secure Clawdbot** |
|---|---|---|
| **What** | Full-featured desktop chat interface | Personal AI assistant on messaging |
| **Where** | macOS, Windows, Linux | WhatsApp, Telegram, Signal, iMessage |
| **Best for** | Work automation, multi-chat sessions | On-the-go AI access, reminders, memory |

Both include **500+ app integrations** via Composio (Gmail, Slack, GitHub, Google Drive, and more).

---

## Quick Start

### Open Claude Cowork

```bash
git clone https://github.com/ComposioHQ/open-claude-cowork.git
cd open-claude-cowork
npm install
cd server && npm install && cd ..
```

Then run in two terminals:
```bash
# Terminal 1
cd server && npm start

# Terminal 2
npm start
```

### 🦑 Secure Clawdbot

```bash
cd clawd
npm install
node cli.js
```

Select "Terminal chat" to test, or "Start gateway" to connect WhatsApp/Telegram/Signal/iMessage.

See [Secure Clawdbot Documentation](./clawd/README.md) for full setup.

---

## Features

### Open Claude Cowork
- **Multi-Provider Support** - Claude Agent SDK or Opencode for different models
- **Persistent Sessions** - Context maintained across messages
- **Real-time Streaming** - Token-by-token response display
- **Tool Visualization** - See tool inputs/outputs in the sidebar
- **Skills Support** - Extend Claude with custom capabilities
- **Auto-titled chats** - Haiku-tier model names every chat from its first exchange (toggle in Settings → Assistance)
- **Fork conversations** - Branch a new chat from any user or assistant message, preserving history
- **Edit & regenerate** - Click any user message, rewrite it, and the chat forks with the answer regenerated from that point
- **Artifacts pane** - When Claude emits `html` / `svg` / `mermaid` code, a side pane renders a live preview with Preview / Code tabs
- **Chat minimap** - Right-edge mini-scrollbar shows every message at a glance; click any tick to jump; thinking and tool calls are visually marked
- **Richer thinking blocks** - Collapsible reasoning with word count and rendered markdown inside
- **⌘K command palette** - Fuzzy-search every action: switch chats, fork, export, theme, artifacts, more
- **Keyboard-first** - `⌘/`  opens a live shortcut cheatsheet; all actions have bindings
- **Suggested follow-ups** - Auto-generated chips offer the next three prompts, one click away (toggle in Settings → Assistance)
- **Markdown export** - Save or copy the full transcript as clean Markdown
- **Modern UI** - Clean, themed interface with a noise-on-paper accent

### 🦑 Secure Clawdbot
- **Multi-Platform** - WhatsApp, Telegram, Signal, iMessage
- **Persistent Memory** - Remembers facts, preferences, daily notes
- **Browser Automation** - Navigate, click, fill forms, screenshot
- **Scheduling** - Natural language reminders and cron jobs
- **500+ Integrations** - Gmail, Slack, GitHub, Calendar via Composio

---

## Tech Stack

| Component | Technology |
|-----------|------------|
| Desktop | Electron.js |
| Backend | Node.js + Express |
| AI | Claude Agent SDK + Opencode SDK |
| Tools | Composio Tool Router + MCP |
| Streaming | Server-Sent Events (SSE) |

---

## Configuration

### API Keys

You need:
- **Anthropic API key** from [console.anthropic.com](https://console.anthropic.com)
- **Composio API key** from [app.composio.dev](https://app.composio.dev)
- **Opencode API key** (optional) from [opencode.dev](https://opencode.dev)

```bash
cp .env.example .env
# Edit .env with your keys
```

### Skills

Extend Claude with custom skills by adding `SKILL.md` files to `.claude/skills/`:

```markdown
---
description: Use this skill when the user asks about [topic]
---

# My Skill

Instructions for Claude...
```

See [Agent Skills documentation](https://platform.claude.com/docs/en/agent-sdk/skills) for details.

---

## Keyboard shortcuts

Open the live list in-app with `⌘/` (Mac) or `Ctrl+/` (Windows/Linux). Highlights:

| Action | Shortcut |
|---|---|
| Command palette | `⌘K` / `Ctrl+K` |
| New chat | `⌘⇧O` / `Ctrl+Shift+O` |
| Rename chat | `⌘⇧R` / `Ctrl+Shift+R` |
| Regenerate title | `⌘⇧T` / `Ctrl+Shift+T` |
| Fork from last reply | `⌘⇧F` / `Ctrl+Shift+F` |
| Toggle artifacts pane | `⌘⇧A` / `Ctrl+Shift+A` |
| Export as Markdown | `⌘⇧E` / `Ctrl+Shift+E` |
| Focus composer | `⌘L` / `Ctrl+L` |
| Search chats | `⌘⇧K` / `Ctrl+Shift+K` |
| Toggle sidebar | `⌘B` / `Ctrl+B` |
| Show this cheatsheet | `⌘/` / `Ctrl+/` |
| Close overlay | `Esc` |

---

## Tests

Zero-dep tests using Node's built-in runner. 127 assertions across pure generators, renderer helpers, and HTTP-layer server routes — no Electron or live API needed.

```bash
npm test              # runs renderer tests + server tests
npm run test:renderer # just the renderer helpers
npm run test:server   # just the server modules
```

Covered: title generation (prompt shape, normalisation, guards), suggestion parsing (JSON, prose, bullets, de-dup, truncation), cheap-model selection (word-boundary matching, provider preference, fallbacks), assistance settings (defaults, explicit false, unknown-key stripping), fuzzy command matching, keyboard shortcut parsing (mod→meta/ctrl, modifier parity), Markdown export (role sections, tool calls, tool results, thinking blocks, slug generation), artifact detection (fence parsing, kind mapping, assistant-only collection, title attributes, Mermaid source escaping), minimap markers (role classification, weight scaling, thinking/tool flags), edit-regenerate planning (user-only target, mid-thread vs first-turn, array-content extraction), HTTP session routes (PATCH empty-title validation → 400, GET unknown-session-id → 404, DELETE session success path → 200).

---

## Project Structure

```
open-claude-cowork/
├── main.js                      # Electron main process
├── preload.js                   # Electron preload → window.pi IPC bridge
├── renderer/                    # Frontend UI
│   ├── index.html
│   ├── renderer.js              # Main application logic
│   ├── fuzzy.js                 # Pure fuzzy matcher (UMD, tested)
│   ├── markdown-export.js       # Transcript → Markdown (UMD, tested)
│   ├── shortcuts.js             # Keyboard shortcut registry (UMD, tested)
│   ├── artifacts.js             # Code-fence → artifact detector (UMD, tested)
│   ├── minimap.js               # Transcript → minimap markers (UMD, tested)
│   ├── edit-regenerate.js       # Edit-a-user-message planner (UMD, tested)
│   ├── palette.js               # ⌘K command palette controller
│   ├── shortcuts-panel.js       # Shortcut cheatsheet overlay
│   └── artifacts-panel.js       # Right-side artifact preview pane
├── server/                      # Backend
│   ├── server.js                # Express + SSE routes
│   ├── pi-driver.js             # Session / workspace lifecycle
│   ├── session-enhancers.js     # Approval gating + request_user_input tool
│   ├── title-generator.js       # Auto-titles (tested)
│   ├── suggestions-generator.js # Follow-up chips (tested)
│   ├── cheap-model.js           # Picks a Haiku-tier model for aux tasks
│   └── tests/                   # node:test suites
├── tests/                       # Renderer helper tests (node:test)
├── scripts/run-tests.mjs        # Cross-platform test discovery
├── clawd/                       # Secure Clawdbot (messaging bot)
└── .claude/skills/              # Custom agent skills
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Can't connect to backend | Ensure server is running on port 3001 |
| API key error | Check `.env` - Anthropic keys start with `sk-ant-` |
| Session not persisting | Check server logs for session ID |
| Streaming slow | Check firewall/network for SSE connections |

**Backend not starting**
Check that `ANTHROPIC_API_KEY` is set in your `.env` file (copied from `.env.example`). Also ensure port 3001 is free — another process may be using it. Change the port via `PORT=3002 npm start` in the `server/` directory.

**SSE stream drops mid-message**
Restart both the Electron app and the backend server (`cd server && npm start`). Check the server terminal for error output — network proxies and firewalls sometimes buffer SSE connections.

**No models listed in the UI**
At least one provider API key must be present in `.env`: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, or `AZURE_INFERENCE_API_KEY`. The model picker is empty until the backend can reach at least one provider.

**"Request timed out" shown in the UI**
The Electron frontend could not reach the backend within its timeout window. Confirm the server process is running, check server logs for crash output, and verify no firewall rule blocks `localhost:3001`.

---

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

## Resources

- [Claude Agent SDK](https://docs.anthropic.com/en/docs/claude-agent-sdk)
- [Composio Tool Router](https://docs.composio.dev/tool-router)
- [Composio Dashboard](https://app.composio.dev)
- [Electron Docs](https://www.electronjs.org/docs)

---

## Community

- [Discord](https://discord.com/invite/composio) - Chat with developers
- [Twitter/X](https://x.com/composio) - Updates and features
- [support@composio.dev](mailto:support@composio.dev) - Questions

---

<p align="center">
  <b>Join 200,000+ developers building agents in production</b>
</p>

<p align="center">
  <a href="https://platform.composio.dev/?utm_source=github&utm_medium=community&utm_campaign=2101&utm_content=open claude cowork">
    <img src="https://img.shields.io/badge/Get_Started_For_Free-4F46E5?style=for-the-badge" alt="Get Started For Free"/>
  </a>
</p>

<p align="center">
  Built with Claude Code and Composio
</p>
