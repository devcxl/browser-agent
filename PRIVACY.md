# Privacy Policy for Browser Agent

**Last updated: 2026-12-09**

## Overview

Browser Agent is an open-source browser extension that enables natural language control of your browser through an AI-powered interface. This privacy policy explains how your data is handled when you use this extension.

## Data Collection by the Developer

**The developer of Browser Agent operates no server and does NOT collect, store, or receive any of your personal data or browsing information.** The extension contains no analytics, telemetry, crash reporting, or advertising.

The extension does transmit data to services **you configure or opt into**: the OpenAI-compatible AI provider you configure, and — only if you enable it — the optional Jev tool-routing service. What is sent, and when, is described below.

## Data Processing on Your Device

The extension processes the following data **locally on your device** to fulfill your requests:

- **Tab information** (URLs, titles, favicons, states) — to manage, switch, group, and organize your tabs
- **Bookmarks** — to search, create, and organize your bookmarks
- **Browsing history** — to search your browsing history upon your request
- **Downloads** — to manage download states (pause, cancel, resume)
- **Cookies** — to read, modify, or delete cookies when you explicitly request it (requires your confirmation)
- **Session data** — to backup and restore browser sessions
- **Page content** — to extract text, Markdown, metadata, or take screenshots when you explicitly request it

Some of this data also becomes part of the context sent to the services you configure when you ask the assistant to work with it — see the next two sections.

## Data Sent to AI Service Providers

When you use the extension's AI features, the OpenAI-compatible API endpoint **that you configure** receives the text of the current conversation — your messages, the assistant's replies, earlier tool calls and their results, and a conversation summary after context compaction — together with the browser context the assistant needs to answer, subject to the local filters below: for example tab titles and URLs, bookmark titles, or text read from a page you asked about.

Tool results pass through local filters before they can reach a remote provider. Results classified as _critical_ (for example cookie values) are never sent to a remote provider. Results classified as _sensitive_ (for example page text and browsing history) are withheld by default; they are forwarded only after you grant permission for that conversation and provider. Fields a tool marks as critical are still redacted after a grant. A provider endpoint that you mark as local (loopback or private network) is treated as not leaving the device; that setting does not approve high-risk actions. Grants are scoped to that conversation and provider, and you can revoke all grants at any time under Settings → Data.

- You must provide your own API key, which is stored **locally** in your browser's extension storage
- The API key is only sent to the API endpoint you configure — never to the developer
- You are responsible for reviewing the privacy policy of your chosen AI service provider

## Voice and Speech Recognition

Voice input is optional and off unless you start it. The extension does **not** save raw audio by default.

- **Browser recognition** — the default path requests on-device recognition (`processLocally`) so audio stays on your device when the browser and language pack support it. If on-device recognition is unavailable, the extension asks you to explicitly choose: install the language pack, allow browser online recognition (audio may be sent to the browser vendor), use a configured ASR provider, or cancel. It never silently switches to an online recognizer.
- **Configured ASR providers** — if you select a file or realtime provider, the recorded audio is sent to the endpoint you configured (DeepSeek, an OpenAI-compatible endpoint, or OpenAI Realtime) for transcription. OpenAI Realtime uses a short-lived client secret obtained in the background; your long-lived API key is not exposed to the page.
- **Self-hosted bridges** — Doubao and Qwen realtime transcription require a WebSocket bridge that you host. The bridge receives plaintext audio and injects the provider credentials; the extension only connects to the bridge URL you configure.
- **Storage** — ASR API keys are stored locally in the extension's browser storage, are not included in exported snapshots, and are never written to logs, tool results, or LLM context. Microphone permission belongs to the extension origin and can be revoked in the browser's site settings at any time.

## Optional Tool-Routing Service (Jev)

Jev is an optional structured-decision service that only decides which tool categories (tabs, bookmarks, history, page, and so on) a request needs. It does not generate chat replies and cannot read or change your browser.

Jev is **disabled by default**. It is used only after you save your own TypeSafe API key and switch it on under Settings → Jev. Once both are in place, on each chat message:

- **What is sent** — only the text of the message being routed, and only when the extension's local keyword rules cannot classify it. Each request also carries a fixed set of tool-category questions, the model name (`jev-1.13.0`), and your TypeSafe API key in the `Authorization` header.
- **Where it goes** — `https://api.typesafe.ai/v1/systemone` over HTTPS, without cookies and with redirects refused. Requests time out after 5 seconds.
- **What is not sent** — other messages in the conversation, tab or bookmark data, page content, and tool results are not part of the request. No fallback call is made to your AI provider if Jev fails; routing simply proceeds locally with the full tool set.
- **Your key** — stored in your browser's local extension storage, which is **not encrypted** and does not protect it from anyone with access to this browser profile. It is removed when you clear the key. Jev settings — the key and whether Jev is enabled — are local-only and are never included in exported backups. Importing an older backup ignores any Jev settings it contains, so your local key and enabled state remain unchanged.

You are responsible for reviewing TypeSafe's privacy policy, just as for your AI provider.

## Firefox Data Collection Declaration

Firefox 140+ requires extensions to declare the categories of data they transmit outside the browser, even when the developer never receives it. Browser Agent declares these **required** categories in `browser_specific_settings.gecko.data_collection_permissions`:

- `authenticationInfo` — the API key you configure is sent to that provider's endpoint
- `bookmarksInfo` — bookmark titles/URLs can be included when you ask the assistant to work with bookmarks
- `browsingActivity` — tab titles/URLs and history entries can be included in chat context or tool results
- `personalCommunications` — your chat messages and assistant replies are sent to your configured provider
- `websiteContent` — page text, Markdown, metadata, or screenshots you ask the assistant to read

These transmissions happen only when you use the corresponding features and go to the provider (or optional Jev service) described above. The developer operates no server and receives none of this data. The declaration is intentionally not `none`: Firefox defines transmission as any data handled outside the add-on, including data sent directly to a service you configured.

## Permissions and Their Purposes

| Permission              | Purpose                                                 |
| ----------------------- | ------------------------------------------------------- |
| `tabs`                  | Query, create, update, close browser tabs               |
| `tabGroups`             | Create and manage tab groups                            |
| `storage`               | Store settings, session data, API key (local only)      |
| `sessions`              | Backup and restore browser sessions                     |
| `bookmarks`             | Search, create, delete bookmarks                        |
| `downloads`             | Search, pause, cancel, resume downloads                 |
| `cookies`               | Read, set, delete cookies (requires user confirmation)  |
| `history`               | Search and delete browsing history                      |
| `windows`               | Create, update, close browser windows                   |
| `privacy`               | Query browser privacy settings (Expert Mode, opt-in)    |
| `proxy`                 | Configure proxy settings (Expert Mode, opt-in)          |
| `notifications`         | Display desktop notifications                           |
| `declarativeNetRequest` | Declarative network request rules (Expert Mode, opt-in) |
| `sidePanel`             | Provide the sidebar chat interface                      |

## Optional Permissions (Expert Mode)

The following permissions require you to manually enable Expert Mode:

- `management` — manage other installed extensions
- `clipboardRead` / `clipboardWrite` — clipboard access
- `debugger` — Chrome DevTools Protocol for advanced page operations

These permissions are **opt-in** and disabled by default.

## Data Storage

Conversation history, tool call logs, and session snapshots are stored **locally** in your browser's IndexedDB storage. Settings, including your AI provider configuration and Jev API key, are stored locally in the extension's browser storage. Provider configurations and Jev settings are local-only and are not included in exported backups. This data is not encrypted at rest, is not uploaded by the extension except as the conversation context sent to your configured AI provider and, for messages routed through Jev, the message text sent to TypeSafe (see above), and can be cleared by uninstalling the extension.

## Your Choices

- **Disable Jev** — switch it off under Settings → Jev, or clear the API key; the extension continues to work with local keyword routing and your AI provider.
- **Remove stored data** — clear a Jev key in Settings, delete conversations in the extension, or uninstall the extension to remove its local storage and IndexedDB data.
- **Change AI provider** — only the AI endpoint currently configured is used; no other provider receives your data.

## Third-Party Services

- **Your AI provider** — receives the conversation and tool context described above; no other AI provider is contacted.
- **TypeSafe (Jev)** — contacted only if you enable Jev; receives only the message text being routed, plus your API key for authentication.
- **GitHub** — the extension may fetch skill definitions from repositories you subscribe to. No personal data is sent in these requests.

## Children's Privacy

This extension is not directed at children under the age of 13. We do not knowingly collect personal information from children.

## Changes to This Privacy Policy

This privacy policy may be updated from time to time. Changes will be reflected in the extension's source repository.

## Contact

If you have questions about this privacy policy, please open an issue at:
[https://github.com/devcxl/browser-agent/issues](https://github.com/devcxl/browser-agent/issues)

## Source Code

The complete source code of this extension is publicly available at:
[https://github.com/devcxl/browser-agent](https://github.com/devcxl/browser-agent)
