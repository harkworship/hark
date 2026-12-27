import { useMemo } from "react"
import { useSettingsStore } from "@/stores/settings-store"
import {
  ACTIONS,
  conflictOf,
  formatBinding,
  matchAction,
  matchBinding,
  resolveBindings,
  withBinding,
  type ActionId,
  type Binding,
  type Bindings,
} from "./hotkeys"
import { ALT, type Shortcut } from "./keys"

/** The keys in force now: the defaults with the operator's changes on top. */
export function currentBindings(): Bindings {
  return resolveBindings(useSettingsStore.getState().hotkeys)
}

/** The keys in force, and the screen redraws when one changes. */
export function useBindings(): Bindings {
  const overrides = useSettingsStore((s) => s.hotkeys)
  return useMemo(() => resolveBindings(overrides), [overrides])
}

/** The action a key press is bound to now. */
export function actionFor(e: KeyboardEvent): ActionId | null {
  return matchAction(currentBindings(), e)
}

/** Whether a key press is the one bound to `id` now. */
export function pressed(id: ActionId, e: KeyboardEvent): boolean {
  return matchBinding(currentBindings()[id], e) !== null
}

/** The keycap text for an action, such as "Ctrl K". Redraws when it changes. */
export function useKeyLabel(id: ActionId): string {
  return formatBinding(useBindings()[id])
}

/** The keycap text for an action, read once. */
export function keyLabel(id: ActionId): string {
  return formatBinding(currentBindings()[id])
}

/** An action's key as `aria-keyshortcuts` writes it, such as "Control+K". */
export function useAriaKeys(id: ActionId): string {
  const b = useBindings()[id]
  const key = b.key.replace(/^(Key|Digit)/, "")
  return [b.mod && "Control", b.alt && "Alt", b.shift && "Shift", key].filter(Boolean).join("+")
}

export const hotkeys = {
  /** Give `id` the key `b`. The caller has dealt with any clash. */
  set(id: ActionId, b: Binding) {
    const { hotkeys: now, setHotkeys } = useSettingsStore.getState()
    setHotkeys(withBinding(now, id, b))
  },
  /** Give `id` the key `b` and give the action that had it the key `id` had. */
  swap(id: ActionId, b: Binding) {
    const { hotkeys: now, setHotkeys } = useSettingsStore.getState()
    const bindings = resolveBindings(now)
    const other = conflictOf(id, b, bindings)
    if (!other) return setHotkeys(withBinding(now, id, b))
    setHotkeys(withBinding(withBinding(now, id, b), other, bindings[id]))
  },
  /**
   * Give `id` its own key back. An action that has taken that key gets its own
   * back too, and so on, so no key ever does two things. Returns those others.
   */
  reset(id: ActionId): ActionId[] {
    const { hotkeys: now, setHotkeys } = useSettingsStore.getState()
    const next = { ...now }
    const others: ActionId[] = []
    // Default keys never clash, so each turn puts back one more changed key.
    for (let at: ActionId | null = id; at; ) {
      delete next[at]
      const bindings = resolveBindings(next)
      at = conflictOf(at, bindings[at], bindings)
      if (at) others.push(at)
    }
    setHotkeys(next)
    return others
  },
  resetAll() {
    useSettingsStore.getState().setHotkeys({})
  },
}

/**
 * Every key Hark listens for, as the ? overlay and Settings > Help list
 * them, with the live key for each action.
 */
export function shortcutList(bindings: Bindings): Shortcut[] {
  const k = (id: ActionId) => formatBinding(bindings[id])
  const both = (a: ActionId, b: ActionId) => `${k(a)} / ${k(b)}`
  return [
    { label: "Show Preview on screen", keys: "Space", also: "Enter" },
    { label: ACTIONS.showHeard.label, keys: k("showHeard") },
    { label: ACTIONS.showTopHeard.label, keys: k("showTopHeard") },
    { label: "Step through what is in Preview", keys: both("prevSlide", "nextSlide") },
    { label: "Step through what is on screen", keys: both("livePrev", "liveNext") },
    { label: "Previous or next schedule item, into Preview", keys: both("prevItem", "nextItem") },
    { label: "First or last part on screen", keys: both("firstSlide", "lastSlide") },
    { label: ACTIONS.blank.label, keys: k("blank") },
    { label: ACTIONS.openAlert.label, keys: k("openAlert") },
    { label: ACTIONS.removeAlert.label, keys: k("removeAlert") },
    { label: ACTIONS.sermon.label, keys: k("sermon") },
    { label: "Find a hymn or song", keys: k("findSong") },
    { label: "Open the Bible", keys: k("openBible") },
    { label: ACTIONS.openLibrary.label, keys: k("openLibrary") },
    { label: "Go to a desk", keys: `${ALT}1 to ${ALT}9` },
    { label: ACTIONS.editDesk.label, keys: k("editDesk") },
    { label: "Drop desk changes while editing", keys: "Esc" },
    { label: ACTIONS.help.label, keys: k("help") },
  ]
}

/** The shortcut list for the live keys, redrawn when they change. */
export function useShortcuts(): Shortcut[] {
  const bindings = useBindings()
  return useMemo(() => shortcutList(bindings), [bindings])
}
