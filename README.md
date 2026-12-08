<p align="center">
  <img src="public/logo-128.png" alt="Browser Agent Logo" width="128" height="128">
</p>

<h1 align="center">Browser Agent Extension</h1>

<p align="center">
  <a href="README.zh.md">中文文档</a> | <a href="README.md">English</a>
</p>

<p align="center">
  <em>AI-powered browser agent extension — control tabs, windows, bookmarks, history, downloads, cookies, and more with natural language.</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/devcxl/browser-agent" alt="License"></a>
  <a href="https://github.com/devcxl/browser-agent/releases"><img src="https://img.shields.io/github/v/release/devcxl/browser-agent" alt="Release"></a>
  <a href="https://github.com/devcxl/browser-agent/actions"><img src="https://img.shields.io/github/actions/workflow/status/devcxl/browser-agent/build.yml" alt="Build"></a>
  <a href="https://chromewebstore.google.com/detail/browser-agent/ocdmppclkippfbdhephcacmpmomkmdip"><img src="https://img.shields.io/badge/Chrome-MV3-blue" alt="Chrome"></a>
  <a href="https://addons.mozilla.org/zh-CN/firefox/addon/browser-agent/"><img src="https://img.shields.io/badge/Firefox-orange" alt="Firefox"></a>
</p>

## Features

- 🧠 **Natural Language** — Control your browser via a sidebar chat interface
- 🗂️ **Full Browser Management** — Tabs, windows, groups, bookmarks, history, downloads, cookies, sessions, and more
- 🔒 **Safety Guardrails** — Sensitive operations require user confirmation to prevent accidents
- 🎯 **Cross-Browser** — Supports both Chrome (MV3) and Firefox
- 🧩 **Extensible Tool System** — Phased registration with Expert Mode support
- 🎤 **Voice Input** — Transcribes through an OpenAI-compatible `/audio/transcriptions` model configured on a provider (optional; hidden when not configured)

## Quick Start

```bash
# Install dependencies
npm install

# Dev mode (Chrome)
npm run dev:chrome

# Dev mode (Firefox)
npm run dev:firefox

# Build
npm run build

# Build all browser versions
npm run build:all

# Run tests
npm run test:run

# Lint
npm run lint

# Type check
npm run typecheck
```

## Tech Stack

| Category  | Technology                                                |
| --------- | --------------------------------------------------------- |
| Framework | [WXT](https://wxt.dev) — Next-gen Web Extension Framework |
| UI        | React 19 + TypeScript                                     |
| Styling   | TailwindCSS v4                                            |
| Build     | Vite                                                      |
| Testing   | Vitest + Playwright + Testing Library                     |
| Lint      | ESLint + Prettier                                         |

## Project Structure

```
src/
├── adapters/        # Chrome/Firefox browser adapter layer
├── agent/           # Agent loop, context, system prompts
├── background/      # Service Worker logic
├── chat/            # Chat logic
├── content/         # Content Script
├── conversation/    # Conversation management
├── entrypoints/     # WXT entrypoints
│   ├── background.ts
│   ├── content.ts
│   └── sidepanel/   # Sidebar UI (App.tsx + components)
├── guardrail/       # Safety guardrails, confirmation
├── provider/        # LLM & voice recognition clients
├── registry/        # Tool registration
├── tools/           # Browser API tools
│   ├── tabs/        # Tab operations
│   ├── bookmarks/   # Bookmark operations
│   ├── cookies/     # Cookie operations
│   ├── downloads/   # Download management
│   ├── history/     # History
│   ├── sessions/    # Recently closed tabs/windows
│   ├── windows/     # Window management
│   ├── tabgroups/   # Tab groups
│   ├── page/        # Page content reading
│   └── misc/        # Miscellaneous
├── types/           # Type definitions
└── shared/          # Shared utilities
```

## Build Outputs

| Browser | Manifest | Output              |
| ------- | -------- | ------------------- |
| Chrome  | MV3      | `dist/chrome-mv3/`  |
| Firefox | MV3      | `dist/firefox-mv3/` |

To test the latest Firefox build locally, run `npm run build:firefox`, then use
`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** and select
`dist/firefox-mv3/manifest.json`. Reloading an older installed add-on does not
replace it with this build. Temporary add-ons must be loaded again after restarting Firefox.

```bash
# Package as zip
npm run zip

# Full build + verification
npm run pre-release
```

## Capabilities

**Default:** tabs, windows, tabGroups, bookmarks, history, downloads, cookies, sessions (recently closed), page content, storage, clipboard, notifications, system time, skills

**Expert Mode (manual enable):** proxy, privacy, management, declarativeNetRequest (Chrome), debugger (Chrome)

## Known Limitations

- Conversation summaries generated before the context-compaction fix may omit tool results that straddled the summary boundary. Continued conversations rely on current tool results; existing summaries are not rewritten.

## Development Guide

```bash
# Run tests (watch mode)
npm run test

# Run specific tests
npx vitest run src/tools/tabs

# E2E tests
npx playwright test

# Format code
npm run format
```

## Documentation

- [PRD](docs/prd/PRD.md)
- [Design Docs](docs/design/)
- [Review Records](docs/review/)
- [Issue Diagnosis](docs/dev/)
