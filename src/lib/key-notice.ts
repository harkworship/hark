import { notify } from "@/engine/notify"
import {
  ACTIONS,
  formatBinding,
  resolveBindings,
  type ActionId,
  type Overrides,
} from "@/lib/hotkeys"
import { chooseKey, openSettings } from "@/lib/settings-dialog"
import type { KeyNotice } from "@/stores/settings-store"

const SEE_KEYS = { label: "See keys", run: () => openSettings("shortcuts") }

/**
 * Tell the operator, once, that keys they knew do something else now, so a
 * press they learned on an older build does not surprise them mid-service.
 * The notice stays until dismissed, since boot may land mid-service with the
 * operator looking elsewhere.
 */
export function announceKeyChanges(n: KeyNotice | null, overrides: Overrides = {}): void {
  if (!n) return
  // The last one shows first, and the one before it comes back after it.
  for (const { action, by } of [...n.taken].reverse()) {
    const name = action === "clear" ? "Clear" : "Logo"
    notify.info(`${name} has no key yet`, {
      id: `${action}-key`,
      detail: `${formatBinding(resolveBindings(overrides)[by])} already runs "${ACTIONS[by].label}". The ${name} button still works.`,
      action: { label: "Choose a key", primary: true, run: () => chooseKey(action) },
      ms: 0,
    })
  }
  const defaults = resolveBindings({})
  // Name the keys as they are now, so a key the operator rebound reads right.
  const keys = resolveBindings(overrides)
  const k = (id: ActionId) => formatBinding(keys[id])
  const back = n.clashed
    .map(({ action, oldKey, nowRuns }) => {
      const key = formatBinding(oldKey)
      const effect = nowRuns
        ? `${key} now runs "${ACTIONS[nowRuns].label}".`
        : `${key} is no longer assigned.`
      return `${effect} "${ACTIONS[action].label}" is back to ${formatBinding(defaults[action])}.`
    })
    .join(" ")
  if (n.moved) {
    notify.info("The arrow keys changed", {
      id: "keys-moved",
      detail:
        `${k("prevSlide")} ${k("nextSlide")} step Preview, ${k("livePrev")} ${k("liveNext")} step the screen, ${k("prevItem")} and ${k("nextItem")} cue schedule items. ${back}`.trim(),
      action: SEE_KEYS,
      ms: 0,
    })
  } else if (n.clashed.length > 0) {
    notify.warn("Some of your keys are back to their defaults", {
      id: "keys-moved",
      detail: back,
      action: SEE_KEYS,
      ms: 0,
    })
  }
}
