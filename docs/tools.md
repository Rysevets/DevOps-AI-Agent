# Tools

Built-in tools:

- shell
- ssh
- filesystem
- git
- docker
- kubernetes
- jenkins
- cicd_generator
- logs
- security_audit
- package_manager
- computer_use
- desktop_use
- cloud placeholder

Every state-changing command is routed through the permission engine. MCP-compatible registry entries expose capabilities such as `mcp-shell`, `mcp-filesystem`, `mcp-git`, `mcp-docker`, `mcp-cicd`, `mcp-logs`, `mcp-security`, and `mcp-memory`.

## Computer Use

`computer_use` is a controlled browser-use plugin.

Actions:

- `get_state`: read-only browser URL/title/viewport
- `screenshot`: read-only screenshot saved inside `AGENT_WORKSPACE`
- `open_url`: approval required
- `click`: approval required
- `type`: approval required
- `key`: approval required
- `close`: approval required

Configuration:

```env
AGENT_ENABLED_CAPABILITIES=shell,filesystem,git,docker,logs,security_audit,cicd_generator,computer_use
COMPUTER_USE_BROWSER_PATH=/usr/bin/google-chrome
COMPUTER_USE_HEADLESS=true
COMPUTER_USE_VIEWPORT_WIDTH=1280
COMPUTER_USE_VIEWPORT_HEIGHT=800
```

Direct test:

```bash
curl -X POST http://localhost:4000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"tool":"computer_use","action":"get_state","input":{}}'
```

## Desktop Use

`desktop_use` controls the full desktop through OS-specific adapters:

- Linux: `gnome-screenshot`/`scrot`/ImageMagick for screenshots, `wmctrl` for windows, `xdotool` for click/type/key.
- macOS: `screencapture` and AppleScript/System Events.
- Windows: PowerShell with User32/System.Windows.Forms.

Actions:

- `get_state`: read-only platform/session/window/backend status
- `screenshot`: read-only screenshot saved inside `AGENT_WORKSPACE`
- `click`: approval required
- `type`: approval required
- `key`: approval required

Configuration:

```env
AGENT_ENABLED_CAPABILITIES=shell,filesystem,git,docker,logs,security_audit,cicd_generator,computer_use,desktop_use
DESKTOP_USE_ENABLED=true
```

Linux packages recommended:

```bash
sudo apt-get install gnome-screenshot wmctrl xdotool
```

Direct tests:

```bash
curl -X POST http://localhost:4000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"tool":"desktop_use","action":"get_state","input":{}}'

curl -X POST http://localhost:4000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"tool":"desktop_use","action":"screenshot","input":{"path":"artifacts/desktop.png"}}'
```
