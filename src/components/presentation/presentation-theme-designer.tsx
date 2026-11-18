import { useEffect, useRef } from "react"
import {
  TypeIcon,
  SquareIcon,
  CircleIcon,
  MinusIcon,
  ImageIcon,
  Undo2Icon,
  Redo2Icon,
  SaveIcon,
  PlusIcon,
  Trash2Icon,
  StarIcon,
} from "lucide-react"
import { notify } from "@/engine/notify"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { usePresentationStore } from "@/stores/presentation-store"
import { EditorCanvas } from "@/components/presentation/editor-canvas"
import { ElementInspector } from "@/components/presentation/element-inspector"
import { ScaledSlideView } from "@/components/presentation/slide-view"
import { flattenForDisplay } from "@/lib/flatten-slide"
import type { PresentationTheme } from "@/types"

/**
 * Presentation theme designer. A theme is a `SlideMaster`, the deck-wide
 * background and overlay elements. `openThemeDesigner` sets up a scratch draft
 * whose master is the theme, so the deck editor's `EditorCanvas` and
 * `ElementInspector` edit it in master mode. Lives in the Theme Designer's
 * "Presentation" tab.
 */
export function PresentationThemeDesigner() {
  const themes = usePresentationStore((s) => s.themes)
  const themeEditingId = usePresentationStore((s) => s.themeEditingId)
  const themeDraftName = usePresentationStore((s) => s.themeDraftName)
  const defaultId = usePresentationStore((s) => s.defaultPresentationThemeId)
  const canUndo = usePresentationStore((s) => s.past.length > 0)
  const canRedo = usePresentationStore((s) => s.future.length > 0)
  const imageRef = useRef<HTMLInputElement>(null)
  const store = usePresentationStore.getState()

  // Saving overwrites a custom theme. A built-in or new theme saves as a copy.
  const editing = themes.find((t) => t.id === themeEditingId)
  const willOverwrite = !!editing && !editing.builtin

  // Only seed a draft when nothing is being edited. This component unmounts on
  // every tab switch in the Theme Designer, and the draft has to survive that.
  // `theme-designer.tsx` cleans it up when the modal closes.
  useEffect(() => {
    const s = usePresentationStore.getState()
    if (s.themeEditingId == null) {
      s.openThemeDesigner(s.defaultPresentationThemeId ?? s.themes[0]?.id)
    }
  }, [])

  // Delete, undo and redo for this editor. Ignored while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return
      const s = usePresentationStore.getState()
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault()
        s.deleteSelected()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault()
        if (e.shiftKey) s.redo()
        else s.undo()
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault()
        s.redo()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const onPickImage = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      const src = String(reader.result)
      const img = new Image()
      img.onload = () => store.addImage(src, img.naturalWidth, img.naturalHeight)
      img.onerror = () => store.addImage(src, 600, 400)
      img.src = src
    }
    reader.readAsDataURL(file)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3">
        <Input
          value={themeDraftName}
          onChange={(e) => store.setThemeDraftName(e.target.value)}
          className="h-8 w-48 text-sm font-medium"
          placeholder="Theme name"
        />

        <div className="mx-1 h-6 w-px bg-border" />

        <Button variant="outline" size="icon-sm" title="Add text" onClick={() => store.addText()}>
          <TypeIcon className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          title="Add rectangle"
          onClick={() => store.addShape("rect")}
        >
          <SquareIcon className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          title="Add ellipse"
          onClick={() => store.addShape("ellipse")}
        >
          <CircleIcon className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          title="Add line / bar"
          onClick={() => store.addShape("line")}
        >
          <MinusIcon className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          title="Add image"
          onClick={() => imageRef.current?.click()}
        >
          <ImageIcon className="size-4" />
        </Button>

        <div className="mx-1 h-6 w-px bg-border" />

        <Button
          variant="outline"
          size="icon-sm"
          title="Undo (Ctrl+Z)"
          disabled={!canUndo}
          onClick={() => store.undo()}
        >
          <Undo2Icon className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          title="Redo (Ctrl+Shift+Z)"
          disabled={!canRedo}
          onClick={() => store.redo()}
        >
          <Redo2Icon className="size-4" />
        </Button>

        <div className="flex-1" />

        <Button
          className="bg-primary text-primary-foreground hover:bg-primary/80"
          onClick={() => {
            store.saveThemeDesigner()
            notify.success(willOverwrite ? "Theme updated" : "Theme saved")
          }}
          title={
            willOverwrite
              ? "Overwrite this theme"
              : "Save as a new theme (built-ins can't be overwritten)"
          }
        >
          <SaveIcon className="size-4" />
          {willOverwrite ? "Save theme" : "Save as new"}
        </Button>
      </div>

      {/* Theme library, master canvas, inspector */}
      <div
        className="min-h-0 flex-1"
        style={{ display: "grid", gridTemplateColumns: "200px 1fr 300px" }}
      >
        <div className="flex min-h-0 flex-col border-r border-border bg-card">
          <div className="flex items-center justify-between px-2 py-2">
            <span className="text-xs font-semibold">Themes</span>
            <Button
              variant="outline"
              size="icon-xs"
              title="New theme"
              onClick={() => store.openThemeDesigner()}
            >
              <PlusIcon className="size-3.5" />
            </Button>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
            {themes.map((theme) => (
              <ThemeRow
                key={theme.id}
                theme={theme}
                active={theme.id === themeEditingId}
                isDefault={theme.id === defaultId}
              />
            ))}
          </div>
        </div>

        <EditorCanvas />
        <ElementInspector />
      </div>

      <input
        ref={imageRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onPickImage(file)
          e.target.value = ""
        }}
      />
    </div>
  )
}

/** A theme card in the library with a preview, name, default toggle and delete. */
function ThemeRow({
  theme,
  active,
  isDefault,
}: {
  theme: PresentationTheme
  active: boolean
  isDefault: boolean
}) {
  const store = usePresentationStore.getState()
  const preview = flattenForDisplay(
    { id: `prev-${theme.id}`, background: theme.master.background, elements: [] },
    theme.master,
  )
  return (
    <div
      onClick={() => store.openThemeDesigner(theme.id)}
      className={cn(
        "group cursor-pointer overflow-hidden rounded-md border transition-colors",
        active ? "border-sel-edge" : "border-border hover:border-primary/50",
      )}
    >
      <div className="relative aspect-video bg-black">
        <ScaledSlideView slide={preview} />
        {isDefault && (
          <span className="absolute top-1 left-1 rounded bg-primary px-1 py-px text-[0.5rem] font-medium text-primary-foreground">
            Default
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1">
        <span className="flex-1 truncate text-[0.6875rem] text-foreground">{theme.name}</span>
        <button
          title="Use for new presentations"
          onClick={(e) => {
            e.stopPropagation()
            store.setDefaultPresentationTheme(theme.id)
          }}
          className="shrink-0"
        >
          <StarIcon
            className={cn(
              "size-3",
              isDefault ? "fill-primary text-primary" : "text-muted-foreground",
            )}
          />
        </button>
        {!theme.builtin && (
          <button
            title="Delete theme"
            onClick={(e) => {
              e.stopPropagation()
              store.deleteTheme(theme.id)
            }}
            className="shrink-0 text-muted-foreground hover:text-warning"
          >
            <Trash2Icon className="size-3" />
          </button>
        )}
      </div>
    </div>
  )
}
