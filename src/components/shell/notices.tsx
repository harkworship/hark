import { AlertCircleIcon, CheckIcon, InfoIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { island, useIsland, type Notice } from "@/engine/island"
import { cn } from "@/lib/utils"

const NOTICE_ICON = {
  info: InfoIcon,
  success: CheckIcon,
  warn: AlertCircleIcon,
  error: AlertCircleIcon,
  busy: Loader,
} satisfies Record<Notice["tone"], unknown>

/** Errors show this many at a time. Older ones wait behind "Dismiss all". */
const ERRORS_SHOWN = 3

/**
 * Errors, then the latest short or busy notice, in full. The island shows
 * them under its status row, and every dialog shows them in its own slot.
 * `inDialog` is the copy in a dialog's slot. That slot is short, so there the
 * latest notice comes first and older errors scroll under it.
 */
export function Notices({ inDialog = false }: { inDialog?: boolean }) {
  const errors = useIsland((s) => s.errors)
  const notice = useIsland((s) => s.notice)
  if (errors.length === 0 && !notice) return null
  const older = errors.length - ERRORS_SHOWN
  const latest = notice && <NoticeLine key={notice.id} notice={notice} inDialog={inDialog} />

  return (
    <div className={cn(inDialog && "[&>*:first-child]:border-t-0")}>
      {inDialog && latest}
      {errors.slice(0, ERRORS_SHOWN).map((n) => (
        <NoticeLine key={n.id} notice={n} inDialog={inDialog} />
      ))}
      {older > 0 && (
        <div className="mx-4 flex items-center gap-3 border-t border-hairline py-2 text-sm text-text-2">
          {older === 1 ? "1 older error" : `${older} older errors`}
          <Button variant="secondary" size="sm" className="ml-auto" onClick={island.clearErrors}>
            Dismiss all
          </Button>
        </div>
      )}
      {!inDialog && latest}
    </div>
  )
}

/** Floats the slot over a full-screen editor, under its 56 px toolbar. */
export const FLOATING_NOTICES =
  "absolute top-16 left-1/2 max-h-[calc(100%-72px)] w-[min(640px,calc(100%-16px))] -translate-x-1/2 shadow-[0_8px_24px_#0000004d]"

/**
 * A dialog covers the island, notices and all, and its focus trap keeps Tab
 * from reaching them there. This slot shows the same notices inside the
 * dialog, so they are seen and their buttons can be reached. With one dialog
 * open over another, only the top one shows it. The slot has no live region:
 * the island's status lines read each notice out once.
 *
 * `className` places it. Shared dialogs give it a bounded row of its own, so
 * it never covers their form. The full-screen editors float it under their
 * toolbar with FLOATING_NOTICES.
 */
export function DialogNotices({ className }: { className?: string }) {
  const has = useIsland((s) => s.errors.length > 0 || s.notice !== null)
  if (!has) return null
  return (
    <div
      ref={onlyOnTop}
      data-slot="dialog-notices"
      className={cn(
        "z-10 overflow-y-auto overscroll-contain rounded-3xl border border-card-edge bg-ink text-left text-text",
        className,
      )}
    >
      <Notices inDialog />
    </div>
  )
}

/** Open dialogs, in the order they sit on the body. The last one is on top. */
const OPEN_DIALOGS = 'body > [role$="dialog"][data-state="open"]'

/**
 * Hide the slot while another dialog is open over this one. It writes the
 * `hidden` attribute itself, so a dialog opening or closing doesn't render.
 */
function onlyOnTop(el: HTMLElement | null) {
  if (!el) return
  const check = () => {
    const mine = el.closest('[role$="dialog"]')
    el.hidden = [...document.querySelectorAll(OPEN_DIALOGS)].at(-1) !== mine
  }
  check()
  const watch = new MutationObserver(check)
  watch.observe(document.body, { childList: true })
  return () => watch.disconnect()
}

/**
 * A notice's button goes with the notice. If it has focus, move focus to the
 * first control `to` names, so it does not drop to the page.
 */
function handOffFocus(from: HTMLElement, to: string[] = []) {
  if (document.activeElement !== from) return
  const held = focusHoldsKeys()
  for (const selector of to) {
    const control = document.querySelector<HTMLElement>(selector)
    if (control) return keepFocus(control, held)
  }
}

/**
 * Glacier, because the work is an action under way and nothing is on air.
 * It never moves on its own: any looping animation redraws the whole window
 * on WebKitGTK, and the busy icon already says the work is going.
 */
function NoticeBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className="mt-2 h-1 overflow-hidden rounded-full bg-control-hover"
    >
      <div className="h-full rounded-full bg-action" style={{ width: `${pct}%` }} />
    </div>
  )
}

function NoticeLine({ notice, inDialog }: { notice: Notice; inDialog?: boolean }) {
  const Icon = NOTICE_ICON[notice.tone]
  const alarm = notice.tone === "warn" || notice.tone === "error"
  const plain = alarm && notice.amberIcon
  const bar = notice.tone === "busy" ? (notice.progress ?? undefined) : undefined
  // Under a heard card, Show is the one Glacier button, so a notice shrinks to
  // its title and one grey button.
  const underHeard = useIsland((s) => s.heard.length > 0) && !inDialog
  const detail = underHeard ? undefined : notice.detail
  const buttons = [notice.alt, notice.action].filter((a) => a !== undefined)

  return (
    // The island's live lines read notices out, so this one stays quiet.
    <div data-slot="notice" className="mx-4 flex items-center gap-3 border-t border-hairline py-3">
      {/* The icon goes with the title's line, and the buttons with the middle of the words. */}
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {notice.tone === "busy" ? (
          <Loader className="mt-0.5" />
        ) : (
          <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", alarm && "text-warning")} />
        )}
        <div className="min-w-0 flex-1 select-text">
          <p className={cn("text-sm font-semibold break-words", alarm && !plain && "text-warning")}>
            {notice.title}
          </p>
          {detail && (
            <p className="line-clamp-4 text-sm break-words text-text-2" title={detail}>
              {detail}
            </p>
          )}
          {bar !== undefined && <NoticeBar value={bar} label={notice.title} />}
        </div>
      </div>
      {buttons.map((action) => (
        <Button
          key={action.label}
          variant={action.primary && !underHeard ? "default" : "secondary"}
          size="sm"
          onClick={(e) => {
            handOffFocus(e.currentTarget, action.focus)
            island.clearNotice(notice.id)
            action.run()
          }}
        >
          {action.label}
        </Button>
      ))}
      {notice.tone !== "busy" && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          // Pressed over 36 px, in the empty space around it.
          className="relative after:absolute after:-inset-1.5"
          onClick={() => {
            island.clearNotice(notice.id)
            notice.onDismiss?.()
          }}
        >
          <XIcon />
        </Button>
      )}
    </div>
  )
}
