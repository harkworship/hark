/** Rows and notes more than one setup step uses. */
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { RadioGroupItem } from "@/components/ui/radio-group"
import { TriangleAlertIcon, RotateCcwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"

/** One of Hearing's two choices: the radio, what it means, and what opens under it. */
export function Choice({
  value,
  chosen,
  title,
  detail,
  points,
  children,
}: {
  value: string
  chosen: boolean
  title: string
  detail: string
  points: string[]
  children?: ReactNode
}) {
  return (
    <div
      data-chosen={chosen}
      data-choice={value}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-card bg-surface p-6 text-text short:gap-2 short:p-5 tight:p-4",
        chosen && "ring-2 ring-sel-edge",
      )}
    >
      <div className="flex items-center gap-3">
        <RadioGroupItem id={`speech-${value}`} value={value} />
        <label htmlFor={`speech-${value}`} className="cursor-pointer text-base font-semibold">
          {title}
        </label>
      </div>
      <p className="text-sm text-text-2">{detail}</p>
      <p className="flex flex-wrap gap-x-3 text-sm font-semibold tight:hidden">
        {points.map((p) => (
          <span key={p}>{p}</span>
        ))}
      </p>
      {children}
    </div>
  )
}

/** Amber, with what to do about it. */
export function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="flex items-start gap-2 text-sm text-warning">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{text}</span>
      </p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcwIcon />
        Try again
      </Button>
    </div>
  )
}
