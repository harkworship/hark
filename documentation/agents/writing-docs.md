# Writing docs

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

- `documentation/how-hark-works.md` describes the intended interface and the design in Figma. When code and design part ways for a good reason, update it in the same PR so it matches what Hark does.
- `documentation/remote-control.md` is the remote API contract for Stream Deck and TouchOSC users. A command or route change updates it.
- `documentation/desks.md` and `documentation/hymnal-import-format.md` cover their features. Same rule.
- Most code changes need no doc change. Don't narrate control flow, list fields, or append PR summaries. If reading the code answers the question, leave it out.
- When a documented decision changes, rewrite the affected text. Don't add a second account next to the old one.
- `documentation/agents/` is the agent guide. Keep [AGENTS.md](../../AGENTS.md) short: it holds only what every task needs and links here for the rest. A new rule goes in the guide it belongs to, and a new guide needs a row in the AGENTS.md table.
