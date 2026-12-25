import * as React from "react"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { OpenedFromKeyboard, useCloseAutoFocus, useTriggerInput } from "@/lib/close-focus"
import { cn } from "@/lib/utils"

function DropdownMenu({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  const openedRef = React.useRef(false)
  return (
    <OpenedFromKeyboard value={openedRef}>
      <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />
    </OpenedFromKeyboard>
  )
}

function DropdownMenuTrigger({
  onPointerDown,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  const input = useTriggerInput({ onPointerDown, onKeyDown })
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} {...input} />
}

function DropdownMenuContent({
  className,
  align = "start",
  sideOffset = 4,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const closeAutoFocus = useCloseAutoFocus(onCloseAutoFocus)
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        align={align}
        onCloseAutoFocus={closeAutoFocus}
        className={cn(
          "relative z-50 max-h-(--radix-dropdown-menu-content-available-height) w-(--radix-dropdown-menu-trigger-width) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md bg-popup p-1 text-text shadow-md ring-1 ring-text/10 duration-(--duration-fast) data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot$=-separator]:bg-text/5 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

/**
 * Radix follows the pointer over the items with focus, even while a closed menu
 * fades out. By then the pick may have opened a window that has focus, and a
 * popover closes when it loses it, so a closed menu's items ignore the pointer.
 */
function ignoreOnceClosed(e: React.PointerEvent<HTMLElement>) {
  if (e.currentTarget.closest("[role=menu]")?.getAttribute("data-state") === "closed") {
    e.preventDefault()
  }
}

function DropdownMenuItem({
  className,
  inset,
  ...props
}: Omit<
  React.ComponentProps<typeof DropdownMenuPrimitive.Item>,
  "onPointerMove" | "onPointerLeave"
> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      onPointerMove={ignoreOnceClosed}
      onPointerLeave={ignoreOnceClosed}
      className={cn(
        "group/dropdown-menu-item relative flex min-h-9 cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none focus:bg-sel focus:text-sel-text focus:**:text-sel-text data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-hairline", className)}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
}
