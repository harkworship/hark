import * as React from "react"

/**
 * Where focus goes when a select or menu closes.
 *
 * Radix puts focus back on the trigger, and Space, Enter or B there opens the
 * select again instead of reaching the operator keys, so Take is missed. After
 * a pick with the mouse, focus is left on nothing in particular and the
 * operator keys work. A select or menu opened from the keyboard still returns
 * focus to its trigger, so a keyboard user keeps their place. When the pick
 * opened a window that has taken focus, it stays there.
 *
 * The root provides a ref, the trigger records how it was last used, and the
 * content reads it when it closes. Nothing here renders.
 */
export const OpenedFromKeyboard = React.createContext<{ current: boolean } | null>(null)

interface TriggerHandlers<E extends Element> {
  onPointerDown?: React.PointerEventHandler<E>
  onKeyDown?: React.KeyboardEventHandler<E>
}

/** The trigger's own handlers, with a note of whether a key or a pointer opened it. */
export function useTriggerInput<E extends Element>({
  onPointerDown,
  onKeyDown,
}: TriggerHandlers<E>): Required<TriggerHandlers<E>> {
  const openedRef = React.useContext(OpenedFromKeyboard)
  return {
    onPointerDown: (e) => {
      if (openedRef) openedRef.current = false
      onPointerDown?.(e)
    },
    onKeyDown: (e) => {
      if (openedRef) openedRef.current = true
      onKeyDown?.(e)
    },
  }
}

/**
 * Whether a control outside the closing list has focus by now, as in a window
 * the pick opened. The frame of the window the list is in doesn't count: focus
 * only rests there because the list has gone.
 */
function focusMoved(e: Event): boolean {
  const now = document.activeElement
  if (!(now instanceof HTMLElement) || now.tabIndex < 0) return false
  return !(e.currentTarget as Node | null)?.contains(now)
}

/**
 * Whether something has the keys by now, as a window or a menu that closed
 * is about to give them back. A press on the Search box closes what is in front
 * and opens the finder at once, and the words typed next belong there.
 */
export function keysTaken(): boolean {
  const now = document.activeElement
  return now !== null && now !== document.body
}

/** The content's `onCloseAutoFocus`: keep focus off the trigger unless a key opened it. */
export function useCloseAutoFocus(handler?: (e: Event) => void): (e: Event) => void {
  const openedRef = React.useContext(OpenedFromKeyboard)
  return (e) => {
    handler?.(e)
    if (!e.defaultPrevented && (!openedRef?.current || focusMoved(e))) e.preventDefault()
  }
}

/**
 * The content's `onKeyDown`: a key pressed inside the list means the pick came
 * from the keyboard, even when the mouse opened it, so focus returns to the trigger.
 */
export function useContentKeys(
  handler?: React.KeyboardEventHandler<HTMLElement>,
): React.KeyboardEventHandler<HTMLElement> {
  const openedRef = React.useContext(OpenedFromKeyboard)
  return (e) => {
    if (openedRef) openedRef.current = true
    handler?.(e)
  }
}
