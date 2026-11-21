import { Fragment, useRef } from "react"
import { cn } from "@/lib/utils"

/** Key hints at the foot of the finder and the picker. */
export function Hints({ items }: { items: [keys: string, label: string][] }) {
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-text-2">
      {items.map(([keys, label], i) => (
        <Fragment key={label}>
          {i > 0 && <span aria-hidden>·</span>}
          <span className="whitespace-nowrap">
            <kbd className="font-sans font-semibold text-text">{keys}</kbd> {label}
          </span>
        </Fragment>
      ))}
    </p>
  )
}

/**
 * A row of pill choices, one picked. Arrow keys move the pick from the pill
 * with focus, as in any radio group. The picked pill is solid white, the Mono
 * selection. With `keepFocus`, a click leaves focus where it was, so the
 * operator can carry on typing in the field above.
 */
export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
  keepFocus = false,
  className,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  keepFocus?: boolean
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className={cn("flex flex-wrap items-center gap-1", className)}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
        if (!d) return
        e.preventDefault()
        e.stopPropagation()
        // Move from the pill with focus. A choice may take a moment to land in
        // `value`, and a second press must not count from the old one again.
        const focused = (e.target as HTMLElement).dataset.value
        const held = options.findIndex((o) => String(o.value) === focused)
        const at = held >= 0 ? held : options.findIndex((o) => o.value === value)
        const next = options[(at + d + options.length) % options.length]!
        onChange(next.value)
        ref.current?.querySelector<HTMLElement>(`[data-value="${next.value}"]`)?.focus()
      }}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-value={o.value}
            onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-8 rounded-full px-3.5 text-compact font-semibold transition-colors outline-none focus-visible:shadow-focus",
              on ? "bg-sel text-sel-text" : "bg-control text-text-2 hover:text-text",
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
