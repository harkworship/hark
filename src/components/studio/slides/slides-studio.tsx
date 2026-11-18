/**
 * The Studio Slides designer: a full-screen dialog over the app with the top
 * bar, the library rail and drawer, the stage with its floating toolbar and
 * page strip, and a side panel for deep settings.
 */
import { useCallback, useState } from "react"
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
import { usePresentationStore } from "@/stores/presentation-store"
import { HintRow, StudioRail, StudioTopBar, type RailTab } from "../shell"
import { KEY } from "../keys"
import { SlidesCanvas } from "./canvas"
import { ContextToolbar } from "./toolbars"
import { StudioSidePanel } from "./panels"
import { StudioLibrary } from "./library"
import { keepTemplate, leaveTemplate } from "./template-preview"
import { PageStrip } from "./page-strip"
import { SlideGrid } from "./grid"
import { DeckPreview } from "./preview"
import { stepZoom, studioUi, useStudioUi, type LibraryTab } from "./studio-ui"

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
 * Save the deck a moment after each change and keep the template preview
 * honest. Runs while the studio is open and flushes a pending save on close.
 */
function startStudio(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    ps().saveEditor()
    studioUi.set({ saveState: "saved" })
  }
  const unsub = usePresentationStore.subscribe((s, prev) => {
    if (s.draft && prev.draft && s.draft !== prev.draft) {
      studioUi.set({ saveState: "saving" })
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, SAVE_AFTER_MS)
    }
    // Moving to another slide keeps whatever template was on show.
    const preview = studioUi.get().templatePreview
    if (preview && (s.activeSlideId !== preview.slideId || s.masterMode))
      studioUi.set({ templatePreview: null })
  })
  return () => {
    unsub()
    if (timer) flush()
  }
}

/** Keys the whole studio answers, when the canvas or a field hasn't taken them. */
function onStudioKey(e: KeyboardEvent) {
  if (e.defaultPrevented || isTextField(e.target)) return
  const mod = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  const ui = studioUi.get()
  if (mod && (key === "z" || e.code === "KeyZ")) {
    e.preventDefault()
    if (e.shiftKey) ps().redo()
    else ps().undo()
  } else if (mod && (key === "y" || e.code === "KeyY")) {
    e.preventDefault()
    ps().redo()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, 1) })
  } else if (mod && key === "-") {
    e.preventDefault()
    studioUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, -1) })
  } else if (mod && key === "0") {
    e.preventDefault()
    studioUi.set({ zoom: null })
  } else if (e.key === "Escape") {
    // Esc backs out one step at a time and never closes the studio.
    if (ui.templatePreview) leaveTemplate()
    else if (ui.crop) studioUi.set({ crop: null })
    else if (ui.panel) studioUi.set({ panel: null })
    else if (ui.view === "grid") studioUi.set({ view: "canvas" })
    else return
    e.preventDefault()
  }
}

function useHints(): [string, string][] {
  const crop = useStudioUi((s) => !!s.crop)
  const preview = useStudioUi((s) => s.templatePreview)
  const editing = useStudioUi((s) => !!s.editingTextId)
  const menuOpen = useStudioUi((s) => s.menuOpen)
  const hasSel = usePresentationStore((s) => s.selectedIds.length > 0)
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
      ["Esc", "Go back"],
    ]
  if (editing)
    return [
      ["Ctrl B", "Bold"],
      ["Ctrl I", "Italic"],
      ["Esc", "Stop typing"],
    ]
  if (hasSel)
    return [
      ["Arrow keys", "Nudge 1 px"],
      [KEY.duplicate, "Duplicate"],
      ["Right-click", "More options"],
    ]
  return [
    ["Double-click", "Edit text"],
    ["Drag", "Select several"],
    ["Right-click", "More options"],
  ]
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
      <Button className="ml-3" onClick={keepTemplate}>
        Use on slide {slideNo}
      </Button>
      <Button variant="ghost" onClick={leaveTemplate}>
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
  const hints = useHints()
  return (
    <main
      aria-label="Slide"
      className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      <div className="flex h-[72px] shrink-0 items-center justify-center px-4">
        {previewing ? <TemplateBar /> : <ContextToolbar />}
      </div>
      <SlidesCanvas />
      <div className="flex h-9 shrink-0 items-center justify-between gap-4 px-6">
        <HintRow hints={hints} />
        <span className="shrink-0 text-[13px] text-text-2">
          {masterMode ? "Master · behind every slide" : `Slide ${index + 1} of ${count}`}
        </span>
      </div>
      <PageStrip />
    </main>
  )
}

function statusLine(slides: { hidden?: boolean }[], masterMode: boolean): string {
  const n = slides.length
  const hidden = slides.filter((s) => s.hidden).length
  const parts = [`${n} ${n === 1 ? "slide" : "slides"}`]
  if (hidden) parts.push(`${hidden} hidden`)
  if (masterMode) parts.push("Editing the master")
  return parts.join(" · ")
}

/** Full-screen Slides designer. Opens when the presentation store opens an editor. */
export function SlidesStudio() {
  const isOpen = usePresentationStore((s) => s.isEditorOpen)
  const title = usePresentationStore((s) => s.draft?.title ?? "")
  const slides = usePresentationStore((s) => s.draft?.slides)
  const masterMode = usePresentationStore((s) => s.masterMode)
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
    const stop = startStudio()
    node.addEventListener("keydown", onStudioKey)
    return () => {
      node.removeEventListener("keydown", onStudioKey)
      stop()
    }
  }, [])

  const close = () => {
    ps().saveEditor()
    ps().closeEditor()
  }
  const back = () => {
    // A template on trial goes back to the slide it replaced before leaving.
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
          ref={contentRef}
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            studioUi.reset()
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <DialogPrimitive.Title className="sr-only">Slides studio</DialogPrimitive.Title>
          <StudioTopBar
            name={title}
            onRename={(name) => ps().setTitle(name)}
            status={statusLine(slides ?? [], masterMode)}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={() => ps().undo()}
            onRedo={() => ps().redo()}
            saveState={saveState}
            onPreview={() => setPlaying(true)}
            onDone={close}
            doneDisabledReason={doneWhy}
          />
          <div className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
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

/** Kept under the old name so the lazy loader and App need no other change. */
export { SlidesStudio as PresentationEditor }
