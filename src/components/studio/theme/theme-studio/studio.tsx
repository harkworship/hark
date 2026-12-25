/** The Scripture and Song studios. */
import type { RailTab } from "../../shell"
import type { ThemeTab, ThemeMode } from "../studio-ui"
import {
  SparklesIcon,
  TypeIcon,
  ImageIcon,
  PaletteIcon,
  LayersIcon,
  LayoutGridIcon,
  ListIcon,
} from "lucide-react"
import type { DesignerTab } from "../../theme-kind"
import {
  leaveLook,
  save,
  isDirty,
  deleteTheme,
  releasePhotos,
  askToLeave,
  undo,
  redo,
} from "../actions"
import { useThemeUi, themeUi } from "../studio-ui"
import {
  LeaveConfirm as LeaveConfirmDialog,
  DeleteConfirm as DeleteConfirmDialog,
  KindSwitch,
} from "../../theme-kind"
import { answerLeave } from "../../theme-session"
import { useBroadcastStore } from "@/stores"
import { isEditingOnScreen, isThemeOnScreen } from "@/stores/broadcast-store"
import { useReachesRoom } from "@/stores/reaches-room"
import { BUILTIN_THEMES } from "@/lib/builtin-themes"
import { useCallback } from "react"
import { usePresentationStore } from "@/stores/presentation-store"
import { Dialog as DialogPrimitive } from "radix-ui"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import { cn } from "@/lib/utils"
import { StudioTopBar, StudioRail } from "../../shell"
import { ThemeDrawer } from "../drawers"
import { ThemeSidePanel } from "../panels"
import { bs } from "../actions/edit"
import { focusSlide, refocusIfLost } from "../focus"
import { startStudio, onStudioKey } from "./session"
import { Stage } from "./stage-area"

const SCRIPTURE_TABS: RailTab<ThemeTab>[] = [
  { id: "looks", label: "Looks", icon: SparklesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: PaletteIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

const SONG_TABS: RailTab<ThemeTab>[] = [
  { id: "looks", label: "Looks", icon: SparklesIcon },
  { id: "layouts", label: "Layouts", icon: LayoutGridIcon },
  { id: "sections", label: "Sections", icon: ListIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: PaletteIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

/**
 * The keys come in from the button behind that opened the studio, then to the
 * slide once it is measured. Left behind, they would work the hidden desk.
 */
function takeKeys(e: Event) {
  e.preventDefault()
  ;(e.currentTarget as HTMLElement).focus()
  refocusIfLost()
}

/**
 * Move to another kind of theme. Scripture and Song open their default theme
 * here; Presentation keeps its own designer. Unsaved changes are dropped, so
 * callers ask first.
 */
function switchKind(to: DesignerTab) {
  leaveLook()
  const s = bs()
  if (to === "presentation" || to === "summary") {
    s.discardDraft()
  } else {
    const id = to === "song" ? s.songThemeId : s.scriptureThemeId
    const theme = s.themes.find((t) => t.id === id) ?? s.themes[0]
    if (theme) s.startEditing(theme.id)
  }
  s.setDesignerTab(to)
}

/** Asks before leaving with unsaved changes, then does what was asked. */
function LeaveConfirm() {
  const open = useThemeUi((s) => s.confirm === "leave")
  const keep = () => themeUi.set({ confirm: null, afterLeave: null })
  return (
    <LeaveConfirmDialog
      open={open}
      body="Leaving without saving puts the theme back as it was."
      onKeep={keep}
      onAnswer={(saveFirst) =>
        answerLeave(
          {
            take: () => {
              const go = themeUi.get().afterLeave
              keep()
              return go
            },
            save,
            isDirty,
            // A look on trial is never saved, so end it and save the draft under it.
            beforeSave: leaveLook,
          },
          saveFirst,
        )
      }
    />
  )
}

/** Asks before deleting a saved theme. */
function DeleteConfirm() {
  const id = useThemeUi((s) => s.deleting)
  const theme = useBroadcastStore((s) => s.themes.find((t) => t.id === id) ?? null)
  const inUse = useBroadcastStore(
    (s) => !!id && (s.scriptureThemeId === id || s.songThemeId === id),
  )
  const onScreen = useBroadcastStore((s) => isThemeOnScreen(s, id))
  const roomSeesIt = useReachesRoom() && onScreen
  const next = BUILTIN_THEMES[0]!.name
  return (
    <DeleteConfirmDialog
      name={theme?.name ?? null}
      body={
        roomSeesIt
          ? `The room sees this theme now and will change to ${next} at once. This can't be undone.`
          : inUse
            ? `It is a default now, so ${next} takes its place. This can't be undone.`
            : "This can't be undone."
      }
      onKeep={() => themeUi.set({ deleting: null })}
      onDelete={() => theme && deleteTheme(theme.id)}
    />
  )
}

function hardCount(results: ({ ok: boolean } | null)[], song: boolean): string | null {
  const n = results.filter((r) => r && !r.ok).length
  if (!n) return null
  const [one, many] = song ? ["slide", "slides"] : ["verse", "verses"]
  return `${n} hard-to-read ${n === 1 ? one : many}`
}

/**
 * Full-screen theme designer for Scripture or Song themes. Open while the
 * designer is on that tab. Give it a `key` of the kind, so a switch starts a
 * new session.
 */
export function ThemeStudio({
  kind = "scripture",
  onCloseAutoFocus,
}: {
  kind?: ThemeMode
  /** Where focus goes when the studio closes, if not where it was when it opened. */
  onCloseAutoFocus?: (e: Event) => void
}) {
  const song = kind === "song"
  const isOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const name = useBroadcastStore((s) => s.draftTheme?.name ?? "")
  const builtin = useBroadcastStore((s) => !!s.draftTheme?.builtin)
  const canUndo = useThemeUi((s) => s.past.length > 0)
  const canRedo = useThemeUi((s) => s.future.length > 0)
  const tab = useThemeUi((s) => s.tab)
  const drawerOpen = useThemeUi((s) => s.drawerOpen)
  const panel = useThemeUi((s) => s.panel)
  const previewing = useThemeUi((s) => !!s.trial)
  const warning = useThemeUi((s) => hardCount(s.readability, song))
  const saved = useThemeUi((s) => s.savedDraft)
  const saving = useThemeUi((s) => s.saving)
  // A boolean, so a slider drag doesn't re-render the whole studio.
  const dirty = useBroadcastStore((s) => !!s.draftTheme && s.draftTheme !== saved)
  const onScreen = useBroadcastStore(isEditingOnScreen)
  const isDefault = useBroadcastStore(
    (s) => !!s.draftTheme && s.draftTheme.id === (song ? s.songThemeId : s.scriptureThemeId),
  )

  // On our own element, not the Radix content: Radix rebuilds its composed ref
  // on each render, which would stop Play and the hover every time.
  const bodyRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      return startStudio(kind)
    },
    [kind],
  )
  const leave = () => {
    leaveLook()
    bs().setDesignerOpen(false)
    releasePhotos()
    usePresentationStore.getState().closeThemeDesigner()
  }
  const back = () => askToLeave(leave)
  const askSwitch = (to: DesignerTab) => askToLeave(() => switchKind(to))

  const doneWhy = previewing
    ? "Use or go back first"
    : saving === "saving"
      ? "Saving"
      : !dirty
        ? "No changes to save"
        : null
  const kindName = song ? "Song theme" : "Scripture theme"
  // Saving a built-in makes the copy the default, so it is used too.
  const used = builtin || isDefault
  const status = builtin
    ? `${kindName} · Saving makes your own copy`
    : !isDefault
      ? `${kindName} · Not the default`
      : song
        ? "Song theme · Used for all hymns"
        : kindName

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && back()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-studio-root
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          onOpenAutoFocus={takeKeys}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onCloseAutoFocus={onCloseAutoFocus}
          onKeyDown={onStudioKey}
        >
          <DialogPrimitive.Title className="sr-only">
            {song ? "Song theme studio" : "Scripture theme studio"}
          </DialogPrimitive.Title>
          {/* The Studio's top bar is 72px, so the notices sit 8px below it. */}
          <DialogNotices className={cn(FLOATING_NOTICES, "top-20 max-h-[calc(100%-88px)]")} />
          <StudioTopBar
            name={name}
            onRename={(n) => bs().updateDraft({ name: n })}
            status={status}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            saveState={
              previewing
                ? "trial"
                : saving === "saving"
                  ? "saving"
                  : !dirty
                    ? "saved"
                    : saving === "failed"
                      ? "failed"
                      : "unsaved"
            }
            onDone={() => void save()}
            doneLabel={song && used ? "Save for all hymns" : "Save theme"}
            doneDisabledReason={doneWhy}
            warning={warning}
            onScreen={onScreen}
          >
            <KindSwitch
              kind={kind}
              onSwitch={askSwitch}
              onMenuOpen={(o) => themeUi.set({ menuOpen: o })}
            />
          </StudioTopBar>
          <div ref={bodyRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            <StudioRail
              tabs={song ? SONG_TABS : SCRIPTURE_TABS}
              value={tab}
              open={drawerOpen && !panel}
              onSelect={(t) => themeUi.openTab(t)}
              keysBack={focusSlide}
            />
            {drawerOpen && !panel && <ThemeDrawer />}
            <Stage kind={kind} />
            <ThemeSidePanel />
          </div>
          <LeaveConfirm />
          <DeleteConfirm />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
