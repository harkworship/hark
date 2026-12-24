import { useRef } from "react"
import { cn } from "@/lib/utils"

/**
 * The field a name turns into while it's being changed. Enter or leaving the
 * field saves, Esc doesn't, and an empty name keeps the old one. Clicks and
 * keys stay in the field, so the card around it never acts on them.
 */
export function RenameField({
  name,
  onRename,
  onDone,
  className,
}: {
  name: string
  onRename: (name: string) => void
  /** `byKey` when Enter or Esc ended it, so focus is left nowhere. */
  onDone: (byKey: boolean) => void
  className?: string
}) {
  const byKey = useRef(false)
  return (
    <input
      // The field only exists while renaming, so it takes focus as it appears.
      autoFocus
      defaultValue={name}
      aria-label="Name"
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const typed = e.currentTarget.value.trim()
        if (typed && typed !== name) onRename(typed)
        onDone(byKey.current)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key !== "Enter" && e.key !== "Escape") return
        // The name takes focus back, and an Enter let through would press it.
        e.preventDefault()
        if (e.key === "Escape") e.currentTarget.value = name
        byKey.current = true
        e.currentTarget.blur()
      }}
      className={cn("outline-none focus-visible:shadow-focus", className)}
    />
  )
}

/** The name on a library card. While `editing` it's the field above. The card owns `editing`. */
export function CardName({
  name,
  editing,
  onRename,
  onDone,
  className,
}: {
  name: string
  editing: boolean
  onRename: (name: string) => void
  onDone: (byKey: boolean) => void
  className?: string
}) {
  if (!editing) return <span className={className}>{name}</span>
  return (
    <RenameField
      name={name}
      onRename={onRename}
      onDone={onDone}
      className={cn(
        "min-w-0 flex-1 rounded border border-action/60 bg-surface px-1 py-0.5 text-text",
        className,
      )}
    />
  )
}
