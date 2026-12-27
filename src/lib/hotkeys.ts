import { IS_MAC } from "./keys"

/**
 * Keys the operator can change. Each action has a default and may have a
 * saved override. Take (Space, Enter), the desk digits (⌥1 to ⌥9) and Esc
 * while editing a desk are fixed: Space and Enter follow focus rules that a
 * rebound key could not share, and the digits and Esc are listed, not
 * changeable.
 */
export const ACTION_IDS = [
  "showHeard",
  "showTopHeard",
  "prevSlide",
  "nextSlide",
  "livePrev",
  "liveNext",
  "firstSlide",
  "lastSlide",
  "prevItem",
  "nextItem",
  "blank",
  "clear",
  "logo",
  "sermon",
  "findSong",
  "openBible",
  "openLibrary",
  "editDesk",
  "help",
] as const

export type ActionId = (typeof ACTION_IDS)[number]

interface ActionInfo {
  label: string
  /** The default, as {@link serializeBinding} writes it. */
  default: string
}

export const ACTIONS: Record<ActionId, ActionInfo> = {
  showHeard: { label: "Show what Hark just heard", default: "Shift+Enter" },
  showTopHeard: { label: "Show the top of Heard today", default: "Alt+Enter" },
  prevSlide: { label: "Previous part in Preview", default: "ArrowLeft" },
  nextSlide: { label: "Next part in Preview", default: "ArrowRight" },
  livePrev: { label: "Previous part on screen", default: "ArrowUp" },
  liveNext: { label: "Next part on screen", default: "ArrowDown" },
  firstSlide: { label: "First part on screen", default: "Home" },
  lastSlide: { label: "Last part on screen", default: "End" },
  prevItem: { label: "Cue the previous schedule item", default: "PageUp" },
  nextItem: { label: "Cue the next schedule item", default: "PageDown" },
  blank: { label: "Blank screen", default: "KeyB" },
  clear: { label: "Clear the words", default: "KeyC" },
  logo: { label: "Show your logo", default: "KeyL" },
  sermon: { label: "Start or end the sermon", default: "Alt+KeyS" },
  findSong: { label: "Find a hymn or song", default: "Mod+KeyK" },
  openBible: { label: "Open the Bible", default: "Mod+KeyJ" },
  openLibrary: { label: "Open the library of songs, media and slides", default: "Mod+KeyL" },
  editDesk: { label: "Edit the desk, or save the edit", default: "Alt+KeyE" },
  help: { label: "Show these shortcuts", default: "Shift+Slash" },
}

/**
 * A key combination. `key` is a KeyboardEvent.code, so Option on a Mac, which
 * changes what a key types, still matches the key that was pressed. `mod` is
 * Ctrl on a PC and ⌘ on a Mac, and either one counts on both.
 */
export interface Binding {
  mod: boolean
  alt: boolean
  shift: boolean
  key: string
}

/** What an action has when the operator gave its key to another before it existed. No press matches it. */
export const NO_KEY: Binding = { mod: false, alt: false, shift: false, key: "" }

/** Actions newer than the operator's own keys. An operator who already used one of these keys keeps it. */
export const GIVES_WAY = ["clear", "logo"] as const satisfies ActionId[]
export type NewAction = (typeof GIVES_WAY)[number]

const KEY_CODE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Space|Enter|Backquote|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Comma|Period|Slash|Backslash|Insert|Delete|Backspace|Tab|Escape)$/

/** `Mod+Alt+Shift+Code`, the form that is saved. */
export function serializeBinding(b: Binding): string {
  return [b.mod && "Mod", b.alt && "Alt", b.shift && "Shift", b.key].filter(Boolean).join("+")
}

/** The binding a saved string means, or null when it is not one. */
export function parseBinding(saved: unknown): Binding | null {
  if (typeof saved !== "string") return null
  const parts = saved.split("+")
  const key = parts.pop() ?? ""
  if (!KEY_CODE.test(key)) return null
  const b: Binding = { mod: false, alt: false, shift: false, key }
  let last = -1
  const order = ["Mod", "Alt", "Shift"]
  for (const p of parts) {
    const at = order.indexOf(p)
    if (at <= last) return null
    last = at
    if (at === 0) b.mod = true
    else if (at === 1) b.alt = true
    else b.shift = true
  }
  return b
}

const KEY_LABELS: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
}

function keyLabel(code: string): string {
  if (KEY_LABELS[code]) return KEY_LABELS[code]
  if (code.startsWith("Key")) return code.slice(3)
  if (code.startsWith("Digit")) return code.slice(5)
  return code
}

/**
 * The binding as a keycap reads. A Mac writes ⌘⌥⇧ in front of the key, a PC
 * writes Ctrl, Alt and Shift with a space, as the rest of the app does.
 */
export function formatBinding(b: Binding, mac: boolean = IS_MAC): string {
  // Shift and the slash key type "?" on the layouts Hark ships for.
  const question = b.shift && b.key === "Slash" && !b.mod && !b.alt
  const key = question ? "?" : keyLabel(b.key)
  const shift = b.shift && !question
  if (mac) return `${b.mod ? "⌘" : ""}${b.alt ? "⌥" : ""}${shift ? "⇧" : ""}${key}`
  return [b.mod && "Ctrl", b.alt && "Alt", shift && "Shift", key].filter(Boolean).join(" ")
}

const NAMED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
])

/**
 * The key a press means, in the names bindings use. Keys that type something,
 * such as letters and digits, go by position (`code`), because Option changes
 * what they type on a Mac. Named keys go by `key`, so Enter and the arrows
 * on the number pad are the same key, as they were before keys were rebindable.
 */
export function keyOf(e: KeyboardEvent): string {
  if (NAMED_KEYS.has(e.key)) return e.key
  if (e.key === " " && !e.code) return "Space"
  return e.code
}

/** The combination a key press makes, or null for a modifier pressed alone or a key Hark does not take. */
export function bindingFromEvent(e: KeyboardEvent): Binding | null {
  const key = keyOf(e)
  if (!KEY_CODE.test(key)) return null
  return { mod: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey, key }
}

/**
 * How a key press matches a binding. "exact" means every modifier agrees.
 * "loose" means only Shift differs, for a plain key: ↓ with Shift held still
 * steps, as it always has. An exact match wins over a loose one.
 */
export function matchBinding(b: Binding, e: KeyboardEvent): "exact" | "loose" | null {
  if (!b.key || b.mod !== (e.ctrlKey || e.metaKey) || b.alt !== e.altKey) return null
  // Some webviews report "/" on keydown even with Shift held, and other
  // layouts type ? on another key.
  const question = b.shift && b.key === "Slash" && !b.mod && !b.alt && e.key === "?"
  if (keyOf(e) !== b.key && !question) return null
  if (b.shift === e.shiftKey || question) return "exact"
  return !b.shift && !b.mod && !b.alt ? "loose" : null
}

/** The action a key press is bound to, if any. */
export function matchAction(
  bindings: Record<ActionId, Binding>,
  e: KeyboardEvent,
): ActionId | null {
  let loose: ActionId | null = null
  for (const id of ACTION_IDS) {
    const m = matchBinding(bindings[id], e)
    if (m === "exact") return id
    if (m === "loose") loose ??= id
  }
  return loose
}

/** Why Hark keeps this combination for itself, or null when it is free to use. */
export function reservedReason(b: Binding): string | null {
  const { mod, alt, shift, key } = b
  if (key === "Tab") return "Tab moves between controls, so it can't be a shortcut."
  if (key === "Escape")
    return "Esc closes things and drops desk changes, so it can't be a shortcut."
  if (!mod && !alt && (key === "Backspace" || key === "Delete")) {
    return "Backspace and Delete are for editing text, so they can't be a shortcut."
  }
  if (!mod && !alt && (key === "Space" || (key === "Enter" && !shift))) {
    return "Space and Enter show Preview on screen, so they can't be changed here."
  }
  if (alt && !mod && !shift && /^Digit[1-9]$/.test(key)) {
    return "Alt and a number go to a desk, so they can't be changed here."
  }
  if (alt && key === "F4") return "Alt F4 closes the window, so it can't be a shortcut."
  if (mod && !alt && /^Key[CVXAZYQW]$/.test(key)) {
    return "That combination copies, pastes, undoes or closes, so it can't be a shortcut."
  }
  return null
}

export type Bindings = Record<ActionId, Binding>

/** Saved overrides as a plain map from action to binding string. */
export type Overrides = Partial<Record<ActionId, string>>

const defaultOf = (id: ActionId): Binding => parseBinding(ACTIONS[id].default)!

/**
 * The binding of every action: the override if it is a good one, else the
 * default. A newer action whose default the operator already uses has none.
 */
export function resolveBindings(overrides: Overrides): Bindings {
  const out = {} as Bindings
  for (const id of ACTION_IDS) out[id] = parseBinding(overrides[id]) ?? defaultOf(id)
  for (const id of GIVES_WAY) if (!overrides[id] && conflictOf(id, out[id], out)) out[id] = NO_KEY
  return out
}

export const sameBinding = (a: Binding, b: Binding): boolean =>
  a.mod === b.mod && a.alt === b.alt && a.shift === b.shift && a.key === b.key

/** The action that has the key `id` would start on, when that leaves `id` with none. */
export function holderOf(id: ActionId, overrides: Overrides): ActionId | null {
  const bindings = resolveBindings(overrides)
  return bindings[id].key ? null : conflictOf(id, defaultOf(id), bindings)
}

/** The other action that already has this combination, if any. */
export function conflictOf(id: ActionId, b: Binding, bindings: Bindings): ActionId | null {
  return ACTION_IDS.find((o) => o !== id && sameBinding(bindings[o], b)) ?? null
}

/**
 * Saved overrides made safe to use. A file can hold anything, from a hand
 * edit or another build: an unknown action, a string that is not a binding, a
 * key Hark keeps, or two actions on one key. Those entries are dropped, so the
 * action has its default, and boot goes on.
 */
export function sanitizeOverrides(saved: unknown): Overrides {
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return {}
  const raw = saved as Record<string, unknown>
  const out: Overrides = {}
  for (const id of ACTION_IDS) {
    const b = parseBinding(raw[id])
    if (!b || reservedReason(b)) continue
    // Keep the saved form canonical, and drop what only says the default again.
    const text = serializeBinding(b)
    if (text !== ACTIONS[id].default) out[id] = text
  }
  // Two actions on one key: the overridden one goes back to its default. When
  // both are overridden, the one later in ACTION_IDS gives way. A saved key
  // that is now another action's default, such as livePrev on ← from before
  // the defaults moved, so goes back to its own default. Defaults never share
  // a key, so this ends.
  for (;;) {
    const bindings = resolveBindings(out)
    const clash = [...ACTION_IDS]
      .reverse()
      .find((id) => out[id] && conflictOf(id, bindings[id], bindings))
    if (!clash) return out
    delete out[clash]
  }
}

/**
 * The key layout this build ships. 2 moved Preview to ← → and the screen to
 * ↑ ↓, and 3 put Clear on C and Logo on L, so an operator used to other keys is told once.
 */
export const KEY_LAYOUT = 3
export const ARROWS_MOVED = 2

/**
 * Actions whose saved key was a good one but clashed with another action, so
 * {@link sanitizeOverrides} put them back to their defaults. Entries that were
 * never usable are not listed: there is nothing the operator chose to lose.
 */
export interface KeyClash {
  action: ActionId
  oldKey: Binding
  nowRuns: ActionId | null
}

export function clashedOverrides(saved: unknown, kept: Overrides): KeyClash[] {
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return []
  const raw = saved as Record<string, unknown>
  const bindings = resolveBindings(kept)
  return ACTION_IDS.flatMap((action) => {
    const oldKey = parseBinding(raw[action])
    if (!oldKey || reservedReason(oldKey) || sameBinding(bindings[action], oldKey) || kept[action])
      return []
    return [{ action, oldKey, nowRuns: conflictOf(action, oldKey, bindings) }]
  })
}

/** `overrides` with `id` set to `b`, written so the default is not stored. */
export function withBinding(overrides: Overrides, id: ActionId, b: Binding): Overrides {
  const next = { ...overrides }
  const text = serializeBinding(b)
  if (text === ACTIONS[id].default) delete next[id]
  else next[id] = text
  return next
}
