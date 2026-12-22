import { useCallback, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { notify } from "@/engine/notify"
import { CheckIcon, PencilIcon, Trash2Icon, XIcon } from "lucide-react"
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
import { Switch } from "@/components/ui/switch"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import { songActions, useSongs } from "@/hooks/use-songs"
import { numberHymnalOn } from "@/lib/hymnal-visibility"
import { cn } from "@/lib/utils"
import type { HymnalInfo } from "@/types"
import { forgetSongs } from "@/search/data"
import { AddHymnalRows } from "@/components/settings/add-packs"
import { Loader } from "@/components/ui/loader"

interface ImportResult {
  slug: string
  name: string
  imported: number
  skipped: number
  errors: string[]
}

/** Turns a file stem like "open-hymnal-project" into "Open Hymnal Project". */
function stemToTitle(stem: string): string {
  return stem
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
}

/** Returns the file name without extension. Accepts / and \ separators. */
function pathStem(filePath: string): string {
  const base = filePath.replace(/.*[/\\]/, "")
  return base.replace(/\.[^.]*$/, "")
}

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
    <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-control/30 p-3">
      <label className="text-xs font-medium text-text-3">{label}</label>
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

function HymnalRow({
  hymnal,
  busy,
  off,
  numbers,
  onSwitch,
  onRename,
  onDelete,
}: {
  hymnal: HymnalInfo
  busy: boolean
  /** Turned off: left out of song lists, searches and detection. */
  off: boolean
  /** Plain hymn numbers go to this hymnal. */
  numbers: boolean
  onSwitch: (slug: string, on: boolean) => void
  onRename: (slug: string, name: string) => Promise<void>
  onDelete: (slug: string, name: string) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // The delete confirmation resets after 3 seconds.
  const startConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    confirmTimerRef.current = setTimeout(() => setConfirmDelete(false), 3000)
  }, [])

  // Drop the pending reset when the row goes.
  const dropTimer = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    }
  }, [])

  return (
    <div
      ref={dropTimer}
      data-hymnal={hymnal.slug}
      className="flex items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-2"
    >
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
        <div className={cn("flex min-w-0 flex-1 flex-col", off && "opacity-50")}>
          <span className="truncate text-sm font-medium text-text">{hymnal.name}</span>
          <span className="text-2xs text-text-3">
            {hymnal.songCount} {hymnal.songCount === 1 ? "song" : "songs"}
            {hymnal.language !== "en" && ` · ${hymnal.language.toUpperCase()}`}
            {off && " · Off"}
            {numbers && " · Hymn numbers go here"}
          </span>
        </div>
      )}

      {hymnal.builtin ? (
        <Badge
          variant="outline"
          className={cn("shrink-0 text-2xs text-text-3", off && "opacity-50")}
        >
          Built-in
        </Badge>
      ) : (
        !renaming && (
          <div className="flex shrink-0 items-center gap-0.5">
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

            {confirmDelete ? (
              <Button
                variant="destructive"
                size="xs"
                className="h-6 gap-1 text-2xs"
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

      <Switch
        aria-label={`Use ${hymnal.name}`}
        checked={!off}
        disabled={busy}
        onCheckedChange={(on) => onSwitch(hymnal.slug, on)}
      />
    </div>
  )
}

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
        <span className="text-2xs font-medium tracking-wider text-text-3 uppercase">Import</span>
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
        {/* The name prompt closes when the import starts, so the wait shows here. */}
        {busy && (
          <span role="status" className="flex items-center gap-2 text-xs text-text-2">
            <Loader />
            Importing…
          </span>
        )}
      </div>

      {/* Some formats need a name before they import. */}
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
  const hymnalsOff = useSettingsStore((s) => s.hymnalsOff)
  const numberHymnal = useSettingsStore((s) => s.numberHymnal)
  const numbersGoTo = numberHymnalOn(hymnals, numberHymnal, hymnalsOff)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingImport>(null)

  // The content mounts each time the dialog opens, so this loads the list
  // then. Radix can hand the same node to the ref again, so each node loads once.
  const loadedFor = useRef<HTMLDivElement | null>(null)
  const loadOnOpen = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || node === loadedFor.current) return
      loadedFor.current = node
      void loadHymnals()
    },
    [loadHymnals],
  )

  const afterImport = useCallback(
    async (result: ImportResult) => {
      let msg = `Imported ${result.imported} ${result.imported === 1 ? "song" : "songs"} into "${result.name}"`
      if (result.skipped > 0) msg += `, ${result.skipped} skipped`

      // One notice: a second would replace the first at once. With errors it
      // is a warning that counts them and quotes the first.
      const errors = result.errors.length
      if (errors > 0) {
        const extra = errors > 1 ? ` (+${errors - 1} more)` : ""
        notify.warn(`${msg}. ${errors} ${errors === 1 ? "error" : "errors"}`, {
          detail: `${result.errors[0]}${extra}`,
        })
      } else {
        notify.success(msg)
      }

      // A re-imported hymnal has new sections. The finder reads them again.
      forgetSongs()
      // Select the new hymnal and browse it with an empty query so the song
      // list shows it right away.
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
        forgetSongs()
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

  // Off hymnals leave song lists, searches and detection at once. Things
  // already chosen (schedule, Preview, On screen) keep working.
  const handleSwitch = useCallback((slug: string, on: boolean) => {
    const settings = useSettingsStore.getState()
    const { hymnalsOff: before, numberHymnal: preferred } = settings
    const after = on ? before.filter((s) => s !== slug) : [...before, slug]
    const list = useSongStore.getState().hymnals
    const nameOf = (s: string) => list.find((h) => h.slug === s)?.name ?? s

    void settings.setHymnalsOff(after).then(
      () => {
        forgetSongs()
        const from = numberHymnalOn(list, preferred, before)
        const to = numberHymnalOn(list, preferred, after)
        if (to === null) {
          notify.info("Every hymnal is off", {
            detail: "Hark won't hear hymn numbers or titles. Turn a hymnal on to search its songs.",
          })
        } else if (to !== from) {
          notify.info(
            to === preferred
              ? `Hymn numbers go to ${nameOf(to)} again`
              : `Hymn numbers now go to ${nameOf(to)}`,
            from !== null && to !== preferred
              ? { detail: `${nameOf(from)} is turned off.` }
              : undefined,
          )
        }
        // Move the song list off a hymnal that just went, then search again.
        return songActions.loadHymnals().then(() => songActions.refresh())
      },
      (err: unknown) => {
        // Put the switch back the way detection still has it.
        useSettingsStore.setState((s) => ({
          hymnalsOff: on
            ? [...s.hymnalsOff.filter((x) => x !== slug), slug]
            : s.hymnalsOff.filter((x) => x !== slug),
        }))
        notify.error(`Couldn't turn ${nameOf(slug)} ${on ? "on" : "off"}`, {
          detail: `${String(err)}. Try the switch again.`,
        })
      },
    )
  }, [])

  const handleDelete = useCallback(
    (slug: string, name: string) => {
      void (async () => {
        setBusy(true)
        try {
          await invoke("delete_hymnal", { slug })
          forgetSongs()
          notify.success(`Deleted "${name}"`)
          // A deleted hymnal is no longer off.
          const settings = useSettingsStore.getState()
          if (settings.hymnalsOff.includes(slug)) {
            await settings.setHymnalsOff(settings.hymnalsOff.filter((s) => s !== slug))
          }
          // Loading moves the selection off a deleted hymnal. Browse the new
          // one with an empty query.
          await loadHymnals()
          if (selectedHymnal === slug) {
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
      <DialogContent
        ref={loadOnOpen}
        className="flex max-h-[80vh] max-w-lg flex-col gap-4 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>Manage hymnals</DialogTitle>
          <DialogDescription>
            Add hymnals from Hark&apos;s list or import your own. Turn a hymnal off to leave it out
            of searches and what Hark hears. You can rename or delete the ones you added.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
          {hymnals.length === 0 ? (
            <p className="p-4 text-center text-xs text-text-3">No hymnals loaded</p>
          ) : (
            hymnals.map((hymnal) => (
              <HymnalRow
                key={hymnal.slug}
                hymnal={hymnal}
                busy={busy}
                off={hymnalsOff.includes(hymnal.slug)}
                numbers={hymnal.slug === numbersGoTo}
                onSwitch={handleSwitch}
                onRename={handleRename}
                onDelete={handleDelete}
              />
            ))
          )}
          <section aria-labelledby="add-a-hymnal" className="mt-3 flex flex-col gap-2">
            <h3 id="add-a-hymnal" className="text-sm font-semibold text-text">
              Add a hymnal
            </h3>
            <AddHymnalRows />
          </section>
        </div>

        {/* Import actions stay pinned to the bottom. */}
        <div className="shrink-0 border-t border-hairline pt-3">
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
