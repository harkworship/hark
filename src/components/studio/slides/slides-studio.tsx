/**
 * The Studio Slides designer: a full-screen dialog over the app with the top
 * bar, the library rail and drawer, the stage with its floating toolbar and
 * page strip, and a side panel for deep settings.
 */
import {
  useCallback,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import {
  ImageIcon,
  LayersIcon,
  LayoutTemplateIcon,
  ShapesIcon,
  TypeIcon,
  UploadIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"
import { saveBeforeLeaving } from "@/lib/save-on-close"
import { HintRow, StudioRail, StudioTopBar, type RailTab } from "../shell"
import { KEY } from "../keys"
import { SlidesCanvas } from "./canvas"
import { ContextToolbar } from "./toolbars"
import { StudioSidePanel } from "./panels"
import { StudioLibrary } from "./library"
import { keepTemplate, leaveTemplate } from "./template-preview"
import { PageStrip } from "./page-strip"
import { act, redo, refocusIfLost, stopEditing, undo } from "./actions"
import { SlideGrid } from "./grid"
import { DeckPreview } from "./preview"
import { useFirstSelectedType } from "./hooks"
import { stepZoom, studioUi, useStudioUi, type LibraryTab, type SidePanel } from "./studio-ui"

const ps = () => usePresentationStore.getState()

const TABS: RailTab<LibraryTab>[] = [
  { id: "templates", label: "Templates", icon: LayoutTemplateIcon },
  { id: "elements", label: "Elements", icon: ShapesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "uploads", label: "Uploads", icon: UploadIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

/** How long the deck must sit still before it saves. */
const SAVE_AFTER_MS = 600

function isTextField(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  )
}

/**
 * Save the deck a moment after each change. The bar says Saved only once the
 * write is on disk. A template on trial is not in the deck, so it never
 * saves; any change to the deck or a move to another slide ends the trial,
 * and ends an open crop too.
 * Runs while the studio is open and starts a pending save on close.
 */
function startStudio(): () => void {
  studioUi.reset()
  let timer: ReturnType<typeof setTimeout> | null = null
  // Bumped on every change, so a write that finishes late can't claim a newer change.
  let edits = 0
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = null
    const mine = edits
    ps().saveEditor()
    void flushPresentations().then((ok) => {
      if (mine === edits) studioUi.set({ saveState: ok ? "saved" : "failed" })
    })
  }
  const unsubDeck = usePresentationStore.subscribe((s, prev) => {
    // Undo can take slides away, so the slide selection keeps only those still here.
    if (s.draft?.slides !== prev.draft?.slides) {
      const sel = studioUi.get().slideSel
      const kept = sel.filter((id) => s.draft?.slides.some((x) => x.id === id))
      if (kept.length !== sel.length) studioUi.set({ slideSel: kept })
    }
    const trial = studioUi.get().templatePreview
    if (trial && (s.draft !== prev.draft || s.activeSlideId !== trial.slideId || s.masterMode))
      leaveTemplate()
    // A crop holds the photo's place from when it opened. Undo, redo or a move
    // to another slide would apply it to a photo that has moved or gone, so
    // they end it.
    if (
      studioUi.get().crop &&
      (s.draft !== prev.draft ||
        s.activeSlideId !== prev.activeSlideId ||
        s.masterMode !== prev.masterMode)
    )
      studioUi.set({ crop: null })
    if (s.draft && prev.draft && s.draft !== prev.draft) {
      edits++
      studioUi.set({ saveState: "saving" })
      if (timer) clearTimeout(timer)
      timer = setTimeout(save, SAVE_AFTER_MS)
    }
  })
  // A new deck goes into the library when the studio closes, even untouched,
  // so it saves now and the bar says Saving until it is on disk.
  const { draft, items } = ps()
  if (draft && !items.some((p) => p.id === draft.id)) {
    studioUi.set({ saveState: "saving" })
    save()
  }
  return () => {
    unsubDeck()
    if (timer) save()
  }
}

/** True while Done waits on the disk or on the question, so a second press waits too. */
let leaving = false

/**
 * Save the latest deck and wait for the disk before the studio closes. If the
 * write fails, ask before closing; Keep editing leaves the studio open with
 * the changes.
 */
async function saveAndClose() {
  if (leaving || !ps().isEditorOpen) return
  leaving = true
  try {
    studioUi.set({ saveState: "saving" })
    const saved = await saveBeforeLeaving("studio")
    if (saved) ps().closeEditor()
    else studioUi.set({ saveState: "failed" })
  } finally {
    leaving = false
  }
}

/**
 * Esc backs out one step at a time: a template on trial, then a crop, then
 * the side panel, then the grid. It never closes the studio. Returns false
 * when there was nothing left to back out of.
 */
function backOut(): boolean {
  const ui = studioUi.get()
  if (ui.templatePreview) leaveTemplate()
  else if (ui.crop) act.cancelCrop()
  else if (ui.panel) studioUi.set({ panel: null })
  else if (ui.view === "grid") studioUi.set({ view: "canvas" })
  else return false
  refocusIfLost()
  return true
}

/**
 * Keys the whole studio answers. This runs after the canvas, grid, strip and
 * fields have had their turn, so anything they handled has stopped here.
 */
function onStudioKey(e: ReactKeyboardEvent<HTMLDivElement>) {
  // Menus and popovers sit outside the studio in the page; their keys are theirs.
  if (!e.currentTarget.contains(e.target as Node) || isTextField(e.target)) return
  // The dialog marks every Esc as handled so it never closes, so Esc skips that check.
  if (e.key === "Escape") {
    if (backOut()) e.preventDefault()
    return
  }
  if (e.defaultPrevented) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  const ui = studioUi.get()
  if (mod && (key === "z" || e.code === "KeyZ")) {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (mod && (key === "y" || e.code === "KeyY")) {
    e.preventDefault()
    redo()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, 1) })
  } else if (mod && key === "-") {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, -1) })
  } else if (mod && key === "0") {
    e.preventDefault()
    studioUi.set({ zoom: null })
  }
}

/**
 * A text edit lasts while focus stays in its box or in a toolbar, menu or
 * panel marked to keep it. Focus that lands anywhere else in the studio ends
 * it. React events reach here from menus in portals too.
 */
function endEditOnFocus(e: FocusEvent<HTMLDivElement>) {
  if (!studioUi.get().editingTextId) return
  const to = e.target as HTMLElement
  if (to.closest("[data-studio-text-editor], [data-studio-keep-text]")) return
  // When the focused control goes, such as a side panel closing, the dialog
  // puts focus on itself from nowhere. That focus is lost, not moved, so it
  // goes back to the box once the dialog is done with it.
  if (to === e.currentTarget && !e.relatedTarget) {
    refocusIfLost()
    return
  }
  stopEditing()
}

type Hint = [string, string]

const PANEL_HINTS: Partial<Record<SidePanel, Hint[]>> = {
  animate: [
    ["Click", "Choose a preset"],
    ["Esc", "Close"],
  ],
  transition: [
    ["Click", "Choose a transition"],
    ["Esc", "Close"],
  ],
  filters: [
    ["Click", "Apply this look"],
    ["Esc", "Close"],
  ],
  position: [
    ["Shift", "Free resize"],
    ["Alt", "From centre"],
    ["Arrow keys", "Nudge 1 px"],
  ],
}

/** The hint row under the slide: what the keys and mouse do right now. */
function useHints(): Hint[] {
  const crop = useStudioUi((s) => !!s.crop)
  const preview = useStudioUi((s) => !!s.templatePreview)
  const editing = useStudioUi((s) => !!s.editingTextId)
  const menuOpen = useStudioUi((s) => s.menuOpen)
  const panel = useStudioUi((s) => s.panel)
  const picked = usePresentationStore((s) => s.selectedIds.length)
  const firstType = useFirstSelectedType()
  const slideNo = usePresentationStore(
    (s) => (s.draft?.slides.findIndex((x) => x.id === s.activeSlideId) ?? -1) + 1,
  )
  if (menuOpen) return [["Esc", "Close"]]
  if (crop)
    return [
      ["Enter", "Apply crop"],
      ["Esc", "Cancel crop"],
      ["Drag", "Resize from corners"],
    ]
  if (preview)
    return [
      ["Click", `Use on slide ${slideNo}`],
      ["Shift-click", "Add as new slide"],
      ["Esc", "Go back"],
    ]
  if (editing)
    return [
      ["Ctrl B", "Bold"],
      ["Ctrl I", "Italic"],
      ["Esc", "Stop typing"],
    ]
  if (panel && PANEL_HINTS[panel]) return PANEL_HINTS[panel]
  if (picked > 1)
    return [
      ["Shift-click", "Add to selection"],
      [KEY.group, "Group"],
      ["Esc", "Clear selection"],
    ]
  if (picked === 1)
    return [
      firstType === "text"
        ? ["Double-click", "Edit text"]
        : firstType === "image"
          ? ["Double-click", "Crop photo"]
          : [KEY.duplicate, "Duplicate"],
      ["Arrow keys", "Nudge 1 px"],
      ["Right-click", "More options"],
    ]
  return [
    ["Shift-click", "Add to selection"],
    ["Drag", "Select several"],
    ["Right-click", "More options"],
  ]
}

/** Its own component so a change of hint doesn't re-render the stage. */
function StageHints() {
  return <HintRow hints={useHints()} />
}

/** The bar that replaces the toolbar while a template is on trial. */
function TemplateBar() {
  const preview = useStudioUi((s) => s.templatePreview)
  const slideNo = usePresentationStore(
    (s) => (s.draft?.slides.findIndex((x) => x.id === preview?.slideId) ?? -1) + 1,
  )
  if (!preview) return null
  return (
    <div
      role="toolbar"
      aria-label="Template preview"
      className="pointer-events-auto flex h-14 items-center gap-2 rounded-full bg-control py-1.5 pr-1.5 pl-5 shadow-lifted"
    >
      <span className="text-[14px] text-text">
        Previewing · <span className="font-semibold">{preview.name}</span>
      </span>
      <Button
        className="ml-3"
        onClick={() => {
          keepTemplate()
          refocusIfLost()
        }}
      >
        Use on slide {slideNo}
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          leaveTemplate()
          refocusIfLost()
        }}
      >
        Go back
      </Button>
    </div>
  )
}

function Stage() {
  const masterMode = usePresentationStore((s) => s.masterMode)
  const count = usePresentationStore((s) => s.draft?.slides.length ?? 0)
  const index = usePresentationStore(
    (s) => s.draft?.slides.findIndex((x) => x.id === s.activeSlideId) ?? -1,
  )
  const previewing = useStudioUi((s) => !!s.templatePreview)
  return (
    <main
      aria-label="Slide"
      className="@container/stage flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      {/* The label column never shrinks below its text, so the toolbar gives way
          instead. On a narrow stage the label takes its short form. */}
      <div className="grid h-[72px] shrink-0 grid-cols-[minmax(max-content,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
        <span data-stage-label className="pl-2 text-[13px] whitespace-nowrap text-text-2">
          <span className="@max-[800px]/stage:sr-only">
            {masterMode ? "Master · behind every slide" : `Slide ${index + 1} of ${count}`}
          </span>
          <span aria-hidden className="hidden @max-[800px]/stage:inline">
            {masterMode ? "Master" : `${index + 1} / ${count}`}
          </span>
        </span>
        {previewing ? <TemplateBar /> : <ContextToolbar />}
      </div>
      <SlidesCanvas />
      <div className="flex h-9 shrink-0 items-center px-6">
        <StageHints />
      </div>
      <PageStrip />
    </main>
  )
}

function statusLine(slides: { hidden?: boolean }[], masterMode: boolean): string {
  const n = slides.length
  const hidden = slides.filter((s) => s.hidden).length
  const parts = [`${n} ${n === 1 ? "slide" : "slides"}`]
  if (hidden && hidden === n) parts.push("all hidden, nothing will show on screen")
  else if (hidden) parts.push(`${hidden} hidden`)
  if (masterMode) parts.push("Editing the master")
  return parts.join(" · ")
}

/** Full-screen Slides designer. Opens when the presentation store opens an editor. */
export function SlidesStudio() {
  const isOpen = usePresentationStore((s) => s.isEditorOpen)
  const title = usePresentationStore((s) => s.draft?.title ?? "")
  // A string, so edits inside a slide don't re-render the whole studio.
  const status = usePresentationStore((s) => statusLine(s.draft?.slides ?? [], s.masterMode))
  const canUndo = usePresentationStore((s) => s.past.length > 0)
  const canRedo = usePresentationStore((s) => s.future.length > 0)
  const view = useStudioUi((s) => s.view)
  const tab = useStudioUi((s) => s.tab)
  const drawerOpen = useStudioUi((s) => s.drawerOpen)
  const panel = useStudioUi((s) => s.panel)
  const saveState = useStudioUi((s) => s.saveState)
  const cropping = useStudioUi((s) => !!s.crop)
  const previewing = useStudioUi((s) => !!s.templatePreview)
  const [playing, setPlaying] = useState(false)

  const contentRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    return startStudio()
  }, [])

  const close = () => void saveAndClose()
  const back = () => {
    // A template on trial is dropped; the slide under it never changed.
    leaveTemplate()
    studioUi.set({ crop: null })
    close()
  }

  const doneWhy = cropping
    ? "Apply or cancel the crop first"
    : previewing
      ? "Use or go back first"
      : null

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && back()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-studio-root
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          // The canvas takes focus once it is measured. See attachPage in canvas.tsx.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onFocusCapture={endEditOnFocus}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onKeyDown={onStudioKey}
        >
          <DialogPrimitive.Title className="sr-only">Slides studio</DialogPrimitive.Title>
          {/* The Studio's top bar is 72px, so the notices sit 8px below it. */}
          <DialogNotices className={cn(FLOATING_NOTICES, "top-20 max-h-[calc(100%-88px)]")} />
          <StudioTopBar
            name={title}
            onRename={(name) => ps().setTitle(name)}
            status={status}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            saveState={previewing ? "trial" : saveState}
            onPreview={() => setPlaying(true)}
            onDone={close}
            doneDisabledReason={doneWhy}
          />
          {/* The ref sits on a plain div: Radix rebuilds the Content's ref on each
              render, which would restart the studio and flush every pending save. */}
          <div ref={contentRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            <StudioRail
              tabs={TABS}
              value={tab}
              open={drawerOpen && !panel}
              onSelect={(t) => studioUi.openTab(t)}
            />
            {drawerOpen && !panel && <StudioLibrary />}
            {view === "grid" ? (
              <main
                aria-label="All slides"
                className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
              >
                <SlideGrid />
              </main>
            ) : (
              <Stage />
            )}
            {view === "canvas" && <StudioSidePanel />}
          </div>
          {playing && <DeckPreview onClose={() => setPlaying(false)} />}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
