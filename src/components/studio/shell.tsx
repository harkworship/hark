/**
 * The Studio shell, shared by the Slides, Theme and Song designers: top bar,
 * left rail, library drawer, side panel, the dark stage card, the hint row,
 * toolbar buttons and menus with key hints.
 */
import { useState, type ComponentProps, type ReactNode } from "react"
import { ContextMenu, DropdownMenu, Popover, Tooltip as TooltipPrimitive } from "radix-ui"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  EyeIcon,
  RedoIcon,
  TriangleAlertIcon,
  UndoIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import { RenameField } from "@/components/ui/rename-field"
import { isField } from "@/engine/key-focus"
import { useReachesRoom } from "@/stores/reaches-room"

// Tooltips

/** A tooltip that opens above its trigger, so it never covers the tiles below. */
export function Tip({
  label,
  children,
  side = "top",
}: {
  label: ReactNode
  children: ReactNode
  side?: "top" | "bottom" | "left" | "right"
}) {
  return (
    <TooltipPrimitive.Root delayDuration={350}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="z-[70] max-w-xs rounded-chip bg-chalk px-3 py-1.5 text-compact font-medium text-ink shadow-lifted"
        >
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  )
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-6 items-center rounded-sm bg-control px-2 font-sans text-compact font-medium text-text-2",
        className,
      )}
    >
      {children}
    </kbd>
  )
}

// Top bar

const SAVE_LABEL = {
  saved: "All changes saved",
  saving: "Saving",
  trial: "Trial not saved",
  failed: "Not saved",
  unsaved: "Unsaved changes",
} as const

/** Says the room sees what is being edited. Amber while no screen is on to show it. */
function AirPill({
  testid,
  title,
  words,
  more,
}: {
  testid: string
  title: string
  words: string
  more: string
}) {
  const pill =
    "flex h-7 items-center gap-1.5 rounded-full px-3 text-compact font-semibold whitespace-nowrap"
  if (!useReachesRoom()) {
    return (
      <span data-testid={testid} title={ROOM_OFF_WHY} className={cn(pill, "bg-ink text-text")}>
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
        Room screen off
      </span>
    )
  }
  return (
    <span data-testid={testid} title={title} className={cn(pill, "bg-live text-on-live")}>
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-on-live" />
      {words}
      {/* Below 1280px the bar has no room for the rest. The tooltip and
          screen readers still get it. */}
      <span className="-ml-1.5 max-xl:sr-only">: {more}</span>
    </span>
  )
}

export function StudioTopBar({
  name,
  onRename,
  status,
  onBack,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  saveState,
  onPreview,
  onDone,
  doneDisabledReason,
  doneLabel = "Done",
  warning,
  onScreen,
  deckOnAir,
  children,
}: {
  name: string
  onRename: (name: string) => void
  status: string
  onBack: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  /**
   * "trial" means a change is on show but not saved, such as a template on trial.
   * "unsaved" is for designers that save on a button rather than as you go.
   */
  saveState: keyof typeof SAVE_LABEL
  /** Leave it out to hide Preview. */
  onPreview?: () => void
  onDone: () => void
  /** When set, Done is disabled and this explains why. */
  doneDisabledReason?: string | null
  doneLabel?: string
  /** An amber note beside the save state, such as "1 hard-to-read verse". */
  warning?: string | null
  /** True while edits show on the room screen as they are made. */
  onScreen?: boolean
  /** True while the deck being edited is on air. Its edits wait for the next slide. */
  deckOnAir?: boolean
  /** Extra controls in the middle group, after Undo and Redo. */
  children?: ReactNode
}) {
  const done = (
    <Button
      onClick={onDone}
      disabled={!!doneDisabledReason}
      // The Booth canvas is darker, so a held Done gets a lighter label to stay readable.
      className="booth:disabled:border-control-line booth:disabled:text-field-edge"
      aria-describedby={doneDisabledReason ? "studio-done-why" : undefined}
    >
      <CheckIcon />
      {doneLabel}
    </Button>
  )
  return (
    <header className="grid h-[72px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 px-4">
      <div className="flex min-w-0 items-center gap-3">
        <Tip label="Back to the service" side="bottom">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-text outline-none hover:bg-control focus-visible:shadow-focus"
          >
            <ChevronLeftIcon className="size-5" />
          </button>
        </Tip>
        <div className="min-w-0">
          <NameField name={name} onRename={onRename} />
          <p className="truncate text-compact text-on-canvas-muted">{status}</p>
        </div>
      </div>
      <div
        className="flex items-center gap-1 rounded-full bg-ink p-1"
        role="group"
        aria-label="History"
      >
        <Tip label="Ctrl Z" side="bottom">
          <Button
            variant="secondary"
            size="sm"
            className="border-transparent"
            onClick={onUndo}
            disabled={!canUndo}
          >
            <UndoIcon />
            Undo
          </Button>
        </Tip>
        <Tip label="Ctrl Shift Z" side="bottom">
          <Button
            variant="secondary"
            size="sm"
            className="border-transparent"
            onClick={onRedo}
            disabled={!canRedo}
          >
            <RedoIcon />
            Redo
          </Button>
        </Tip>
        {children}
      </div>
      <div className="flex items-center justify-end gap-3">
        {onScreen && (
          <AirPill
            testid="on-screen-now"
            title="On screen now: edits show live"
            words="On screen now"
            more="edits show live"
          />
        )}
        {deckOnAir && (
          <AirPill
            testid="deck-on-air"
            title="On air now: changes show when the slide changes"
            words="On air"
            more="changes show when the slide changes"
          />
        )}
        {warning && (
          <span className="flex items-center gap-1.5 text-compact text-on-canvas">
            <span aria-hidden className="size-2 rounded-full bg-warning" />
            {warning}
          </span>
        )}
        <span
          className="flex items-center gap-1.5 text-compact whitespace-nowrap text-on-canvas"
          role="status"
        >
          {saveState === "saved" ? (
            <CheckIcon className="size-4" />
          ) : saveState === "saving" ? (
            <Loader />
          ) : saveState === "failed" ? (
            <TriangleAlertIcon className="size-4 text-warning" />
          ) : (
            <CircleDashedIcon className="size-4" />
          )}
          {SAVE_LABEL[saveState]}
        </span>
        {onPreview && (
          <Button variant="secondary" className="border-transparent bg-ink" onClick={onPreview}>
            <EyeIcon />
            Preview
          </Button>
        )}
        {doneDisabledReason ? (
          <Tip label={doneDisabledReason} side="bottom">
            <span tabIndex={0} className="rounded-full outline-none focus-visible:shadow-focus">
              {done}
              <span id="studio-done-why" className="sr-only">
                {doneDisabledReason}
              </span>
            </span>
          </Tip>
        ) : (
          done
        )}
      </div>
    </header>
  )
}

/** The deck name. Click to rename, Enter or leaving the field saves, Esc cancels. */
function NameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false)
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="block max-w-full truncate rounded-sm text-left font-display text-[22px] leading-7 font-semibold text-on-canvas outline-none hover:underline focus-visible:shadow-focus"
        aria-label={`Name: ${name}. Rename`}
      >
        {name || "Untitled"}
      </button>
    )
  }
  return (
    <RenameField
      name={name}
      onRename={onRename}
      onDone={() => setEditing(false)}
      className="h-7 w-64 rounded-sm bg-chalk px-2 font-display text-[22px] font-semibold text-ink"
    />
  )
}

// Rail

export interface RailTab<T extends string> {
  id: T
  label: string
  icon: LucideIcon
}

export function StudioRail<T extends string>({
  tabs,
  value,
  open,
  onSelect,
}: {
  tabs: RailTab<T>[]
  value: T
  /** False while the drawer is folded, so no tab looks picked. */
  open: boolean
  onSelect: (id: T) => void
}) {
  return (
    <nav
      aria-label="Library"
      className="flex w-[88px] shrink-0 flex-col gap-1 rounded-card bg-surface p-1.5 pt-3"
    >
      {tabs.map((t) => {
        const on = open && t.id === value
        const Icon = t.icon
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={on}
            aria-controls="studio-drawer"
            onClick={() => onSelect(t.id)}
            className={cn(
              "relative flex h-16 flex-col items-center justify-center gap-1 rounded-xl text-compact text-text-3 outline-none hover:bg-control hover:text-text focus-visible:shadow-focus",
              on && "bg-control text-text",
            )}
          >
            {on && (
              <span
                aria-hidden
                className="absolute top-1/2 -left-1.5 h-5 w-[3px] -translate-y-1/2 rounded-full bg-chalk"
              />
            )}
            <Icon className="size-5" aria-hidden />
            {t.label}
          </button>
        )
      })}
    </nav>
  )
}

// Drawer and side panel

export function StudioDrawer({
  title,
  onCollapse,
  children,
}: {
  title: string
  onCollapse: () => void
  children: ReactNode
}) {
  return (
    <section
      id="studio-drawer"
      aria-label={title}
      className="flex w-[320px] shrink-0 flex-col overflow-hidden rounded-card bg-surface text-text"
    >
      <div className="flex h-16 shrink-0 items-center justify-between px-4">
        <h2 className="font-display text-[22px] font-semibold">{title}</h2>
        <Tip label="Fold the library away">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={onCollapse}
            aria-label="Fold the library away"
          >
            <ChevronLeftIcon />
          </Button>
        </Tip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
    </section>
  )
}

/** Deep settings on the right. Opening one folds the drawer. */
export function SidePanel({
  title,
  onClose,
  children,
  footer,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <aside
      aria-label={title}
      data-studio-keep-text
      className="flex w-[320px] shrink-0 flex-col overflow-hidden rounded-card bg-surface text-text"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex h-16 shrink-0 items-center justify-between px-4">
        <h2 className="font-display text-[22px] font-semibold">{title}</h2>
        <Button variant="outline" size="icon-sm" onClick={onClose} aria-label={`Close ${title}`}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
      {footer && <div className="shrink-0 border-t border-hairline px-4 py-3">{footer}</div>}
    </aside>
  )
}

export function Section({
  title,
  action,
  children,
  className,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("mt-5 first:mt-1", className)}>
      <div className="mb-2.5 flex items-center justify-between">
        <h3 className="text-[14px] font-semibold text-text">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Helper({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-compact text-text-3">{children}</p>
}

/** A round filter chip. White when picked. */
export function Chip({
  on,
  children,
  ...props
}: { on?: boolean; children: ReactNode } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-pressed={on}
      {...props}
      className={cn(
        "h-9 shrink-0 rounded-full bg-control px-3.5 text-compact font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus",
        on && "bg-chalk text-ink hover:bg-chalk",
        props.className,
      )}
    >
      {children}
    </button>
  )
}

// Stage

/**
 * Key hints, most useful first. Each hint stays on one line, and hints that
 * don't fit wrap to a second line the row clips away, so a narrow row shows
 * fewer hints and never half of one.
 */
export function HintRow({ hints }: { hints: [key: string, label: string][] }) {
  return (
    <div
      data-hint-row
      className="flex h-8 min-w-0 flex-1 flex-wrap gap-x-4 overflow-hidden text-compact text-text-2"
      aria-hidden
    >
      {hints.map(([k, label]) => (
        <span key={k + label} className="flex h-8 shrink-0 items-center gap-2 whitespace-nowrap">
          <Kbd>{k}</Kbd>
          {label}
        </span>
      ))}
    </div>
  )
}

// Toolbar

/** The floating toolbar's container. */
export function FloatingBar({
  children,
  label,
  className,
}: {
  children: ReactNode
  label: string
  className?: string
}) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      data-studio-keep-text
      aria-orientation="horizontal"
      onKeyDown={rovingKeys}
      className={cn(
        "pointer-events-auto flex h-[52px] items-center gap-0.5 rounded-full border border-hairline bg-control p-1.5 text-text shadow-lifted",
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Left and Right move focus across a toolbar, as a toolbar should. */
function rovingKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
  const t = e.target as HTMLElement
  if (t.tagName === "INPUT") return
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),input")]
  const i = items.indexOf(t)
  if (i === -1) return
  e.preventDefault()
  e.stopPropagation()
  // Tools folded away on a narrow stage are not shown and take no focus, so
  // step past them to the next one that does.
  const d = e.key === "ArrowRight" ? 1 : -1
  for (let n = 1; n < items.length; n++) {
    const next = items[(((i + d * n) % items.length) + items.length) % items.length]!
    next.focus()
    if (document.activeElement === next) return
  }
}

export function BarDivider() {
  return <span aria-hidden className="mx-1 h-6 w-px bg-hairline" />
}

export const ToolButton = function ToolButton({
  label,
  tip,
  icon: Icon,
  pressed,
  children,
  className,
  ...props
}: {
  label: string
  /** Tooltip, when it should say more than the label. */
  tip?: string
  icon?: LucideIcon
  pressed?: boolean
  children?: ReactNode
} & ComponentProps<"button">) {
  const btn = (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      {...props}
      className={cn(
        "flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[14px] font-medium text-text outline-none hover:bg-control-hover focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-40",
        !children && "w-10 px-0",
        pressed && "bg-chalk text-ink hover:bg-chalk",
        className,
      )}
    >
      {Icon && <Icon className="size-[18px]" aria-hidden />}
      {children}
    </button>
  )
  return <Tip label={tip ?? label}>{btn}</Tip>
}

// Menus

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
  "flex h-9 cursor-default items-center gap-3 rounded-sm px-3 text-[14px] text-text outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-control-hover"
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
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu.Root
      modal={false}
      onOpenChange={(o) => {
        setOpen(o)
        onOpenChange?.(o)
      }}
    >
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
  const [open, setOpen] = useState(false)
  return (
    <ContextMenu.Root
      modal={false}
      onOpenChange={(o) => {
        setOpen(o)
        onOpenChange?.(o)
      }}
    >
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

/** A small Mono popover under a toolbar button, for quick settings. */
export function StudioPopover({
  trigger,
  label,
  children,
  align = "center",
  className,
  onOpenChange,
}: {
  trigger: ReactNode
  label: string
  children: ReactNode
  align?: "start" | "center" | "end"
  className?: string
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <Popover.Root onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          data-studio-keep-text
          side="bottom"
          align={align}
          sideOffset={8}
          collisionPadding={12}
          className={cn(
            "z-[60] max-h-(--radix-popover-content-available-height) w-72 overflow-y-auto overscroll-contain rounded-lg border border-hairline bg-control p-4 text-text shadow-lifted outline-none",
            className,
          )}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
