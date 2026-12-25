/** The library drawer on the left, the side panel on the right, and what fills them. */
import type { ComponentProps, ReactNode } from "react"
import { ChevronLeftIcon, XIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tip } from "./tip"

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
    // Room above the first one for its button's press area, which the scroller would cut.
    <section className={cn("mt-5 first:mt-1.5", className)}>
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
