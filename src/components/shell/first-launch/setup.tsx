/** First launch: the welcome or the current setup step, then the offer of a tour. */
import { useSettingsStore } from "@/stores/settings-store"
import { useSetup, tourOffer, setup } from "@/engine/first-launch"
import { useTour } from "@/engine/tour"
import { useSetupCovers } from "@/engine/setup-covers"
import { useRef, useEffect } from "react"
import { default as markUrl } from "@/assets/brand/hark-mark.svg"
import { Button } from "@/components/ui/button"
import { TourOffer } from "./tour-offer"
import { takeFocus, closeCard } from "./focus"
import { finishFromElsewhere } from "./leave"
import { StepBar } from "./layout"
import { Welcome } from "./welcome"
import { MicStep } from "./mic-step"
import { HearingStep } from "./hearing-step"
import { LibraryStep } from "./library-step"
import { KeysStep } from "./keys-step"
import { TryStep } from "./try-step"

/**
 * First launch: a window of its own, over the whole app, with a welcome and
 * five steps. It goes once the operator opens Hark from Try it, and right
 * after that the tour starts, once. If something blocks it, it is offered instead.
 */
export function FirstLaunch() {
  const done = useSettingsStore((s) => s.setupDone)
  const offered = useSettingsStore((s) => s.tourOffered)
  const finished = useSetup((s) => s.finished)
  const touring = useTour((s) => s.steps !== null)
  const covering = useSetupCovers()
  if (touring) return null
  if (tourOffer(done, offered, finished)) return <TourOffer />
  if (!covering) return null
  return <Setup />
}

function Setup() {
  const stage = useSetup((s) => s.stage)
  const root = useRef<HTMLDivElement | null>(null)
  const first = useRef(true)

  // Each screen has its own heading, and a screen reader starts at it.
  useEffect(() => {
    const heading = root.current?.querySelector<HTMLElement>("[data-setup-heading]") ?? null
    if (first.current) {
      first.current = false
      takeFocus(heading)
    } else heading?.focus()
  }, [stage])

  return (
    // A dialog that is modal: while it shows, the app's shortcuts stay quiet.
    <div
      ref={(el) => {
        root.current = el
        return finishFromElsewhere(el)
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-title"
      data-slot="first-launch"
      className="absolute inset-0 z-50 flex animate-in flex-col bg-canvas text-on-canvas duration-(--duration-fast) fade-in-0"
    >
      <header className="grid h-24 shrink-0 grid-cols-[1fr_auto_1fr] items-start gap-6 px-10 pt-6 low:h-20 low:px-8 short:h-16 short:pt-4 tight:h-14 tight:pt-3">
        <div className="flex items-center gap-2.5">
          <img src={markUrl} alt="" className="size-8 shrink-0 short:size-7" draggable={false} />
          <span className="font-display text-2xl font-semibold short:text-xl">Hark</span>
        </div>
        {stage === "welcome" ? <span /> : <StepBar stage={stage} />}
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-end text-on-canvas-muted hover:bg-on-canvas/10 hover:text-on-canvas active:bg-on-canvas/10"
          onClick={() => closeCard(() => setup.hide())}
        >
          Skip setup for now
        </Button>
      </header>
      {stage === "welcome" ? (
        <Welcome />
      ) : stage === "mic" ? (
        <MicStep />
      ) : stage === "speech" ? (
        <HearingStep />
      ) : stage === "library" ? (
        <LibraryStep />
      ) : stage === "keys" ? (
        <KeysStep />
      ) : (
        <TryStep />
      )}
    </div>
  )
}
