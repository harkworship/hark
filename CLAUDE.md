# Hark

AGENTS.md is the guide for every agent working on Hark, Claude Code included. It's imported below, so read it as if it were this file. It links to the longer guides in `documentation/agents/`; open the one that matches your task before you start. Change the rules there or in AGENTS.md, not here, so every agent reads the same thing.

@AGENTS.md

## Claude Code notes

- Subagents start with none of this context. When you hand one work, give it the AGENTS.md rules it needs, especially the shared-machine traps (no `git stash`, no installs, no `cargo clean`, no killing by pattern), and point it at the guides for its task by path.
- Background agents that edit code get their own worktree. Never let two agents write to the same checkout.
