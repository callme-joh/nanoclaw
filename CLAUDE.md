# NanoClaw

Personal Claude assistant. See [README.md](README.md) for philosophy and setup. See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for architecture decisions.

## Quick Context

Single Node.js process with skill-based channel system. Channels (WhatsApp, Telegram, Slack, Discord, Gmail) are skills that self-register at startup. Messages route to Claude Agent SDK running in containers (Linux VMs). Each group has isolated filesystem and memory.

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Orchestrator: state, message loop, agent invocation |
| `src/channels/registry.ts` | Channel registry (self-registration at startup) |
| `src/channels/slack.ts` | Slack channel (데이터 레이어) |
| `src/channels/telegram.ts` | Telegram channel (커뮤니케이션 레이어) |
| `src/integrations/index.ts` | Integration module init (digest, notion, scheduler) |
| `src/integrations/digest.ts` | Digest 생성 (daily/weekly/monthly) |
| `src/integrations/hr-digest.ts` | HR 분석 |
| `src/integrations/notion-sync.ts` | Slack emoji → Notion DB |
| `src/integrations/llm-client.ts` | Anthropic API (credential proxy 경유) |
| `src/integrations/scheduler.ts` | Integration cron scheduler |
| `src/ipc.ts` | IPC watcher and task processing |
| `src/router.ts` | Message formatting and outbound routing |
| `src/config.ts` | Trigger pattern, paths, intervals, integration config |
| `src/container-runner.ts` | Spawns agent containers with mounts |
| `src/task-scheduler.ts` | Runs scheduled tasks |
| `src/db.ts` | SQLite operations |
| `groups/{name}/CLAUDE.md` | Per-group memory (isolated) |
| `groups/secretary/CLAUDE.md` | 비서 에이전트 프롬프트 |
| `groups/hr-analyst/CLAUDE.md` | HR 분석 에이전트 프롬프트 |
| `container/skills/agent-browser.md` | Browser automation tool (available to all agents via Bash) |

## Skills

| Skill | When to Use |
|-------|-------------|
| `/setup` | First-time installation, authentication, service configuration |
| `/customize` | Adding channels, integrations, changing behavior |
| `/debug` | Container issues, logs, troubleshooting |
| `/update-nanoclaw` | Bring upstream NanoClaw updates into a customized install |
| `/qodo-pr-resolver` | Fetch and fix Qodo PR review issues interactively or in batch |
| `/get-qodo-rules` | Load org- and repo-level coding rules from Qodo before code tasks |

## Development

Run commands directly—don't tell the user to run them.

```bash
npm run dev          # Run with hot reload
npm run build        # Compile TypeScript
./container/build.sh # Rebuild agent container
```

Service management:
```bash
# macOS (launchd) — currently in use
launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # restart
launchctl stop com.nanoclaw                         # stop
launchctl start com.nanoclaw                        # start
tail -f ~/nanoclaw/logs/nanoclaw.log                # logs

# First-time load (if plist not yet loaded)
launchctl load ~/Library/LaunchAgents/com.nanoclaw.plist

# Linux (systemd)
systemctl --user restart nanoclaw
systemctl --user start nanoclaw
systemctl --user stop nanoclaw
```

## Troubleshooting

**WhatsApp not connecting after upgrade:** WhatsApp is now a separate channel fork, not bundled in core. Run `/add-whatsapp` (or `git remote add whatsapp https://github.com/qwibitai/nanoclaw-whatsapp.git && git fetch whatsapp main && (git merge whatsapp/main || { git checkout --theirs package-lock.json && git add package-lock.json && git merge --continue; }) && npm run build`) to install it. Existing auth credentials and groups are preserved.

## File Management Rules

- `src/` — TypeScript source code only
- `src/channels/` — Channel implementations (managed via skill system)
- `src/integrations/` — Integration modules (Digest, Notion, scheduler, LLM client)
- `groups/{name}/` — Per-group isolated data (CLAUDE.md, logs, data)
- `groups/{name}/CLAUDE.md` — Agent prompt / memory
- `data/` — Runtime data (DB, IPC, digests archive)
- `data/digests/` — Digest archive (daily/, weekly/, monthly/, hr/)
- `container/` — Container build files
- `.claude/skills/` — Available skills for applying
- No Python scripts — all logic in TypeScript
- No PM2 — use launchd (macOS) or systemd (Linux)

## Container Build Cache

The container buildkit caches the build context aggressively. `--no-cache` alone does NOT invalidate COPY steps — the builder's volume retains stale files. To force a truly clean rebuild, prune the builder then re-run `./container/build.sh`.
