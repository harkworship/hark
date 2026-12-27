/**
 * The Studio Slides designer: a full-screen dialog over the app with the top
 * bar, the library rail and drawer, the stage with its floating toolbar and
 * page strip, and a side panel for deep settings.
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import {
  ImageIcon,
  LayersIcon,
  LayoutTemplateIcon,
  ShapesIcon,
  TypeIcon,
  UploadIcon,
  WandSparklesIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { backTo, openNewLook } from "@/engine/ai-deck/new-look-ui"
import { cn } from "@/lib/utils"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import { usePresentationStore } from "@/stores/presentation-store"
import { useLiveOnAir, useScheduleStore } from "@/stores/schedule-store"
import { giveKeysBack } from "../focus"
import { StudioRail, StudioTopBar, type RailTab } from "../shell"
import { saveAndClose, saveNow, startStudio } from "./session"
import { Stage } from "./stage"
import { StudioSidePanel } from "./panels"
import { StudioLibrary } from "./library"
import { leaveTemplate } from "./template-preview"
import { act, focusWork, redo, refocusIfLost, undo } from "./actions"
import { endEditOnFocus, studioKey } from "./studio-keys"
import { SlideGrid } from "./grid"
import { DeckPreview } from "./preview"
import { studioUi, useStudioUi, type LibraryTab } from "./studio-ui"

const ps = () => usePresentationStore.getState()

const TABS: RailTab<LibraryTab>[] = [
  { id: "templates", label: "Templates", icon: LayoutTemplateIcon },
  { id: "elements", label: "Elements", icon: ShapesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "uploads", label: "Uploads", icon: UploadIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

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

const onStudioKey = studioKey(backOut)

function statusLine(slides: { hidden?: boolean }[], masterMode: boolean): string {
  const n = slides.length
  const hidden = slides.filter((s) => s.hidden).length
  const parts = [`${n} ${n === 1 ? "slide" : "slides"}`]
  if (hidden && hidden === n) parts.push("all hidden, nothing will show on screen")
  else if (hidden) parts.push(`${hidden} hidden`)
  if (masterMode) parts.push("Editing the master")
  return parts.join(" · ")
}

/** True while the deck open in the Studio is the one on air. */
function useDeckOnAir(): boolean {
  const onAir = useLiveOnAir()
  const live = useScheduleStore(
    (s) => s.liveItem?.kind === "presentation" && s.liveItem.presentationId,
  )
  const id = usePresentationStore((s) => s.draft?.id)
  return onAir && !!id && live === id
}

/** Full-screen Slides designer. Opens when the presentation store opens an editor. */
export function SlidesStudio() {
  const isOpen = usePresentationStore((s) => s.isEditorOpen)
  const title = usePresentationStore((s) => s.draft?.title ?? "")
  const deckId = usePresentationStore((s) => s.draft?.id)
  // A string, so edits inside a slide don't re-render the whole studio.
  const status = usePresentationStore((s) => statusLine(s.draft?.slides ?? [], s.masterMode))
  const canUndo = usePresentationStore((s) => s.past.length > 0)
  const canRedo = usePresentationStore((s) => s.future.length > 0)
  const view = useStudioUi((s) => s.view)
  const tab = useStudioUi((s) => s.tab)
  const drawerOpen = useStudioUi((s) => s.drawerOpen)
  const panel = useStudioUi((s) => s.panel)
  const saveState = useStudioUi((s) => s.saveState)
  const deckOnAir = useDeckOnAir()
  const cropping = useStudioUi((s) => !!s.crop)
  const previewing = useStudioUi((s) => !!s.templatePreview)
  const [playing, setPlaying] = useState(false)

  // The canvas takes focus before the dialog looks at who had it, so the dialog
  // can't give it back when it closes.
  const openedFrom = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (isOpen) openedFrom.current = document.activeElement
  }, [isOpen])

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
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            giveKeysBack(openedFrom.current)
          }}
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
            deckOnAir={deckOnAir}
          >
            {/* The panel reads the saved deck, so the latest edits are saved first. */}
            <Button
              variant="secondary"
              size="sm"
              className="border-transparent"
              disabled={!deckId || cropping || previewing}
              onClick={(e) => {
                if (!deckId) return
                const back = backTo(e.currentTarget)
                void saveNow().then((ok) => ok && openNewLook(deckId, back))
              }}
            >
              <WandSparklesIcon />
              New look
            </Button>
          </StudioTopBar>
          {/* The ref sits on a plain div: Radix rebuilds the Content's ref on each
              render, which would restart the studio and flush every pending save. */}
          <div ref={contentRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            <StudioRail
              tabs={TABS}
              value={tab}
              open={drawerOpen && !panel}
              onSelect={(t) => studioUi.openTab(t)}
              keysBack={focusWork}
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
