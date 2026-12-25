/** The dropdown and right-click menus built from a list of items, with icons and key hints. */
import { useEffect, useEffectEvent, useState, type ReactNode } from "react"
import { ContextMenu, DropdownMenu } from "radix-ui"
import { CheckIcon, ChevronRightIcon, type LucideIcon } from "lucide-react"
import { isField } from "@/engine/key-focus"
import { Kbd } from "./kbd"

export interface MenuEntry {
  label: string
  hint?: string
  icon?: LucideIcon
  onSelect?: () => void
  disabled?: boolean
  checked?: boolean
  /** Items for a submenu. */
  items?: MenuEntry[]
}

export type MenuSpec = (MenuEntry | "separator")[]

type MenuNs = typeof ContextMenu | typeof DropdownMenu

const ITEM =
  "flex h-9 cursor-default items-center gap-3 rounded-sm px-3 text-[14px] text-text outline-none select-none data-disabled:opacity-40 data-highlighted:bg-sel data-highlighted:text-sel-text data-highlighted:**:text-sel-text"
const CONTENT =
  "z-[60] min-w-[248px] overflow-y-auto overscroll-contain rounded-lg border border-hairline bg-control p-1.5 text-text shadow-lifted"
const DROPDOWN_CONTENT = `${CONTENT} max-h-(--radix-dropdown-menu-content-available-height)`
const CONTEXT_CONTENT = `${CONTENT} max-h-(--radix-context-menu-content-available-height)`

function MenuBody({ ns, spec }: { ns: MenuNs; spec: MenuSpec }) {
  const M = ns as typeof DropdownMenu
  return (
    <>
      {spec.map((entry, i) => {
        if (entry === "separator")
          return <M.Separator key={`s${i}`} className="mx-2 my-1 h-px bg-hairline" />
        const Icon = entry.icon
        if (entry.items) {
          return (
            <M.Sub key={entry.label}>
              <M.SubTrigger className={ITEM} disabled={entry.disabled}>
                {Icon && <Icon className="size-4 text-text-2" aria-hidden />}
                <span className="flex-1">{entry.label}</span>
                <ChevronRightIcon className="size-4 text-text-3" aria-hidden />
              </M.SubTrigger>
              <M.Portal>
                <M.SubContent
                  className={ns === ContextMenu ? CONTEXT_CONTENT : DROPDOWN_CONTENT}
                  sideOffset={6}
                >
                  <MenuBody ns={ns} spec={entry.items} />
                </M.SubContent>
              </M.Portal>
            </M.Sub>
          )
        }
        return (
          <M.Item
            key={entry.label}
            className={ITEM}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
          >
            {Icon && <Icon className="size-4 text-text-2" aria-hidden />}
            <span className="flex-1">{entry.label}</span>
            {entry.checked && <CheckIcon className="size-4 text-action" aria-label="On" />}
            {entry.hint && <span className="text-compact text-text-3">{entry.hint}</span>}
          </M.Item>
        )
      })}
    </>
  )
}

function MenuFooter() {
  return (
    <div
      className="mt-1 flex items-center gap-2 border-t border-hairline px-3 pt-2 pb-1 text-compact text-text-3"
      aria-hidden
    >
      <Kbd className="h-5 bg-control-hover">Esc</Kbd>
      Close
    </div>
  )
}

/**
 * Whether a menu is open. An item can take away what the menu is on, as
 * Delete does on a slide, and then the menu goes without saying it closed.
 * This says it.
 */
function useMenuOpen(onOpenChange?: (open: boolean) => void) {
  const [open, setOpen] = useState(false)
  const gone = useEffectEvent(() => {
    if (open) onOpenChange?.(false)
  })
  useEffect(() => () => gone(), [])
  const change = (o: boolean) => {
    setOpen(o)
    onOpenChange?.(o)
  }
  return [open, change] as const
}

/** A dropdown menu on a button. Every menu ends with an Esc Close hint. */
export function StudioMenu({
  trigger,
  spec,
  onOpenChange,
  align = "start",
  side = "bottom",
  title,
}: {
  trigger: ReactNode
  /** The items, or a function that builds them each time the menu opens. */
  spec: MenuSpec | (() => MenuSpec)
  onOpenChange?: (open: boolean) => void
  align?: "start" | "center" | "end"
  side?: "top" | "bottom" | "left" | "right"
  title?: string
}) {
  const [open, change] = useMenuOpen(onOpenChange)
  return (
    <DropdownMenu.Root modal={false} onOpenChange={change}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-studio-keep-text
          className={DROPDOWN_CONTENT}
          align={align}
          side={side}
          sideOffset={8}
          collisionPadding={12}
        >
          {title && (
            <DropdownMenu.Label className="px-3 pt-1.5 pb-1 text-compact text-text-3">
              {title}
            </DropdownMenu.Label>
          )}
          {open && <MenuBody ns={DropdownMenu} spec={typeof spec === "function" ? spec() : spec} />}
          <MenuFooter />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** A right-click menu. Shift F10 and the menu key open it from the keyboard. */
export function StudioContextMenu({
  children,
  spec,
  onOpenChange,
  title,
}: {
  children: ReactNode
  spec: MenuSpec | (() => MenuSpec)
  onOpenChange?: (open: boolean) => void
  title?: string
}) {
  const [open, change] = useMenuOpen(onOpenChange)
  return (
    <ContextMenu.Root modal={false} onOpenChange={change}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          data-studio-keep-text
          className={CONTEXT_CONTENT}
          collisionPadding={12}
          // A field an entry opened, as Rename does, keeps the focus.
          onCloseAutoFocus={(e) => isField(document.activeElement) && e.preventDefault()}
        >
          {title && (
            <ContextMenu.Label className="px-3 pt-1.5 pb-1 text-compact text-text-3">
              {title}
            </ContextMenu.Label>
          )}
          {open && <MenuBody ns={ContextMenu} spec={typeof spec === "function" ? spec() : spec} />}
          <MenuFooter />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
