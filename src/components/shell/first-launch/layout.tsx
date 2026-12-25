/** The card every setup step sits in, with its steps bar. */
import { STAGES, setup, type SetupStage } from "@/engine/first-launch"
import { cn } from "@/lib/utils"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { ChevronLeftIcon } from "lucide-react"

type Step = Exclude<SetupStage, "welcome">

const STEP_NAMES: Record<Step, string> = {
  mic: "Microphone",
  speech: "Hearing",
  library: "Bibles and songs",
  keys: "Keys",
  try: "Try it",
}

/** The five steps across the top, done and current in ink, the rest pale. */
export function StepBar({ stage }: { stage: Step }) {
  const at = STAGES.indexOf(stage)
  const steps = STAGES.slice(1) as Step[]
  return (
    <ol aria-label="Setup steps" className="flex w-[min(740px,52vw)] gap-2.5 pt-2">
      {steps.map((s, i) => {
        const n = i + 1
        const done = at > n
        const current = at === n
        return (
          <li
            key={s}
            data-step={n}
            aria-current={current ? "step" : undefined}
            className="flex min-w-0 flex-1 flex-col gap-2"
          >
            <span
              aria-hidden
              className={cn(
                "h-[3px] rounded-full",
                done || current ? "bg-on-canvas" : "bg-on-canvas/15",
              )}
            />
            <span
              className={cn(
                "truncate text-sm short:text-compact",
                current
                  ? "font-semibold text-on-canvas"
                  : done
                    ? "text-on-canvas"
                    : "text-on-canvas-muted",
              )}
            >
              {STEP_NAMES[s]}
              {done && <span className="sr-only">, done</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** A soft Glacier light in a black card's top edge. Painted once, it never moves. */
export function Glow() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(45%_60%_at_58%_0%,color-mix(in_oklab,var(--color-hear)_17%,transparent),transparent)]"
    />
  )
}

/** The black card on the right of each step. */
export const CARD =
  "relative isolate flex min-h-0 flex-col overflow-hidden rounded-card bg-surface p-8 text-text short:p-6 tight:p-5"

/** The words and the card side by side, the card a little wider. */
export const COLUMNS =
  "grid h-full w-full max-w-[1248px] grid-cols-[minmax(0,400fr)_minmax(0,776fr)] items-center gap-x-[72px] low:gap-x-12"

/**
 * A step: its words on the left, its card on the right, and Back and the next
 * action along the bottom.
 */
export function Layout({
  n,
  title,
  intro,
  card,
  below,
  back,
  hint,
  action,
}: {
  n: number
  title: string
  intro: ReactNode
  card: ReactNode
  below?: ReactNode
  back?: SetupStage
  hint?: string | null
  action: ReactNode
}) {
  return (
    <>
      <main className="flex min-h-0 flex-1 justify-center px-10 low:px-8">
        <div className={COLUMNS}>
          <div className="flex flex-col gap-4 short:gap-3 tight:gap-2">
            <p className="text-sm font-semibold text-on-canvas-muted">Step {n} of 5</p>
            <h2
              id="setup-title"
              data-setup-heading
              tabIndex={-1}
              className="font-display text-[64px] leading-[1.02] font-semibold tracking-tight outline-none focus-visible:shadow-none low:text-[56px] short:text-5xl tight:text-4xl"
            >
              {title}
            </h2>
            <p className="text-lg leading-relaxed text-on-canvas-muted short:text-base">{intro}</p>
          </div>
          <div className="flex max-h-full min-h-0 flex-col gap-4 py-3 short:gap-3">
            {card}
            {below}
          </div>
        </div>
      </main>
      <footer className="flex h-24 shrink-0 items-center gap-5 px-10 low:h-20 low:px-8 short:h-16 tight:h-14">
        {back && (
          <Button
            variant="secondary"
            size="lg"
            className="short:h-10"
            onClick={() => setup.goto(back)}
          >
            <ChevronLeftIcon />
            Back
          </Button>
        )}
        <span className="flex-1" />
        {hint && <p className="text-sm text-on-canvas-muted">{hint}</p>}
        {action}
      </footer>
    </>
  )
}

/** A small heading row inside a card, with a count at its right. */
export function CardHead({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      <span className="text-compact text-text-2">{count} installed</span>
    </div>
  )
}
