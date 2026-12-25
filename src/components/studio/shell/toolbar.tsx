/** The floating toolbar over the stage, its buttons and popovers, and the key hints below. */
import type { ComponentProps, ReactNode } from "react"
import { Popover } from "radix-ui"
import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Kbd } from "@/components/ui/kbd"
import { Tip } from "./tip"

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
    // WebKit draws no ring for a move from code after a click, unless asked to.
    next.focus({ focusVisible: true })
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
