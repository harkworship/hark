# Code style

Part of the agent guide. Start at [AGENTS.md](../../AGENTS.md).

- Behaviour lives in the engine and the stores. Components stay thin.
- React effects are only for syncing with something outside React. Derive in render and act in handlers. Don't poll in an effect; listen for the event.
- One way to talk to the operator: `notify`. No toasts, no `alert()`, no second notice system.
- Use the Mono tokens and the type scale in `src/index.css`. `src/lib/tokens.test.ts` rejects the old shadcn colour names and text below the floor. A new word-named text size or radius (`text-compact`, `rounded-card`) must also be registered in `cn()`'s `extendTailwindMerge` in `src/lib/utils.ts`, or `cn()` silently drops it.
- Controls in `src/components/ui` own their look. Pick a variant or size instead of restyling with `className`. Layout classes belong on the parent.
- Interface copy is British English, plain and specific. Buttons say what they do: "Send Verse 1 to Preview", not "Send". Errors say what happened and what to do next: "Hark couldn't find NDI on this computer."
- Motion is short (about 200 ms), only on a change, and reduced motion cuts it.
- The fast, light version wins over the clever one. See [Performance](performance.md).
- Rust: errors are typed per crate with `thiserror` and reach the operator as words, not panics. Keep long work off the main thread.
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one for a constraint, a platform quirk or an invariant the code can't show, in a line or two. Don't narrate the code or the fix you just made; the PR carries that.
- Security matters, but don't over-index on it. The phone server asks every caller for a key or a pairing code. OSC has no password by design and is documented as trusted-network only. Read `.github/SECURITY.md` before changing them.
