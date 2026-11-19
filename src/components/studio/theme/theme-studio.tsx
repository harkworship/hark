/**
 * The Studio Scripture theme designer: the top bar, the library rail and
 * drawer, the stage with a real sample verse and its toolbar, the side panels,
 * the hint row and the readability line.
 */
import { useCallback, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import {
  ChevronDownIcon,
  ImageIcon,
  LayersIcon,
  MinusIcon,
  PaletteIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  TypeIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useBroadcastStore } from "@/stores"
import { hydrateBrandKit } from "@/stores/brand-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { Chip, HintRow, StudioMenu, StudioRail, StudioTopBar, type RailTab } from "../shell"
import { stepZoom } from "../slides/studio-ui"
import { ThemeStage } from "./stage"
import { ThemeToolbar } from "./toolbars"
import { ThemeSidePanel } from "./panels"
import { ThemeDrawer } from "./drawers"
import { SAMPLES } from "./samples"
import { themeUi, useThemeUi, type ThemePanel, type ThemeTab } from "./studio-ui"
import {
  cancelMeasure,
  darkenPhoto,
  hasPicture,
  isDirty,
  leaveLook,
  playTransition,
  redo,
  save,
  scheduleMeasure,
  edit,
  stopPlay,
  undo,
  unhoverLook,
} from "./actions"

const bs = () => useBroadcastStore.getState()

const TABS: RailTab<ThemeTab>[] = [
  { id: "looks", label: "Looks", icon: SparklesIcon },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "brand", label: "Brand", icon: PaletteIcon },
  { id: "layers", label: "Layers", icon: LayersIcon },
]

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
 * Keep the readability line current while the studio is open. It measures
 * after the draft, the look on trial or the sample changes.
 */
function startStudio(): () => void {
  void hydrateBrandKit()
  scheduleMeasure(0)
  const unDraft = useBroadcastStore.subscribe((s, prev) => {
    if (s.draftTheme && s.draftTheme !== prev.draftTheme) scheduleMeasure()
    // Moving the photo ends when the photo goes.
    if (themeUi.get().movePhoto && !hasPicture(s.draftTheme)) themeUi.set({ movePhoto: false })
  })
  const unUi = useThemeUi.subscribe((s, prev) => {
    if (s.trial !== prev.trial) scheduleMeasure(0)
    // Moving the photo ends when something else is picked or a look goes on trial.
    if (s.movePhoto && (s.sel !== "background" || s.trial)) themeUi.set({ movePhoto: false })
    // A tile that unmounts under the pointer sends no leave, so closing the
    // Looks drawer ends its hover.
    if (s.hover && (s.tab !== "looks" || !s.drawerOpen || s.panel)) unhoverLook()
  })
  return () => {
    unDraft()
    unUi()
    cancelMeasure()
    unhoverLook()
    stopPlay()
  }
}

/**
 * Esc backs out one step at a time: a Play run, moving the photo, a hovered
 * look, the look on trial, the before and after split, the side panel, then
 * the pick. It never closes the studio. Returns false when there was nothing
 * left to back out of.
 */
function backOut(): boolean {
  const ui = themeUi.get()
  if (ui.confirm) themeUi.set({ confirm: null })
  else if (ui.play) stopPlay()
  else if (ui.movePhoto) themeUi.set({ movePhoto: false })
  else if (ui.hover) unhoverLook()
  else if (ui.trial) leaveLook()
  else if (ui.compare) themeUi.set({ compare: false })
  else if (ui.panel) themeUi.set({ panel: null })
  else if (ui.sel) themeUi.set({ sel: null })
  else return false
  return true
}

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
  const ui = themeUi.get()
  if (mod && (key === "z" || e.code === "KeyZ")) {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  } else if (mod && (key === "y" || e.code === "KeyY")) {
    e.preventDefault()
    redo()
  } else if (mod && key === "s") {
    e.preventDefault()
    save()
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault()
    themeUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, 1) })
  } else if (mod && key === "-") {
    e.preventDefault()
    themeUi.set({ zoom: stepZoom(ui.zoom ?? ui.fitScale, -1) })
  } else if (mod && key === "0") {
    e.preventDefault()
    themeUi.set({ zoom: null })
  }
}

type Hint = [string, string]

const PANEL_HINTS: Record<ThemePanel, Hint[]> = {
  fonts: [
    ["Click", "Use this font"],
    ["Esc", "Close"],
  ],
  effects: [
    ["Click", "Use this effect"],
    ["Esc", "Close"],
  ],
  adjust: [
    ["Drag", "Set a slider"],
    ["Esc", "Close"],
  ],
  filters: [
    ["Click", "Use this filter"],
    ["Esc", "Close"],
  ],
}

/** The hint row under the slide: what the keys and mouse do right now. */
function useHints(): Hint[] {
  const menuOpen = useThemeUi((s) => s.menuOpen)
  const trial = useThemeUi((s) => !!s.trial)
  const compare = useThemeUi((s) => s.compare)
  const panel = useThemeUi((s) => s.panel)
  const sel = useThemeUi((s) => s.sel)
  const movePhoto = useThemeUi((s) => s.movePhoto)
  const looks = useThemeUi((s) => s.tab === "looks" && s.drawerOpen)
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  if (menuOpen) return [["Esc", "Close"]]
  if (movePhoto)
    return [
      ["Drag", "Move the photo inside"],
      ["Arrow keys", "Nudge, Shift for more"],
      ["Esc", "Done"],
    ]
  if (trial)
    return [
      ["Hover", "Preview"],
      ["Click", "Try another look"],
      ["Esc", "Go back"],
    ]
  if (compare)
    return [
      ["Drag", "Move the split"],
      ["Esc", "Stop comparing"],
    ]
  if (panel) return PANEL_HINTS[panel]
  if (sel === "logo")
    return [
      ["Drag", "Move the logo"],
      ["Shift-drag a corner", "Keep its shape"],
      ["Right-click", "More options"],
    ]
  if (sel === "verse" || sel === "reference" || sel === "label")
    return [
      ["Drag", "Move"],
      ["Arrow keys", "Nudge, Shift for 10"],
      ["Right-click", "More options"],
    ]
  if (sel === "background" && picture)
    return [
      ["Double-click", "Move the photo inside"],
      ["Del", "Remove photo"],
      ["Esc", "Clear the pick"],
    ]
  if (sel === "background" || sel === "shade")
    return [
      ["Click the words", "Pick the text"],
      ["Esc", "Clear the pick"],
    ]
  if (looks)
    return [
      ["Hover", "Preview"],
      ["Click", "Try this look"],
      ["Ctrl Z", "Undo"],
    ]
  return [
    ["Click", "Pick a layer"],
    ["Ctrl wheel", "Zoom"],
    ["Ctrl Z", "Undo"],
  ]
}

/** Its own component so a change of hint doesn't re-render the stage. */
function StageHints() {
  return <HintRow hints={useHints()} />
}

/** "Easy to read" or the amber "Hard to read" banner for the sample on show. */
function ReadabilityLine() {
  const sample = useThemeUi((s) => s.sample)
  const result = useThemeUi((s) => s.readability[s.sample] ?? null)
  const picture = useBroadcastStore((s) => hasPicture(s.draftTheme))
  const previewing = useThemeUi((s) => !!s.trial)
  const shadeOn = useBroadcastStore((s) => !!s.draftTheme?.textBox.enabled)
  const name = SAMPLES[sample].name
  if (!result) {
    return (
      <p className="text-[13px] text-text-2" role="status">
        Checking how easy {name} is to read
      </p>
    )
  }
  if (result.ok) {
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2" role="status">
        <span aria-hidden className="size-2 rounded-full bg-text-2" />
        Easy to read · {name}
      </p>
    )
  }
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-3 rounded-full border border-warning/60 bg-warning/10 py-1 pr-1 pl-3"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      <span className="truncate text-[13px] text-text">
        <span className="font-semibold">Hard to read · {name}</span>
        <span className="text-text-2">
          {" "}
          · {picture ? "Darken the photo or add a shade" : "Change the text or background colour"}
        </span>
      </span>
      {!previewing &&
        (picture ? (
          <Button size="sm" variant="secondary" onClick={darkenPhoto}>
            Darken photo
          </Button>
        ) : !shadeOn ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              edit((t) => ({
                ...t,
                textBox: { ...t.textBox, enabled: true },
                layers: { ...t.layers, shade: { ...t.layers?.shade, hidden: false } },
              }))
              themeUi.set({ sel: "shade" })
            }}
          >
            Add a shade
          </Button>
        ) : null)}
    </div>
  )
}

function SampleChips() {
  const sample = useThemeUi((s) => s.sample)
  const results = useThemeUi((s) => s.readability)
  return (
    // Narrow stages drop "Try it with" and use short names. Past that the row
    // scrolls, so it never runs under the zoom controls.
    <div
      className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1"
      role="group"
      aria-label="Try it with"
    >
      <span aria-hidden className="shrink-0 text-[13px] text-text-2 @max-[56rem]/stage:hidden">
        Try it with
      </span>
      {SAMPLES.map((s, i) => {
        const bad = results[i] && !results[i].ok
        return (
          <Chip
            key={s.id}
            on={sample === i}
            className="h-8"
            aria-label={bad ? `${s.chip}, hard to read` : s.chip}
            onClick={() => themeUi.set({ sample: i })}
          >
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              {bad && <span aria-hidden className="size-2 rounded-full bg-warning" />}
              <span className="@max-[56rem]/stage:hidden">{s.chip}</span>
              <span className="hidden @max-[56rem]/stage:inline">{s.name}</span>
            </span>
          </Chip>
        )
      })}
    </div>
  )
}

/** Runs the theme's transition on the stage from black, as the output would air it. */
function PlayButton() {
  return (
    <Button variant="outline" size="sm" className="shrink-0" onClick={playTransition}>
      <PlayIcon />
      <span className="@max-[40rem]/stage:sr-only">Play transition</span>
    </Button>
  )
}

function ZoomControls() {
  const zoom = useThemeUi((s) => s.zoom)
  const fit = useThemeUi((s) => s.fitScale)
  const k = zoom ?? fit
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Zoom">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        onClick={() => themeUi.set({ zoom: stepZoom(k, -1) })}
      >
        <MinusIcon />
      </Button>
      <span className="w-12 text-center text-[13px] text-text-2 tabular-nums">
        {Math.round(k * 100)}%
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        onClick={() => themeUi.set({ zoom: stepZoom(k, 1) })}
      >
        <PlusIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={zoom === null}
        onClick={() => themeUi.set({ zoom: null })}
      >
        Fit
      </Button>
    </div>
  )
}

function Stage() {
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  return (
    <main
      aria-label="Theme"
      className="@container/stage flex min-w-0 flex-1 flex-col overflow-hidden rounded-card bg-surface"
    >
      <div className="grid h-[72px] shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
        <span className="truncate pl-2 text-[13px] text-text-2">Main screen · 16:9</span>
        <ThemeToolbar />
        <label className="flex items-center justify-end gap-2 text-[13px] text-text-2">
          <input
            type="checkbox"
            checked={edgeGuide}
            onChange={(e) => themeUi.set({ edgeGuide: e.target.checked })}
            className="size-4 accent-[var(--color-action)] outline-none focus-visible:shadow-focus"
          />
          Screen edge guide
        </label>
      </div>
      <ThemeStage />
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-4 px-6 py-1">
        <StageHints />
        <ReadabilityLine />
      </div>
      <div
        data-testid="stage-bottom-bar"
        className="flex h-14 shrink-0 items-center gap-3 border-t border-hairline px-6 @max-[40rem]/stage:px-3"
      >
        <SampleChips />
        <PlayButton />
        <ZoomControls />
      </div>
    </main>
  )
}

/** Song and Presentation themes still use their own designers. */
function KindSwitch() {
  return (
    <StudioMenu
      title="Theme for"
      onOpenChange={(o) => themeUi.set({ menuOpen: o })}
      trigger={
        <Button variant="secondary" size="sm" className="border-transparent">
          Scripture
          <ChevronDownIcon />
        </Button>
      }
      spec={[
        { label: "Scripture", checked: true, onSelect: () => {} },
        { label: "Song", onSelect: () => bs().setDesignerTab("song") },
        { label: "Presentation", onSelect: () => bs().setDesignerTab("presentation") },
      ]}
    />
  )
}

/** Asks before leaving with unsaved changes. */
function LeaveConfirm({ onLeave }: { onLeave: () => void }) {
  const open = useThemeUi((s) => s.confirm === "leave")
  if (!open) return null
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-ink/60">
      <div
        role="alertdialog"
        aria-labelledby="theme-leave-title"
        className="w-[420px] rounded-card bg-surface p-6 text-text shadow-lifted"
      >
        <h2 id="theme-leave-title" className="font-display text-[22px] font-semibold">
          Save changes to this theme?
        </h2>
        <p className="mt-2 text-[14px] text-text-2">
          Leaving without saving puts the theme back as it was.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => themeUi.set({ confirm: null })}>
            Keep editing
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              themeUi.set({ confirm: null })
              onLeave()
            }}
          >
            Don&apos;t save
          </Button>
          <Button
            // The studio's only way out with changes, so it takes focus.
            autoFocus
            onClick={() => {
              themeUi.set({ confirm: null })
              if (save()) onLeave()
            }}
          >
            Save and leave
          </Button>
        </div>
      </div>
    </div>
  )
}

function hardCount(results: ({ ok: boolean } | null)[]): string | null {
  const n = results.filter((r) => r && !r.ok).length
  if (!n) return null
  return `${n} hard-to-read ${n === 1 ? "verse" : "verses"}`
}

/** Full-screen Scripture theme designer. Open while the designer is on the Scripture tab. */
export function ThemeStudio() {
  const isOpen = useBroadcastStore((s) => s.isDesignerOpen)
  const name = useBroadcastStore((s) => s.draftTheme?.name ?? "")
  const builtin = useBroadcastStore((s) => !!s.draftTheme?.builtin)
  const canUndo = useThemeUi((s) => s.past.length > 0)
  const canRedo = useThemeUi((s) => s.future.length > 0)
  const tab = useThemeUi((s) => s.tab)
  const drawerOpen = useThemeUi((s) => s.drawerOpen)
  const panel = useThemeUi((s) => s.panel)
  const previewing = useThemeUi((s) => !!s.trial)
  const warning = useThemeUi((s) => hardCount(s.readability))
  const saved = useThemeUi((s) => s.savedDraft)
  // A boolean, so a slider drag doesn't re-render the whole studio.
  const dirty = useBroadcastStore((s) => !!s.draftTheme && s.draftTheme !== saved)

  // On our own element, not the Radix content: Radix rebuilds its composed ref
  // on each render, which would stop Play and the hover every time.
  const bodyRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    return startStudio()
  }, [])

  const leave = () => {
    leaveLook()
    bs().setDesignerOpen(false)
    usePresentationStore.getState().closeThemeDesigner()
  }
  const back = () => {
    if (isDirty()) themeUi.set({ confirm: "leave" })
    else leave()
  }

  const doneWhy = previewing ? "Use or go back first" : !dirty ? "No changes to save" : null
  const status = builtin ? "Scripture theme · Saving makes your own copy" : "Scripture theme"

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && back()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-studio-root
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-canvas text-text outline-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            themeUi.reset(bs().draftTheme)
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onKeyDown={onStudioKey}
        >
          <DialogPrimitive.Title className="sr-only">Scripture theme studio</DialogPrimitive.Title>
          <StudioTopBar
            name={name}
            onRename={(n) => bs().updateDraft({ name: n })}
            status={status}
            onBack={back}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            saveState={previewing ? "trial" : dirty ? "unsaved" : "saved"}
            onDone={save}
            doneLabel="Save theme"
            doneDisabledReason={doneWhy}
            warning={warning}
          >
            <KindSwitch />
          </StudioTopBar>
          <div ref={bodyRef} className="flex min-h-0 flex-1 gap-2.5 px-4 pb-4">
            <StudioRail
              tabs={TABS}
              value={tab}
              open={drawerOpen && !panel}
              onSelect={(t) => themeUi.openTab(t)}
            />
            {drawerOpen && !panel && <ThemeDrawer />}
            <Stage />
            <ThemeSidePanel />
          </div>
          <LeaveConfirm onLeave={leave} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
