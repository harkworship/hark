import type { ComponentProps, ReactNode } from "react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"

/** The id of the open section's heading, which names the section for screen readers. */
export const SECTION_TITLE = "settings-section-title"

/** The open section's heading. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2
      id={SECTION_TITLE}
      className="font-display text-[28px] leading-tight font-semibold text-text tight:text-2xl"
    >
      {children}
    </h2>
  )
}

/** A section's heading and the line under it. */
export function SectionHead({ title, intro }: { title: string; intro: string }) {
  return (
    <div className="flex flex-col gap-1">
      <SectionTitle>{title}</SectionTitle>
      <p className="text-sm text-text-2">{intro}</p>
    </div>
  )
}

/** A raised card holding a group of settings. */
export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      className={cn(
        "flex flex-col gap-4 rounded-card bg-control px-5 py-5 short:gap-3 short:py-4 tight:py-3.5",
        className,
      )}
      {...props}
    />
  )
}

/** A thin rule between groups inside a card. */
export function Rule() {
  return <hr className="border-hairline" />
}

/** A card title with an optional line under it and something on the right. */
export function CardHead({
  title,
  detail,
  aside,
  id,
}: {
  title: string
  detail?: ReactNode
  aside?: ReactNode
  id?: string
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 id={id} className="text-base font-semibold text-text">
          {title}
        </h3>
        {detail && <p className="text-compact text-text-2">{detail}</p>}
      </div>
      {aside}
    </div>
  )
}

/**
 * A setting with its name and explanation on the left and a control (usually
 * a switch) on the right. The label points at the control so clicking the text
 * works too.
 */
export function SwitchRow({
  id,
  title,
  detail,
  children,
}: {
  id: string
  title: string
  detail?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id} className="cursor-pointer text-sm font-semibold text-text">
          {title}
        </label>
        {detail && <div className="text-compact text-text-2">{detail}</div>}
      </div>
      {children}
    </div>
  )
}

/** A small field label. */
export function FieldLabel({ className, ...props }: ComponentProps<"label">) {
  return <label className={cn("text-compact font-medium text-text-2", className)} {...props} />
}

/** A labelled control. `action` sits at the end of the label's row. */
export function Field({
  id,
  label,
  action,
  children,
}: {
  id: string
  label: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 short:gap-1.5">
      {action ? (
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          {action}
        </div>
      ) : (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      )}
      {children}
    </div>
  )
}

/** A select over `[value, label]` pairs. */
export function Choice<T extends string>({
  id,
  value,
  options,
  disabled,
  describedBy,
  onChange,
}: {
  id: string
  value: T
  options: [T, string][]
  disabled: boolean
  /** The id of a line that says why it is disabled. */
  describedBy?: string
  onChange: (value: T) => void
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
      <SelectTrigger id={id} aria-describedby={describedBy} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map(([v, label]) => (
          <SelectItem key={v} value={v}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
