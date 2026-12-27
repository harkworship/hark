/** The island itself: its shape, and which parts are in it now. */
import { useRemoteStore } from "@/stores/remote-store"
import { useDesks } from "@/desks/store"
import { useSettingsStore } from "@/stores/settings-store"
import { useState, useCallback } from "react"
import { cn } from "@/lib/utils"
import { createPortal } from "react-dom"
import { island, useIsland } from "@/engine/island"
import { useSetupCovers } from "@/engine/setup-covers"
import { Notices } from "../notices"
import { StatusRow } from "./status-row"
import { ProblemCard, ScreenLostCard } from "./problems"
import { HeardCard } from "./heard-card"

/**
 * The widest the status row gets. The top bar keeps a slot this wide, so its
 * sides never run under the island. Below 1280 px each side is four circles
 * wide (184 px) with 8 px beside the slot, which leaves 608 px at the 1024 px
 * minimum. The phone's Remote button and the sound background's each add a
 * circle on the right, so the slot gives up room there and moves left (see
 * BESIDE_EXTRA). From 1280 to
 * 1365 px it narrows so the name, the date and the desk button (about 290 px)
 * fit on the left. From 1440 px the buttons on the right have their labels, and
 * the slot leaves them and the gap the 378 px that "Show screens" needs. 752 px
 * keeps the Service clock up beside "Room screen off" and a verse.
 * max-[N] stops just below N, so each step starts at the N before it.
 */
const ROW_WIDTH =
  "w-[min(752px,calc(100vw-416px))] max-[1279px]:data-[extra=1]:w-[calc(100vw-440px)] max-[1279px]:data-[extra=2]:w-[calc(100vw-484px)] min-[1279px]:max-[1365px]:w-[calc(100vw-624px)] min-[1439px]:w-[min(752px,calc(100vw-788px))]"

/** The slot's middle, left of the window's while extra buttons take room on the right. */
const BESIDE_EXTRA =
  "max-[1279px]:data-[extra=1]:left-[calc(50%-20px)] max-[1279px]:data-[extra=2]:left-[calc(50%-42px)]"

/** How many of Remote and the sound background's button the top bar shows. They go while a desk is edited. */
function useExtraButtons() {
  const remote = useRemoteStore((s) => s.servers.running)
  const sound = useSettingsStore((s) => s.soundBackground)
  const editing = useDesks((s) => s.edit !== null)
  return (!editing && Number(remote) + Number(sound)) || undefined
}

/**
 * The island: one dark pill at the top of the window that says what Hark hears
 * and what is on air, and opens downward over the panels for the heard card,
 * notices or a problem. It looks the same in Light and Booth.
 *
 * It sits in a portal on the body, not in the top bar, because the dashboard
 * is a fixed box with its own stacking context. An open dialog dims it like
 * the rest of the page, and shows the notices in its own slot instead (see
 * DialogNotices). The portal node comes before the app root, so the island is
 * first in tab and reading order, as it is first on screen.
 */
export function Island() {
  const extra = useExtraButtons()
  const [host, setHost] = useState<HTMLElement | null>(null)
  // The island's own node at the start of the body. It is made when the slot
  // mounts, not during render, and goes when the slot does.
  const slot = useCallback((el: HTMLElement | null) => {
    if (!el) return
    const node = document.createElement("div")
    node.id = "island"
    document.body.prepend(node)
    setHost(node)
    return () => {
      node.remove()
      setHost(null)
    }
  }, [])
  return (
    <>
      <div ref={slot} aria-hidden data-extra={extra} className={cn("h-13", ROW_WIDTH)} />
      {host && createPortal(<IslandBody />, host)}
    </>
  )
}

/**
 * While a dialog is open the heard card is hidden under it, so its items must
 * not run out unseen. Dialogs mount as children of the body.
 */
function pauseUnderDialogs(el: HTMLElement | null) {
  if (!el) return
  const check = () =>
    island.pauseHeard(!!document.querySelector('body > [role$="dialog"][data-state="open"]'))
  check()
  const watch = new MutationObserver(check)
  watch.observe(document.body, { childList: true })
  return () => {
    watch.disconnect()
    island.pauseHeard(false)
  }
}

function IslandBody() {
  const hasHeard = useIsland((s) => s.heard.length > 0)
  const problemOpen = useIsland((s) => s.problem?.open ?? false)
  const lostOpen = useIsland((s) => s.screenLost?.open ?? false)
  const hasNotice = useIsland((s) => s.errors.length > 0 || s.notice !== null)
  const open = hasHeard || problemOpen || lostOpen || hasNotice
  // The setup screens cover the window, island included. Hidden, it can't be
  // clicked or tabbed to behind them, and it comes back when they go.
  const covered = useSetupCovers()
  const extra = useExtraButtons()

  // The status row stays put. The dark card behind it widens and grows down
  // over the panels when something opens, without moving anything else.
  return (
    <>
      {/* While the island is open the whole window dims, top bar too, so the
          card stands off the black pieces. Clicks still reach what's under it. */}
      <div
        aria-hidden
        data-slot="island-dim"
        data-open={open && !covered ? "" : undefined}
        className="pointer-events-none fixed inset-0 z-30 bg-black/30 opacity-0 transition-opacity duration-(--duration-fast) data-open:opacity-100 booth:bg-black/40 modal-open:hidden"
      />
      <section
        ref={pauseUnderDialogs}
        aria-label="Status"
        data-slot="island"
        data-extra={extra}
        className={cn(
          // Centred in the 72 px top bar, which starts 8 px down.
          "fixed top-4.5 left-1/2 z-40 flex h-13 -translate-x-1/2 justify-center text-text",
          ROW_WIDTH,
          BESIDE_EXTRA,
          covered && "invisible",
        )}
      >
        {/* Screen readers hear the island through these lines. They are always
          there, and the explicit aria-live keeps them readable while a dialog
          hides the rest of the page from screen readers. The last one is the
          standing problem's own, so a notice can't clear it. */}
        <SaidLine />
        <AlarmLine />
        <ProblemLine />
        <div
          ref={keepFocusHome}
          tabIndex={-1}
          // The padding is here and not on the row: a row's scrollWidth leaves out
          // what runs into its own padding, so fitRow would miss it.
          className="relative isolate flex h-13 max-w-full min-w-0 justify-center rounded-2xl px-4"
        >
          <StatusRow />
          <div
            data-open={open ? "" : undefined}
            data-heard={hasHeard && !problemOpen && !lostOpen ? "" : undefined}
            className={cn(
              "absolute top-0 left-1/2 -z-10 flex h-full w-full min-w-full -translate-x-1/2 flex-col rounded-2xl border border-card-edge bg-ink shadow-[0_8px_24px_#0000004d]",
              // The open card stops short of the top bar's side columns. Below
              // 1200 px each column is 208 px wide after the 16 px gutter, and the
              // desk button can fill the left one, so the card, centred, is 100vw
              // minus twice (16 + 208 + 8) wide, keeping 8 px clear of it. At the
              // 1024 px minimum this is 560 px. The card also stops short of the
              // window's foot, and what is under the status row scrolls.
              "data-open:h-auto data-open:max-h-[calc(100dvh-12px)] data-open:w-[min(640px,calc(100vw-464px))] data-open:rounded-3xl data-open:bg-raised",
              "data-heard:border-hear data-heard:shadow-hear",
              // Under a dialog the open card folds back to the bar, so the status
              // row keeps its dark surface. The card's time is paused there, and
              // the dialog shows the notices itself. These outrank data-open.
              "modal-open:h-full modal-open:w-full modal-open:rounded-2xl modal-open:border-card-edge modal-open:bg-ink modal-open:shadow-[0_8px_24px_#0000004d]",
            )}
          >
            {open && (
              <>
                <div aria-hidden className="h-13 shrink-0" />
                <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain modal-open:hidden">
                  {problemOpen && <ProblemCard />}
                  {lostOpen && <ScreenLostCard />}
                  {hasHeard && <HeardCard below={problemOpen || lostOpen} />}
                  <Notices />
                </div>
              </>
            )}
          </div>
        </div>
      </section>
    </>
  )
}

function SaidLine() {
  const said = useIsland((s) => s.said)
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {said}
    </p>
  )
}

function AlarmLine() {
  const alarm = useIsland((s) => s.alarm)
  return (
    <p role="alert" aria-live="assertive" className="sr-only">
      {alarm}
    </p>
  )
}

function ProblemLine() {
  const problemSaid = useIsland((s) => s.problemSaid)
  return (
    <p role="alert" aria-live="assertive" data-slot="problem-alert" className="sr-only">
      {problemSaid}
    </p>
  )
}

/**
 * When a part of the island closes while it has keyboard focus (a Hide or
 * Not now pressed with Enter, a card timing out), focus would fall to the
 * page, where the next Enter takes Preview live. Keep focus on the island
 * instead, and let that next Enter or Space do nothing. Focus left by a click
 * doesn't count, so Space after clicking Not now still takes.
 */
function keepFocusHome(home: HTMLElement | null) {
  if (!home) return
  let last: Element | null = null
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null
    last = el?.matches(":focus-visible") ? el : null
  }
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget) last = null
    delete home.dataset.swallow
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== home || !("swallow" in home.dataset)) return
    if (e.key !== "Enter" && e.code !== "Space") return
    delete home.dataset.swallow
    e.preventDefault()
  }
  const watch = new MutationObserver(() => {
    if (!last || last.isConnected) return
    last = null
    const lost = document.activeElement === null || document.activeElement === document.body
    if (!lost) return
    home.focus()
    home.dataset.swallow = ""
  })
  watch.observe(home, { childList: true, subtree: true })
  home.addEventListener("focusin", onFocusIn)
  home.addEventListener("focusout", onFocusOut)
  home.addEventListener("keydown", onKeyDown)
  return () => {
    watch.disconnect()
    home.removeEventListener("focusin", onFocusIn)
    home.removeEventListener("focusout", onFocusOut)
    home.removeEventListener("keydown", onKeyDown)
  }
}
