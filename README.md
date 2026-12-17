# magpie-gemini-app (`opencode-gemini-app-auth`)

Native Google Gemini App Provider Plugin for Magpie & OpenCode / 原生 HTTP/2 直连 Google Gemini App 的 Magpie 插件。

Zero-dependency OpenCode v1 & Magpie provider plugin connecting directly to Google Gemini App over native HTTP/2 (`RobinService/ProcessQuery`).

> **Disclaimer**: Unofficial interoperability software. Not affiliated with, endorsed by, or sponsored by Google. You must authenticate personally with your own eligible Google account. See [DISCLAIMER.md](DISCLAIMER.md).

## Upstream Source & Attribution / 来源仓库与致谢

This repository is a native Magpie / OpenCode v1 plugin adaptation built directly on top of **[ShawTim/gemini-app2api](https://github.com/ShawTim/gemini-app2api)** by `shawtim` (MIT License), synced from commit [`cab1777`](https://github.com/ShawTim/gemini-app2api/commit/cab1777) (`v1.17.1`).

- **From `ShawTim/gemini-app2api` (`core/`, `LICENSE`, `DISCLAIMER.md`)**: Native HTTP/2 `RobinService/ProcessQuery` transport, protobuf codec, OAuth 2.0 loopback defaults, caller-validated tool protocol, OpenAI contract & usage accounting, structured output handling, image upload/download, outbound proxy support, and official quota/subscription decoding (`GetUsageInfo` + `GetUserStatus`). Synced via `scripts/sync-core.mjs`.
- **Added for Magpie / OpenCode (`index.mjs`, `lib/`, `test/`)**: Zero-runtime-dependency OpenCode v1 & Magpie provider entrypoint, Magpie `auth.usage` / `auth.refresh` / `provider.models` hooks, dynamic `node:http2` proxy-aware transport, multi-account Google email/`uid` identity lookup, configurable `cloak_sheet` workaround for the upstream standalone-`sheet` hang, and offline Bun unit tests.

### Updating from upstream

```bash
git fetch upstream --tags
git worktree add ../gemini-app2api upstream/main   # first time only
git -C ../gemini-app2api checkout --detach upstream/main
GEMINI_APP2API_ROOT=../gemini-app2api npm run sync-core
npm test
```

`GEMINI_APP2API_ROOT` defaults to the sibling `../gemini-app2api` checkout. `package.json`'s `version` follows the upstream release, and the synced commit/version references in this README and in the header of `scripts/sync-core.mjs` are rewritten automatically.

## Features

- **Direct Native HTTP/2 (`node:http2`)**: No external runtime dependencies, no headless browser, and no local sidecar proxy process. Automatically honors Magpie's per-account and global proxy settings via dynamic `http2.connect`.
- **Official Quota & Subscription Integration (`auth.usage`)**: Reads `GetUsageInfo` for the 5-hour rolling window and weekly limit, and `GetUserStatus` for the Gemini subscription tier (`Free`, `AI Plus`, `AI Pro`, `AI Ultra`, `Ultra/Neon`) in `magpie quota` and the Magpie UI—enabling quota-aware routing and failover.
- **Multi-Account Identity & Auto-Refresh (`auth.refresh`)**: Fetches verified Google email (`accountId`) and `uid` for multi-account management and automatic token renewal.
- **Models & Tier Filtering (`provider.models`)**: Exposes all supported Gemini App models for eligible paid subscriptions, restricts `Free` accounts to `gemini-auto`, and hides `gemini-neon` / `gemini-carbon` from `Free` / `AI Plus` accounts.
- **Full Tool Calling, Structured Outputs, Media, and Thinking**: Supports caller-validated tool execution, `response_format` JSON Schema, PNG/JPEG/WebP/GIF image inputs, inline Chat `input_audio` / `video_url` attachments, `native_search` / `native_youtube` opt-ins, and `minimal`–`xhigh` reasoning effort.
- **Built-in `cloak_sheet` Option**: Automatically inserts a zero-width space into standalone `sheet` words in prompts and tool descriptions (enabled by default; toggleable in Magpie plugin options) to work around a Google `ProcessQuery` upstream hang without modifying tool names or parameter keys.
- **Optional Prefix Cache (`prefix_cache`)**: Reuses a Gemini continuation handle for repeated stateless conversation prefixes, sending only new messages instead of the full history. Off by default; falls back to full replay if the handle is stale.

## Models

| Model ID | Name | Context | Max Output | Account Tier | Capabilities |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `gemini-neon` | Gemini Neon | `512,000` | `16,384` | `AI Pro` / `AI Ultra` / `Ultra/Neon` | Text, Image, Audio, Video, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-carbon` | Gemini Carbon | `512,000` | `16,384` | `AI Pro` / `AI Ultra` / `Ultra/Neon` | Text, Image, Audio, Video, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-hydrogen` | Gemini Hydrogen | `512,000` | `16,384` | Paid (`AI Plus` / `AI Pro` / `AI Ultra` / `Ultra/Neon`) | Text, Image, Audio, Video, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-flash-lite` | Gemini Flash Lite | `128,000` | `8,192` | Paid (`AI Plus` / `AI Pro` / `AI Ultra` / `Ultra/Neon`) | Text, Image, Audio, Video, Tools, Reasoning (`minimal`–`xhigh`) |
| `gemini-auto` | Gemini Auto | `128,000` | `8,192` | All (`Free` & Paid) | Text, Image, Tools |

Free accounts are automatically filtered to `gemini-auto`; `gemini-neon` and `gemini-carbon` are hidden from `Free` / `AI Plus` accounts by the `provider.models` hook.

## Configuration in Magpie

### Provider switches (Provider editor → Plugin options)

| Switch | Default | Effect |
| :--- | :--- | :--- |
| `cloak_sheet` | On | Insert a zero-width space into standalone `sheet` words to avoid the upstream stall. |
| `native_youtube` | On | Allow `native_youtube: true` requests; Off rejects them before Google is called. |
| `allow_remote_images` | On | Download public `http(s)` image URLs; Off accepts only `data:` / inline images. |
| `prefix_cache` | Off | Experimental: reuse a Gemini continuation handle and send only new messages when a stateless client repeats the same conversation prefix. Off sends full history every turn. |

### Plugin package options (Plugins page → Installed → Options)

These are numbers, set as JSON; they are separate from the Off/On switches above.

```json
{
  "maxConcurrency": 4,
  "timeoutMs": 120000,
  "maxImages": 24,
  "maxPromptBytes": 0
}
```

- `maxConcurrency`: default per-account concurrency declared by the plugin (`1`–`64`). A concurrency value saved on the provider in Magpie's routing/editor still overrides it.
- `timeoutMs`: native turn timeout in milliseconds (`5000`–`600000`). `GEMINI_TURN_TIMEOUT_MS` is used when this option is absent.
- `maxImages`: maximum images per request (`1`–`256`, default `24`). Extra images are replaced with an omitted-image notice.
- `maxPromptBytes`: extra prompt size limit in bytes (`0`–`16777216`, `0` = no extra limit). The core contract still enforces its own 4 MiB maximum.

### MCP

MCP is **not part of this provider plugin**. Magpie has its own MCP hub under **Library → MCP**; use that to connect MCP servers. The upstream gateway's `POST /mcp` endpoint belongs to its self-hosted gateway, not to the Magpie provider plugin.

### Upstream gateway-only settings

These upstream settings have no equivalent in a provider plugin and are handled by Magpie itself or are unsupported by the upstream core: `host` / `port`, `mcpEnabled`, `queueWaitMs` / `queueMaxPending` (use Magpie routing queue settings), `downgradeBackoffRetries`, `continuation` (the core's constructor flag; prefix reuse is available through the `prefix_cache` switch instead), `sessionTtlMs` / `maxSessions`, and `maxBodyBytes`.

## Authentication & Privacy

- **Sign-in target**: Authenticates with Google Gemini App (`gemini.google.com` / `robinfrontend-pa.googleapis.com`) using Google OAuth 2.0 loopback (`magpie plugin login gemini-app`). Supports both automatic localhost callback in a browser and manual redirect-URL paste for SSH/headless environments.
- **Where credentials are stored**: OAuth tokens and resolved Google account identity (`accountId`, `uid`) are stored exclusively by Magpie in its own `plugin-auth.json` inside Magpie's config directory. Nothing is stored inside this plugin directory, and requests are sent only to Google's OAuth and Gemini App endpoints (respecting any proxy configured in Magpie).

## Installation

### Magpie

```bash
# Add from GitHub
magpie plugin add github:50ways2sayhard/magpie-gemini-app

# Or add from a local clone
magpie plugin add /path/to/magpie-gemini-app

# Sign in with Google (browser loopback or paste redirect URL for SSH/headless)
magpie plugin login gemini-app

# View official quota windows
magpie quota gemini-app

# Test connection
magpie provider test gemini-app gemini-hydrogen
```

Then assign any model to an agent, e.g.:

```bash
magpie pi gemini-app/gemini-hydrogen
magpie claude gemini-app/gemini-neon
magpie codex gemini-app/gemini-hydrogen
```

## Development & Tests

```bash
# Re-sync shared core modules from ../gemini-app2api
npm run sync-core

# Run offline unit tests
bun test test/
```

## License

MIT License — copyright notice retained from upstream [`ShawTim/gemini-app2api`](https://github.com/ShawTim/gemini-app2api). See [LICENSE](LICENSE).
