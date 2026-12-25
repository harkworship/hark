/**
 * The Studio for presentation themes: the Slides Studio parts pointed at a
 * scratch draft whose master is the theme. Done saves the theme to
 * presentation-themes.json. The draft is never a deck, so nothing here saves
 * to the deck library.
 */
import { useCallback } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { ImageIcon, LayersIcon, PaletteIcon, ShapesIcon, TypeIcon, UploadIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import { BUILTIN_PRESENTATION_THEMES } from "@/lib/builtin-presentation-themes"
import { useBroadcastStore } from "@/stores"
import { usePresentationStore } from "@/stores/presentation-store"
import { StudioRail, StudioTopBar, type RailTab } from "../shell"
import {
  DeleteConfirm as DeleteConfirmDialog,
  KindSwitch,
  LeaveConfirm as LeaveConfirmDialog,
  type DesignerTab,
} from "../theme-kind"
import { answerLeave } from "../theme-session"
import { Stage } from "../slides/stage"
import { endEditOnFocus, studioKey } from "../slides/studio-keys"
import { HardToReadChip } from "./summary-bar"
import { StudioLibrary } from "../slides/library"
import { StudioSidePanel } from "../slides/panels"
import { act, focusWork, redo, refocusIfLost, undo } from "../slides/actions"
import { studioUi, useStudioUi, type LibraryTab } from "../slides/studio-ui"
import {
  askToLeave,
  deleteTheme,
  isDirty,
  leave,
  openFirstTheme,
  presThemeUi,
  resetView,
  save,
  switchKind,
  themeIsDirty,
  usePresThemeUi,
} from "./actions"

type ThemeKind = "presentation" | "summary"

const ps = () => usePresentationStore.getState()

const TABS: RailTab<LibraryTab>[] = [
  { id: "themes", label: "Themes", icon: PaletteIcon },
  { id: "elements", label: "Elements", icon: ShapesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "uploads", label: "Uploads", icon: UploadIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

/**
 * Open the default theme if no draft is open yet, and end a crop when the
 * draft, the selection's slide or the mode changes. Returns the cleanup.
 */
function startStudio(kind: ThemeKind): () => void {
  openFirstTheme(kind)
  const unsub = usePresentationStore.subscribe((s, prev) => {
    if (
      studioUi.get().crop &&
      (s.draft !== prev.draft ||
        s.activeSlideId !== prev.activeSlideId ||
        s.masterMode !== prev.masterMode)
    )
      studioUi.set({ crop: null })
  })
  return () => {
    unsub()
    const { isDesignerOpen, designerTab } = useBroadcastStore.getState()
    // Still open here, so it crashed. Try again finds the work where it was.
    if (isDesignerOpen && designerTab === kind) return resetView()
    // Closed from outside, such as the designer switching tabs: drop the draft.
    if (usePresentationStore.getState().themeEditingId !== null) {
      usePresentationStore.getState().closeThemeDesigner()
      presThemeUi.set({ savedMaster: null, savedName: "", saving: null, confirm: null })
      studioUi.reset()
    }
  }
}

/**
 * Esc backs out one step: a question, a crop, the side panel, then the
 * selection. It never closes the studio.
 */
function backOut(): boolean {
  const ui = studioUi.get()
  const pt = presThemeUi.get()
  if (pt.confirm) presThemeUi.set({ confirm: null, afterLeave: null })
  else if (pt.deleting) presThemeUi.set({ deleting: null })
  else if (ui.crop) act.cancelCrop()
  else if (ui.panel) studioUi.set({ panel: null })
  else if (ps().selectedIds.length > 0) ps().setSelection([])
  else return false
  refocusIfLost()
  return true
}

const onStudioKey = studioKey(backOut, () => void save())

function LeaveConfirm() {
  const open = usePresThemeUi((s) => s.confirm === "leave")
  const keep = () => presThemeUi.set({ confirm: null, afterLeave: null })
  return (
    <LeaveConfirmDialog
      open={open}
      body="Leaving without saving drops your changes to the theme."
      onKeep={keep}
      onAnswer={(saveFirst) =>
        answerLeave(
          {
            take: () => {
              const go = presThemeUi.get().afterLeave
              keep()
              return go
            },
            save,
            isDirty,
          },
          saveFirst,
        )
      }
    />
  )
}

function DeleteConfirm() {
  const id = usePresThemeUi((s) => s.deleting)
  const theme = usePresentationStore((s) => s.themes.find((t) => t.id === id) ?? null)
  const isDefault = usePresentationStore((s) => !!id && s.defaultPresentationThemeId === id)
  return (
    <DeleteConfirmDialog
      name={theme?.name ?? null}
      body={
        isDefault
          ? `It is the default now, so ${BUILTIN_PRESENTATION_THEMES[0]!.name} takes its place. This can't be undone.`
          : "This can't be undone."
      }
      onKeep={() => presThemeUi.set({ deleting: null })}
      onDelete={() => theme && deleteTheme(theme.id)}
    />
  )
}

/** Full-screen presentation theme designer. Open while the designer is on that tab. */
export function PresThemeStudio({
  kind,
  onCloseAutoFocus,
}: {
  kind: ThemeKind
  /** Where focus goes when the studio closes, if not where it was when it opened. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const isOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const summary = kind === "summary"
  const ready = usePresentationStore((s) => s.themeEditingId !== null && !!s.draft)
  const name = usePresentationStore((s) => s.themeDraftName)
  const builtin = usePresentationStore(
    (s) => !!s.themes.find((t) => t.id === s.themeEditingId)?.builtin,
  )
  const isDefault = usePresentationStore(
    (s) => s.themeEditingId !== null && s.themeEditingId === s.defaultPresentationThemeId,
  )
  const canUndo = usePresentationStore((s) => s.past.length > 0)
  const canRedo = usePresentationStore((s) => s.future.length > 0)
  const savedMaster = usePresThemeUi((s) => s.savedMaster)
  const savedName = usePresThemeUi((s) => s.savedName)
  const saving = usePresThemeUi((s) => s.saving)
  // A boolean, so an edit inside the master doesn't re-render the whole studio.
  const dirty = usePresentationStore((s) =>
    themeIsDirty(s.draft?.master, s.themeDraftName, savedMaster, savedName),
  )
  const tab = useStudioUi((s) => s.tab)
  const drawerOpen = useStudioUi((s) => s.drawerOpen)
  const panel = useStudioUi((s) => s.panel)
  const cropping = useStudioUi((s) => !!s.crop)

  // On our own element, not the Radix content: Radix rebuilds its composed ref
  // on each render, which would restart the studio every time.
  const bodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      return startStudio(kind)
    },
    [kind],
  )

  const back = () => askToLeave(leave)
  const askSwitch = (to: DesignerTab) => askToLeave(() => switchKind(to))

  const doneWhy = cropping
    ? "Apply or cancel the crop first"
    : saving === "saving"
      ? "Saving"
      : !dirty
        ? "No changes to save"
        : null
  const status = summary
    ? builtin
      ? "Sermon summary theme · Saving makes your own copy"
      : "Sermon summary theme"
    : builtin
      ? "Presentation theme · Saving makes your own copy"
      : isDefault
        ? "Presentation theme · Used for new presentations"
        : "Presentation theme · Not the default"

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && back()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-studio-root
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          // The canvas takes focus once it is measured. See attachPage in canvas.tsx.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onCloseAutoFocus={onCloseAutoFocus}
          onFocusCapture={endEditOnFocus}
          onKeyDown={onStudioKey}
        >
          <DialogPrimitive.Title className="sr-only">
            {summary ? "Sermon summary theme studio" : "Presentation theme studio"}
          </DialogPrimitive.Title>
          {/* The Studio's top bar is 72px, so the notices sit 8px below it. */}
          <DialogNotices className={cn(FLOATING_NOTICES, "top-20 max-h-[calc(100%-88px)]")} />
          <StudioTopBar
            name={name}
            onRename={(n) => ps().setThemeDraftName(n)}
            status={status}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            saveState={
              saving === "saving"
                ? "saving"
                : !dirty
                  ? "saved"
                  : saving === "failed"
                    ? "failed"
                    : "unsaved"
            }
            onDone={() => void save()}
            doneDisabledReason={doneWhy}
          >
            <KindSwitch
              kind={kind}
              onSwitch={askSwitch}
              onMenuOpen={(o) => studioUi.set({ menuOpen: o })}
            />
            {summary && <HardToReadChip />}
          </StudioTopBar>
          <div ref={bodyRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            {ready && (
              <>
                <StudioRail
                  tabs={TABS}
                  value={tab}
                  open={drawerOpen && !panel}
                  onSelect={(t) => studioUi.openTab(t)}
                  keysBack={focusWork}
                />
                {drawerOpen && !panel && <StudioLibrary />}
                <Stage />
                <StudioSidePanel />
              </>
            )}
          </div>
          <LeaveConfirm />
          <DeleteConfirm />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
