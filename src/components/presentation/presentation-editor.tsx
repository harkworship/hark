import { useEffect, useRef, useState } from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import {
  TypeIcon,
  SquareIcon,
  CircleIcon,
  MinusIcon,
  ImageIcon,
  FilmIcon,
  Undo2Icon,
  Redo2Icon,
  SaveIcon,
  XIcon,
} from "lucide-react"
import { convertFileSrc } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DialogNotices, FLOATING_NOTICES } from "@/components/shell/notices"
import { usePresentationStore } from "@/stores/presentation-store"
import { pickThemeBackgroundVideo } from "@/lib/theme-designer-files"
import { SlideList } from "@/components/presentation/slide-list"
import { EditorCanvas } from "@/components/presentation/editor-canvas"
import { ElementInspector } from "@/components/presentation/element-inspector"
import { PresentationThemePicker } from "@/components/presentation/presentation-theme-picker"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"

/** Full-screen slide editor. Uses the same overlay layout as the theme designer. */
export function PresentationEditor() {
  const isOpen = usePresentationStore((s) => s.isEditorOpen)
  const draft = usePresentationStore((s) => s.draft)
  const canUndo = usePresentationStore((s) => s.past.length > 0)
  const canRedo = usePresentationStore((s) => s.future.length > 0)
  const activeThemeId = usePresentationStore((s) => s.activeThemeId)
  const themes = usePresentationStore((s) => s.themes)
  const imageRef = useRef<HTMLInputElement>(null)
  const [namingOpen, setNamingOpen] = useState(false)
  const [themeName, setThemeName] = useState("")

  // Delete, undo and redo for this editor. Ignored while typing.
  useEffect(() => {
    if (!isOpen) return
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
  }, [isOpen])

  const store = usePresentationStore.getState()

  // Save overwrites the deck's custom theme. With a built-in theme or none, ask
  // for a name in our own dialog and save a new theme.
  const appliedTheme = activeThemeId ? themes.find((t) => t.id === activeThemeId) : undefined
  const canOverwrite = !!appliedTheme && !appliedTheme.builtin

  const saveTheme = () => {
    if (canOverwrite && appliedTheme) {
      store.overwriteTheme(appliedTheme.id)
      notify.success(`Updated “${appliedTheme.name}”`)
    } else {
      setThemeName(draft?.title ?? "Theme")
      setNamingOpen(true)
    }
  }
  const confirmSaveAsNew = () => {
    store.saveMasterAsTheme(themeName.trim() || draft?.title || "Theme")
    setNamingOpen(false)
    notify.success("Theme saved")
  }

  const onPickVideo = () => {
    void (async () => {
      const path = await pickThemeBackgroundVideo()
      if (path) store.addVideo(convertFileSrc(path), path)
    })()
  }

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
    <>
      <DialogPrimitive.Root
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) usePresentationStore.getState().closeEditor()
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/80" />
          <DialogPrimitive.Content
            className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground outline-none"
            aria-describedby={undefined}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <DialogPrimitive.Title className="sr-only">Presentation Editor</DialogPrimitive.Title>
            <DialogNotices className={FLOATING_NOTICES} />

            <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-card px-4">
              <Input
                value={draft?.title ?? ""}
                onChange={(e) => store.setTitle(e.target.value)}
                className="h-8 w-56 text-sm font-medium"
                placeholder="Presentation title"
              />

              <PresentationThemePicker />
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={saveTheme}
                title={
                  canOverwrite
                    ? `Overwrite “${appliedTheme?.name}”`
                    : "Save the master as a new theme"
                }
              >
                <SaveIcon className="size-3.5" />
                {canOverwrite ? "Update theme" : "Save as theme"}
              </Button>

              <div className="mx-1 h-6 w-px bg-border" />

              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon-sm"
                  title="Add text"
                  onClick={() => store.addText()}
                >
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
                <Button variant="outline" size="icon-sm" title="Add video" onClick={onPickVideo}>
                  <FilmIcon className="size-4" />
                </Button>
              </div>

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
                  store.saveEditor()
                  store.closeEditor()
                }}
              >
                <SaveIcon className="size-4" />
                Save
              </Button>
              <Button variant="ghost" onClick={() => store.closeEditor()}>
                <XIcon strokeWidth={2} />
                Close
              </Button>
            </div>

            <div
              className="min-h-0 flex-1"
              style={{ display: "grid", gridTemplateColumns: "200px 1fr 300px" }}
            >
              <SlideList />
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
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      {/* Name dialog for "save as new theme". Browser prompts don't work here. */}
      <Dialog open={namingOpen} onOpenChange={setNamingOpen}>
        <DialogContent className="gap-3 sm:max-w-[360px]" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Save as theme</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            value={themeName}
            onChange={(e) => setThemeName(e.target.value)}
            placeholder="Theme name"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                confirmSaveAsNew()
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setNamingOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={confirmSaveAsNew}>
              Save theme
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
