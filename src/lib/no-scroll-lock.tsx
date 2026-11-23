import { createElement, forwardRef, type ElementType, type ReactNode } from "react"

/**
 * Stands in for react-remove-scroll, which Radix wraps around modal dialogs,
 * menus, popovers and selects (vite.config.ts aliases it here).
 *
 * The lock stops the page behind from scrolling, but Hark's window never
 * scrolls as a whole, so it guards nothing. It does cost us scrolling: in
 * WebKitGTK it cancels the first wheel event of a touchpad swipe, and the
 * whole swipe dies with it, so Settings, menus and pickers wouldn't scroll.
 * A dialog left mounted under a Studio also cancelled every wheel in the
 * Studio. This renders its children and nothing else.
 */
const LOCK_PROPS = [
  "enabled",
  "allowPinchZoom",
  "shards",
  "noIsolation",
  "inert",
  "removeScrollBar",
  "gapMode",
  "forwardProps",
  "noRelative",
  "lockRef",
  "sideCar",
]

type Props = { as?: ElementType; children?: ReactNode; [prop: string]: unknown }

export const RemoveScroll = forwardRef<unknown, Props>(function RemoveScroll(
  { as = "div", children, ...props },
  ref,
) {
  const rest: Record<string, unknown> = { ...props, ref }
  for (const key of LOCK_PROPS) delete rest[key]
  return createElement(as as ElementType, rest, children as ReactNode)
})

export default RemoveScroll
