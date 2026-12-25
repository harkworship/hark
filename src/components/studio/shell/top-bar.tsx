import { useState, type ReactNode } from "react"
import {
  CheckIcon,
  ChevronLeftIcon,
  CircleDashedIcon,
  EyeIcon,
  RedoIcon,
  TriangleAlertIcon,
  UndoIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { ROOM_OFF_WHY } from "@/components/ui/monitor"
import { RenameField } from "@/components/ui/rename-field"
import { cn } from "@/lib/utils"
import { useReachesRoom } from "@/stores/reaches-room"
import { KEY } from "../keys"
import { Tip } from "./tip"

const SAVE_LABEL = {
  saved: "All changes saved",
  saving: "Saving",
  trial: "Trial not saved",
  failed: "Not saved",
  unsaved: "Unsaved changes",
} as const

/** Says the room sees what is being edited. Amber while no screen is on to show it. */
function AirPill({
  testid,
  title,
  words,
  more,
}: {
  testid: string
  title: string
  words: string
  more: string
}) {
  const pill =
    "flex h-7 items-center gap-1.5 rounded-full px-3 text-compact font-semibold whitespace-nowrap"
  if (!useReachesRoom()) {
    return (
      <span data-testid={testid} title={ROOM_OFF_WHY} className={cn(pill, "bg-ink text-text")}>
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
        Room screen off
      </span>
    )
  }
  return (
    <span data-testid={testid} title={title} className={cn(pill, "bg-live text-on-live")}>
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-on-live" />
      {words}
      {/* Below 1280px the bar has no room for the rest. The tooltip and
          screen readers still get it. */}
      <span className="-ml-1.5 max-xl:sr-only">: {more}</span>
    </span>
  )
}

export function StudioTopBar({
  name,
  onRename,
  status,
  onBack,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  saveState,
  onPreview,
  onDone,
  doneDisabledReason,
  doneLabel = "Done",
  warning,
  onScreen,
  deckOnAir,
  children,
}: {
  name: string
  onRename: (name: string) => void
  status: string
  onBack: () => void
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  /**
   * "trial" means a change is on show but not saved, such as a template on trial.
   * "unsaved" is for designers that save on a button rather than as you go.
   */
  saveState: keyof typeof SAVE_LABEL
  /** Leave it out to hide Preview. */
  onPreview?: () => void
  onDone: () => void
  /** When set, Done is disabled and this explains why. */
  doneDisabledReason?: string | null
  doneLabel?: string
  /** An amber note beside the save state, such as "1 hard-to-read verse". */
  warning?: string | null
  /** True while edits show on the room screen as they are made. */
  onScreen?: boolean
  /** True while the deck being edited is on air. Its edits wait for the next slide. */
  deckOnAir?: boolean
  /** Extra controls in the middle group, after Undo and Redo. */
  children?: ReactNode
}) {
  const done = (
    <Button
      onClick={onDone}
      disabled={!!doneDisabledReason}
      // The Booth canvas is darker, so a held Done gets a lighter label to stay readable.
      className="booth:disabled:border-control-line booth:disabled:text-field-edge"
      aria-describedby={doneDisabledReason ? "studio-done-why" : undefined}
    >
      <CheckIcon />
      {doneLabel}
    </Button>
  )
  return (
    <header className="grid h-[72px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 px-4">
      <div className="flex min-w-0 items-center gap-3">
        <Tip label="Back to the service" side="bottom">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-text outline-none hover:bg-control focus-visible:shadow-focus"
          >
            <ChevronLeftIcon className="size-5" />
          </button>
        </Tip>
        <div className="min-w-0">
          <NameField name={name} onRename={onRename} />
          <p className="truncate text-compact text-on-canvas-muted">{status}</p>
        </div>
      </div>
      <div
        className="flex items-center gap-1 rounded-full bg-ink p-1"
        role="group"
        aria-label="History"
      >
        <Tip label={KEY.undo} side="bottom">
          <Button
            variant="secondary"
            size="sm"
            className="border-transparent"
            onClick={onUndo}
            disabled={!canUndo}
          >
            <UndoIcon />
            Undo
          </Button>
        </Tip>
        <Tip label={KEY.redo} side="bottom">
          <Button
            variant="secondary"
            size="sm"
            className="border-transparent"
            onClick={onRedo}
            disabled={!canRedo}
          >
            <RedoIcon />
            Redo
          </Button>
        </Tip>
        {children}
      </div>
      <div className="flex items-center justify-end gap-3">
        {onScreen && (
          <AirPill
            testid="on-screen-now"
            title="On screen now: edits show live"
            words="On screen now"
            more="edits show live"
          />
        )}
        {deckOnAir && (
          <AirPill
            testid="deck-on-air"
            title="On air now: changes show when the slide changes"
            words="On air"
            more="changes show when the slide changes"
          />
        )}
        {warning && (
          <span
            title={warning}
            className="flex items-center gap-1.5 text-compact whitespace-nowrap text-on-canvas"
          >
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
            {/* Beside the pill there is no room for the words below 1280px either. */}
            <span className={cn(onScreen && "max-xl:sr-only")}>{warning}</span>
          </span>
        )}
        <span
          className="flex items-center gap-1.5 text-compact whitespace-nowrap text-on-canvas"
          role="status"
        >
          {saveState === "saved" ? (
            <CheckIcon className="size-4" />
          ) : saveState === "saving" ? (
            <Loader />
          ) : saveState === "failed" ? (
            <TriangleAlertIcon className="size-4 text-warning" />
          ) : (
            <CircleDashedIcon className="size-4" />
          )}
          {SAVE_LABEL[saveState]}
        </span>
        {onPreview && (
          <Button variant="secondary" className="border-transparent bg-ink" onClick={onPreview}>
            <EyeIcon />
            Preview
          </Button>
        )}
        {doneDisabledReason ? (
          <Tip label={doneDisabledReason} side="bottom">
            <span tabIndex={0} className="rounded-full outline-none focus-visible:shadow-focus">
              {done}
              <span id="studio-done-why" className="sr-only">
                {doneDisabledReason}
              </span>
            </span>
          </Tip>
        ) : (
          done
        )}
      </div>
    </header>
  )
}

/** The deck name. Click to rename, Enter or leaving the field saves, Esc cancels. */
function NameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false)
  // Enter and Esc leave the keys nowhere, so the name takes them back.
  const [byKey, setByKey] = useState(false)
  if (!editing) {
    return (
      <button
        type="button"
        autoFocus={byKey}
        onClick={() => setEditing(true)}
        className="block max-w-full truncate rounded-sm text-left font-display text-[22px] leading-7 font-semibold text-on-canvas outline-none hover:underline focus-visible:shadow-focus"
        aria-label={`Name: ${name}. Rename`}
      >
        {name || "Untitled"}
      </button>
    )
  }
  return (
    <RenameField
      name={name}
      onRename={onRename}
      onDone={(ended) => {
        setByKey(ended)
        setEditing(false)
      }}
      className="h-7 w-64 rounded-sm bg-chalk px-2 font-display text-[22px] font-semibold text-ink"
    />
  )
}
