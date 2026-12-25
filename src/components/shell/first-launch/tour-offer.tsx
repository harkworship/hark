/** The card that offers a tour once setup is done. */
import { useTourBlocked } from "@/engine/tour"
import { SparklesIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useSettingsStore } from "@/stores/settings-store"
import { closeCard } from "./focus"
import { startTour } from "./leave"

/** Offered once, right after setup. Either answer counts as the offer. */
export function TourOffer() {
  const blocked = useTourBlocked()
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-6">
      <section
        aria-labelledby="tour-offer-title"
        data-slot="tour-offer"
        className="pointer-events-auto flex w-[min(560px,100%)] items-center gap-4 rounded-card border border-card-edge bg-ink px-6 py-4 text-text shadow-[0_12px_32px_#00000066]"
      >
        <SparklesIcon aria-hidden className="size-6 shrink-0 text-text-2" />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 id="tour-offer-title" className="text-sm font-semibold">
            Hark is set up
          </h2>
          <p id="tour-offer-ask" className="text-compact text-text-2">
            {blocked ?? "Want a short walk around the live screen? Six stops, about a minute."}
          </p>
        </div>
        {/* Focus lands on Not now after setup, so the buttons carry the offer. */}
        <Button
          variant="ghost"
          aria-describedby="tour-offer-ask"
          onClick={() => closeCard(() => useSettingsStore.getState().setTourOffered(true))}
        >
          Not now
        </Button>
        <Button disabled={blocked !== null} aria-describedby="tour-offer-ask" onClick={startTour}>
          Take the tour
        </Button>
      </section>
    </div>
  )
}
