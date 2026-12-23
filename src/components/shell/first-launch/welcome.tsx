/** The first card: what Hark does, in three lines. */
import { useTourBlocked } from "@/engine/tour"
import { Button } from "@/components/ui/button"
import { setup } from "@/engine/first-launch"
import { PlayIcon } from "lucide-react"
import { default as soundUrl } from "@/assets/brand/object-sound.svg"
import { default as foundUrl } from "@/assets/brand/object-found.svg"
import { default as screenUrl } from "@/assets/brand/object-screen.svg"
import type { ReactNode } from "react"
import { COLUMNS, Glow } from "./layout"
import { startTour } from "./leave"

/** A still wave for the welcome, as Hark draws one while it hears. */
const WELCOME_WAVE = Array.from({ length: 56 }, (_, i) =>
  Math.round(30 + 60 * Math.abs(Math.sin(i * 0.7)) * Math.abs(Math.cos(i * 0.17))),
)

export function Welcome() {
  const blocked = useTourBlocked()
  return (
    <main className="flex min-h-0 flex-1 justify-center px-10 pb-24 low:px-8 low:pb-20 short:pb-12 tight:pb-8">
      <div className={COLUMNS}>
        <div className="flex flex-col items-start">
          <h2
            id="setup-title"
            data-setup-heading
            tabIndex={-1}
            className="font-display text-[88px] leading-[0.95] font-semibold tracking-tight outline-none focus-visible:shadow-none low:text-7xl short:text-6xl tight:text-5xl"
          >
            Welcome to Hark
          </h2>
          <p className="mt-6 text-lg leading-relaxed text-on-canvas-muted short:mt-4 short:text-base">
            Hark listens to the sermon and has the verse ready before the preacher finishes saying
            it.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3 short:mt-5">
            <Button size="lg" onClick={() => setup.goto("mic")}>
              Set up Hark
            </Button>
            <Button
              variant="secondary"
              size="lg"
              disabled={blocked !== null}
              title={blocked ?? undefined}
              onClick={startTour}
            >
              <PlayIcon />
              Take the tour first
            </Button>
          </div>
          <p className="mt-4 text-sm text-on-canvas-muted">
            Takes about two minutes. You can change everything later in Settings.
          </p>
        </div>
        <section
          data-slot="first-launch-card"
          className="relative isolate overflow-hidden rounded-card bg-surface px-8 text-text short:px-6"
        >
          <Glow />
          <ol className="flex flex-col divide-y divide-hairline">
            <HowRow n={1} art={soundUrl} title="It listens">
              <span aria-hidden className="flex h-6 items-center gap-[3px]">
                {WELCOME_WAVE.map((h, i) => (
                  <span
                    key={i}
                    style={{ height: `${h}%` }}
                    className="w-[3px] rounded-full bg-hear"
                  />
                ))}
              </span>
              <span className="text-sm text-text-2">“…turn with me to John chapter three…”</span>
            </HowRow>
            <HowRow n={2} art={foundUrl} title="It finds the verse">
              <span className="flex items-baseline gap-3">
                <span className="text-sm font-semibold text-hear">Hark found it</span>
                <span className="text-base font-semibold">John 3:16</span>
              </span>
              <span className="text-sm text-text-2">
                It waits in Preview, where only you can see it.
              </span>
            </HowRow>
            <HowRow n={3} art={screenUrl} title="You show it">
              <span className="text-sm text-text-2">
                Nothing goes on screen until you press Show.
              </span>
            </HowRow>
          </ol>
        </section>
      </div>
    </main>
  )
}

function HowRow({
  n,
  art,
  title,
  children,
}: {
  n: number
  art: string
  title: string
  children: ReactNode
}) {
  return (
    <li className="flex items-center gap-7 py-8 short:py-5 tight:py-4">
      <img
        src={art}
        alt=""
        draggable={false}
        className="size-16 shrink-0 short:size-12 tight:size-10"
      />
      <span className="flex min-w-0 flex-col gap-1.5">
        <span className="font-display text-3xl leading-tight font-semibold short:text-2xl">
          <span className="mr-3">{n}</span>
          {title}
        </span>
        {children}
      </span>
    </li>
  )
}
