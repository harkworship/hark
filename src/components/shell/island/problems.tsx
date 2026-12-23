/** The cards under the row that say what went wrong. */
import { useIsland, island } from "@/engine/island"
import {
  AlertCircleIcon,
  MicIcon,
  ChevronUpIcon,
  TvIcon,
  TriangleAlertIcon,
  RotateCcwIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useUiStore } from "@/stores/ui-store"
import { keepFocus, focusHoldsKeys } from "@/engine/key-focus"
import type { LostScreen } from "@/engine/island"
import { retryScreen } from "@/engine/screen-watch"

export function ProblemCard() {
  const problem = useIsland((s) => s.problem)
  if (!problem) return null

  return (
    // The alarm line reads it out, so this is not an alert of its own.
    <div className="mx-4 flex items-center gap-4 border-t border-hairline py-4">
      <AlertCircleIcon aria-hidden className="size-5 shrink-0 self-start text-warning" />
      <div className="min-w-0 flex-1">
        <p className="font-display text-lg leading-tight font-semibold text-warning">
          {problem.title}
        </p>
        <p className="text-sm text-text-2">{problem.detail}</p>
      </div>
      {problem.action && (
        <Button onClick={problem.action.run}>
          <MicIcon />
          {problem.action.label}
        </Button>
      )}
      <Button variant="secondary" onClick={island.toggleProblem}>
        <ChevronUpIcon />
        Hide
      </Button>
    </div>
  )
}

/**
 * A screen's display went away. Hark only knows the display is missing and
 * what On screen held when it noticed, so that is what it says. Room and
 * stage each get their part, and the operator can fix either first.
 */
export function ScreenLostCard() {
  const lost = useIsland((s) => s.screenLost)
  if (!lost) return null
  return (
    <div
      ref={keepFocusWhenGone}
      role="alert"
      className="mx-4 flex flex-col gap-4 border-t border-hairline py-4"
    >
      {lost.screens.map((l) => (
        <LostPart key={l.screen} lost={l} />
      ))}
      <div className="flex items-center justify-end gap-2">
        <Button
          onClick={() =>
            useUiStore
              .getState()
              .openScreens(lost.screens[0]?.screen === "stage" ? "stage" : "main")
          }
        >
          <TvIcon />
          Choose screen
        </Button>
        <Button variant="secondary" onClick={(e) => hideLostDetails(e.currentTarget)}>
          <ChevronUpIcon />
          Hide details
        </Button>
      </div>
    </div>
  )
}

/**
 * Ref callback for the lost-screen card and each part of it. The screen poll
 * can clear the card or one part while the operator has tabbed to a button in
 * it. When that happens focus would drop to the page, where Space is Take, so
 * it goes to the top bar's home control instead. It is a module-level function
 * so React only calls it on mount, and runs the cleanup on unmount while the
 * node is still in the document.
 */
function keepFocusWhenGone(el: HTMLElement | null) {
  if (!el) return
  return () => {
    if (!el.contains(document.activeElement)) return
    const home = document.querySelector<HTMLElement>("[data-focus-home]")
    if (home) keepFocus(home, focusHoldsKeys())
  }
}

/**
 * Hide the lost-screen card. Its Hide details button goes with it, so focus
 * moves to the lost pill that stays. Without this it drops to the page,
 * where the next Space is Take.
 */
function hideLostDetails(from: HTMLElement) {
  const held = focusHoldsKeys()
  const pill = from
    .closest('[data-slot="island"]')
    ?.querySelector<HTMLElement>("button[aria-expanded]")
  if (pill) keepFocus(pill, held)
  island.toggleScreenLost()
}

/** What the card says about one screen, by why it is in trouble. */
function lostCopy(l: LostScreen): { title: string; lines: string[] } {
  const what = l.screen === "live" ? "projector" : "stage screen"
  if (l.why === "unsure") {
    return {
      title: `One of the two ${l.name} displays went`,
      lines: [
        `They look the same to Hark, so it can't tell which one went or whether the ${what} is still showing.`,
        `Check both, then choose the screen again.`,
      ],
    }
  }
  if (l.why === "unconfirmed") {
    return {
      title: `Hark couldn't confirm the ${what} is on ${l.name}`,
      lines: [
        `${l.name} is connected, but the window wasn't read back on it.`,
        `Try again, or choose the screen again.`,
      ],
    }
  }
  return {
    title: `Hark can't find ${l.name}`,
    lines: [
      `The display is missing from this computer, so Hark can't check what the ${what} shows.`,
      `Check the cable and that the ${what} is on, then choose the screen again.`,
    ],
  }
}

function LostPart({ lost }: { lost: LostScreen }) {
  const { title, lines } = lostCopy(lost)
  return (
    <div ref={keepFocusWhenGone} className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg leading-tight font-semibold text-warning">{title}</p>
          <p className="text-sm text-text-2">{lines[0]}</p>
          <p className="mt-1 text-sm text-text-2">{lines[1]}</p>
        </div>
      </div>
      {(lost.onScreen || lost.why === "unconfirmed") && (
        <div className="flex items-center gap-3 pl-8">
          {lost.onScreen && (
            <div className="flex min-w-0 items-center gap-3">
              <span
                aria-hidden
                className="flex h-10 w-16 shrink-0 flex-col justify-center gap-1 rounded-md border border-hairline bg-control px-3 opacity-70"
              >
                <span className="h-0.5 rounded-full bg-text-3" />
                <span className="h-0.5 w-3/4 rounded-full bg-text-3" />
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="text-xs text-text-2">
                  {lost.kept ? "On screen when Hark noticed" : "Last sent"}
                </span>
                <span className="truncate text-sm font-semibold" title={lost.onScreen}>
                  {lost.onScreen}
                </span>
              </span>
            </div>
          )}
          {lost.why === "unconfirmed" && (
            <Button variant="outline" className="ml-auto" onClick={() => retryScreen(lost.screen)}>
              <RotateCcwIcon />
              Try again
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
