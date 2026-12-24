import { useId, useState, type KeyboardEvent } from "react"

/** Up, Down, Home and End move along the options. Enter, Space or a click picks. */
function moveAlong(e: KeyboardEvent<HTMLElement>) {
  const options = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')]
  const at = options.indexOf(e.target as HTMLElement)
  if (at === -1) return
  const last = options.length - 1
  const to =
    e.key === "ArrowDown"
      ? Math.min(at + 1, last)
      : e.key === "ArrowUp"
        ? Math.max(at - 1, 0)
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? last
            : -1
  if (to === -1) return
  e.preventDefault()
  e.stopPropagation()
  // WebKit draws no ring for a move from code after a click, unless asked to.
  options[to]!.focus({ focusVisible: true })
}

/** Down from the search box goes to the list it narrows, at the option Tab would reach. */
function downToList(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key !== "ArrowDown") return
  e.preventDefault()
  document
    .getElementById(e.currentTarget.getAttribute("aria-controls")!)
    ?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')
    ?.focus({ focusVisible: true })
}

/**
 * A long list of options with one Tab stop: the option last focused, the one
 * in use at first, or the first when a search leaves both out.
 */
export function useListKeys(keys: string[], inUse: string | undefined) {
  const id = useId()
  const [last, setLast] = useState<string>()
  const stop = [last, inUse].find((k) => k !== undefined && keys.includes(k)) ?? keys[0]
  return {
    /** For the search box above the list. */
    search: { "aria-controls": id, onKeyDown: downToList },
    list: { id, onKeyDown: moveAlong },
    option: (key: string) => ({
      tabIndex: key === stop ? 0 : -1,
      onFocus: () => setLast(key),
    }),
  }
}
