import { useCallback, useEffect, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import {
  CheckIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { useSongStore } from "@/stores/song-store"
import { useSongs } from "@/hooks/use-songs"
import type { HymnalInfo } from "@/types"

// ── Backend types ──────────────────────────────────────────────────────────────

interface ImportResult {
  slug: string
  name: string
  imported: number
  skipped: number
  errors: string[]
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Turn a file-path stem like "open-hymnal-project" → "Open Hymnal Project". */
function stemToTitle(stem: string): string {
  return stem
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
}

/** Extract the basename stem from an OS path (handles both / and \). */
function pathStem(filePath: string): string {
  const base = filePath.replace(/.*[/\\]/, "")
  return base.replace(/\.[^.]*$/, "")
}

// ── Inline rename field ────────────────────────────────────────────────────────

function RenameField({
  name,
  onCommit,
  onCancel,
}: {
  name: string
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(name)
  const cancelledRef = useRef(false)

  const commit = useCallback(
    (val: string) => {
      if (cancelledRef.current) return
      const trimmed = val.trim()
      if (trimmed && trimmed !== name) onCommit(trimmed)
      else onCancel()
    },
    [name, onCommit, onCancel],
  )

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") {
            cancelledRef.current = false
            commit(value)
          } else if (e.key === "Escape") {
            cancelledRef.current = true
            onCancel()
          }
        }}
        onFocus={(e) => {
          cancelledRef.current = false
          e.currentTarget.select()
        }}
        className="h-6 min-w-0 flex-1 text-xs"
      />
      <Button
        variant="ghost"
        size="icon-xs"
        title="Confirm rename"
        onClick={() => {
          cancelledRef.current = false
          commit(value)
        }}
      >
        <CheckIcon className="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title="Cancel"
        onClick={() => {
          cancelledRef.current = true
          onCancel()
        }}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  )
}

// ── Name-prompt modal ──────────────────────────────────────────────────────────

function NamePrompt({
  label,
  defaultValue,
  busy,
  onConfirm,
  onCancel,
}: {
  label: string
  defaultValue: string
  busy: boolean
  onConfirm: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(defaultValue)

  const confirm = () => {
    const trimmed = value.trim()
    if (trimmed) onConfirm(trimmed)
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3">
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") confirm()
          else if (e.key === "Escape") onCancel()
        }}
        className="h-7 text-xs"
        disabled={busy}
      />
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button size="sm" onClick={confirm} disabled={busy || !value.trim()}>
          {busy ? "Importing…" : "Import"}
        </Button>
      </div>
    </div>
  )
}

// ── Hymnal row ─────────────────────────────────────────────────────────────────

function HymnalRow({
  hymnal,
  busy,
  onRename,
  onDelete,
}: {
  hymnal: HymnalInfo
  busy: boolean
  onRename: (slug: string, name: string) => Promise<void>
  onDelete: (slug: string, name: string) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Auto-reset the two-step delete confirm after 3 s.
  const startConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    confirmTimerRef.current = setTimeout(() => setConfirmDelete(false), 3000)
  }, [])

  useEffect(
    () => () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    },
    [],
  )

  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
      {/* Name / rename field */}
      {renaming ? (
        <RenameField
          name={hymnal.name}
          onCommit={(name) => {
            setRenaming(false)
            void onRename(hymnal.slug, name)
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground">
            {hymnal.name}
          </span>
          <span className="text-[0.625rem] text-muted-foreground">
            {hymnal.songCount} {hymnal.songCount === 1 ? "song" : "songs"}
            {hymnal.language !== "en" && ` · ${hymnal.language.toUpperCase()}`}
          </span>
        </div>
      )}

      {/* Builtin badge or actions */}
      {hymnal.builtin ? (
        <Badge variant="outline" className="shrink-0 text-[0.5625rem] text-muted-foreground">
          Built-in
        </Badge>
      ) : (
        !renaming && (
          <div className="flex shrink-0 items-center gap-0.5">
            {/* Rename */}
            <Button
              variant="ghost"
              size="icon-xs"
              title="Rename"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(false)
                setRenaming(true)
              }}
            >
              <PencilIcon className="size-3" />
            </Button>

            {/* Two-step delete */}
            {confirmDelete ? (
              <Button
                variant="destructive"
                size="xs"
                className="h-6 gap-1 text-[0.625rem]"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(false)
                  onDelete(hymnal.slug, hymnal.name)
                }}
              >
                <Trash2Icon className="size-3" />
                Confirm
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon-xs"
                title="Delete hymnal"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(true)
                  startConfirmTimer()
                }}
              >
                <Trash2Icon className="size-3" />
              </Button>
            )}
          </div>
        )
      )}
    </div>
  )
}

// ── Import actions bar ─────────────────────────────────────────────────────────

type PendingImport =
  | { kind: "openlyrics"; path: string; defaultName: string }
  | { kind: "txt-folder"; path: string; defaultName: string }
  | null

function ImportActionsBar({
  pending,
  busy,
  onPendingChange,
  onImportOpenLyrics,
  onImportJson,
  onImportTxtFolder,
}: {
  pending: PendingImport
  busy: boolean
  onPendingChange: (p: PendingImport) => void
  onImportOpenLyrics: (path: string, name: string) => Promise<void>
  onImportJson: (path: string) => Promise<void>
  onImportTxtFolder: (path: string, name: string) => Promise<void>
}) {
  const pickOpenLyrics = async () => {
    const selected = await open({
      filters: [{ name: "OpenLyrics archive", extensions: ["zip"] }],
    })
    if (!selected) return
    const filePath = Array.isArray(selected) ? selected[0] : selected
    if (!filePath) return
    const defaultName = stemToTitle(pathStem(filePath))
    onPendingChange({ kind: "openlyrics", path: filePath, defaultName })
  }

  const pickJson = async () => {
    const selected = await open({
      filters: [{ name: "Hark Hymnal JSON", extensions: ["json"] }],
    })
    if (!selected) return
    const filePath = Array.isArray(selected) ? selected[0] : selected
    if (!filePath) return
    await onImportJson(filePath)
  }

  const pickTxtFolder = async () => {
    const selected = await open({ directory: true })
    if (!selected) return
    const folderPath = Array.isArray(selected) ? selected[0] : selected
    if (!folderPath) return
    const defaultName = stemToTitle(pathStem(folderPath))
    onPendingChange({ kind: "txt-folder", path: folderPath, defaultName })
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
          Import
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={busy || pending !== null}
          onClick={() => void pickOpenLyrics()}
        >
          OpenLyrics (.zip)
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={busy || pending !== null}
          onClick={() => void pickJson()}
        >
          Hark JSON (.json)
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={busy || pending !== null}
          onClick={() => void pickTxtFolder()}
        >
          Text folder
        </Button>
      </div>

      {/* Inline name-prompt for formats that need one */}
      {pending?.kind === "openlyrics" && (
        <NamePrompt
          label="Hymnal name"
          defaultValue={pending.defaultName}
          busy={busy}
          onConfirm={(name) => {
            onPendingChange(null)
            void onImportOpenLyrics(pending.path, name)
          }}
          onCancel={() => onPendingChange(null)}
        />
      )}
      {pending?.kind === "txt-folder" && (
        <NamePrompt
          label="Hymnal name"
          defaultValue={pending.defaultName}
          busy={busy}
          onConfirm={(name) => {
            onPendingChange(null)
            void onImportTxtFolder(pending.path, name)
          }}
          onCancel={() => onPendingChange(null)}
        />
      )}
    </div>
  )
}

// ── Main dialog ────────────────────────────────────────────────────────────────

export function ManageHymnalsDialog({
  open: dialogOpen,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { loadHymnals, search } = useSongs()
  const hymnals = useSongStore((s) => s.hymnals)
  const selectedHymnal = useSongStore((s) => s.selectedHymnal)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingImport>(null)

  // Reload hymnals whenever the dialog opens.
  useEffect(() => {
    if (dialogOpen) {
      void loadHymnals()
    }
  }, [dialogOpen, loadHymnals])

  const afterImport = useCallback(
    async (result: ImportResult) => {
      // Success toast.
      let msg = `Imported "${result.name}" — ${result.imported} ${result.imported === 1 ? "song" : "songs"}`
      if (result.skipped > 0) msg += `, ${result.skipped} skipped`
      notify.success(msg)

      // Show first error + count as a secondary warning if any.
      if (result.errors.length > 0) {
        const first = result.errors[0]
        const extra = result.errors.length - 1
        notify.warn(extra > 0 ? `${first} (+${extra} more)` : first)
      }

      // Reload hymnal list and switch selection to the newly imported hymnal.
      // Run a fresh empty-query browse of the newly-selected hymnal so the
      // song list reflects the new collection immediately.
      await loadHymnals()
      useSongStore.getState().setSelectedHymnal(result.slug)
      await search("")
    },
    [loadHymnals, search],
  )

  const handleImportOpenLyrics = useCallback(
    async (path: string, name: string) => {
      setBusy(true)
      try {
        const result = await invoke<ImportResult>("import_openlyrics", {
          path,
          name,
        })
        await afterImport(result)
      } catch (err) {
        notify.error(String(err))
      } finally {
        setBusy(false)
      }
    },
    [afterImport],
  )

  const handleImportJson = useCallback(
    async (path: string) => {
      setBusy(true)
      try {
        const result = await invoke<ImportResult>("import_hark_hymnal", {
          path,
        })
        await afterImport(result)
      } catch (err) {
        notify.error(String(err))
      } finally {
        setBusy(false)
      }
    },
    [afterImport],
  )

  const handleImportTxtFolder = useCallback(
    async (path: string, name: string) => {
      setBusy(true)
      try {
        const result = await invoke<ImportResult>("import_hark_hymnal", {
          path,
          name,
        })
        await afterImport(result)
      } catch (err) {
        notify.error(String(err))
      } finally {
        setBusy(false)
      }
    },
    [afterImport],
  )

  const handleRename = useCallback(
    async (slug: string, name: string) => {
      setBusy(true)
      try {
        await invoke("rename_hymnal", { slug, name })
        notify.success(`Renamed to "${name}"`)
        await loadHymnals()
      } catch (err) {
        notify.error(String(err))
      } finally {
        setBusy(false)
      }
    },
    [loadHymnals],
  )

  const handleDelete = useCallback(
    (slug: string, name: string) => {
      void (async () => {
        setBusy(true)
        try {
          await invoke("delete_hymnal", { slug })
          notify.success(`Deleted "${name}"`)
          await loadHymnals()
          // If the deleted hymnal was selected, fall back to "sda" and run a
          // fresh empty-query browse of the newly-selected hymnal.
          if (selectedHymnal === slug) {
            const hymnalsNow = useSongStore.getState().hymnals
            const fallback = hymnalsNow.some((h) => h.slug === "sda")
              ? "sda"
              : (hymnalsNow[0]?.slug ?? null)
            useSongStore.getState().setSelectedHymnal(fallback)
            await search("")
          }
        } catch (err) {
          notify.error(String(err))
        } finally {
          setBusy(false)
        }
      })()
    },
    [loadHymnals, search, selectedHymnal],
  )

  return (
    <Dialog open={dialogOpen} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] max-w-lg flex-col gap-4 overflow-hidden">
        <DialogHeader>
          <DialogTitle>Manage hymnals</DialogTitle>
          <DialogDescription>
            Import new collections, rename, or delete user-imported hymnals.
            Built-in hymnals cannot be modified.
          </DialogDescription>
        </DialogHeader>

        {/* Hymnal list */}
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
          {hymnals.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              No hymnals loaded
            </p>
          ) : (
            hymnals.map((hymnal) => (
              <HymnalRow
                key={hymnal.slug}
                hymnal={hymnal}
                busy={busy}
                onRename={handleRename}
                onDelete={handleDelete}
              />
            ))
          )}
        </div>

        {/* Import actions (always visible at bottom) */}
        <div className="shrink-0 border-t border-border pt-3">
          <ImportActionsBar
            pending={pending}
            busy={busy}
            onPendingChange={setPending}
            onImportOpenLyrics={handleImportOpenLyrics}
            onImportJson={handleImportJson}
            onImportTxtFolder={handleImportTxtFolder}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
