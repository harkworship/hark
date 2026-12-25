import { useCallback, useId, useRef, useState } from "react"
import { notify } from "@/engine/notify"
import { pickFile, pickFolder } from "@/engine/pick"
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
import { fieldClass, Input } from "@/components/ui/input"
import { RenameField } from "@/components/ui/rename-field"
import { Switch } from "@/components/ui/switch"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import { songActions } from "@/search/songs"
import { errorText } from "@/lib/error-text"
import { numberHymnalOn } from "@/lib/hymnal-visibility"
import { cn, TALL_HIT } from "@/lib/utils"
import type { HymnalInfo } from "@/types"
import {
  deleteHymnal,
  importHarkHymnal,
  importOpenLyrics,
  renameHymnal,
  switchHymnal,
  type Replacement,
} from "./hymnal-actions"
import { RemoveAsk, type Removal } from "./remove-ask"
import { ReplaceAsk } from "./replace-ask"
import { AddHymnalRows } from "@/components/settings/add-packs"
import { Loader } from "@/components/ui/loader"

const NOT_IMPORTED = "Couldn't import that hymnal"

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

/** The field for a hymnal's new name, with buttons for what Enter and Esc do in it. */
function HymnalName({
  name,
  onRename,
  onDone,
}: {
  name: string
  onRename: (name: string) => void
  onDone: () => void
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <RenameField
        name={name}
        onRename={onRename}
        onDone={onDone}
        className={cn(fieldClass, "h-6 flex-1 text-xs")}
      />
      <Button
        variant="ghost"
        size="icon-xs"
        title="Confirm rename"
        className={TALL_HIT}
        // Leaving the field is what saves.
        onClick={(e) => e.currentTarget.focus()}
      >
        <CheckIcon className="size-3" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title="Cancel"
        className={TALL_HIT}
        // The press must not take focus from the field, or that would save.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDone}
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
  const id = useId()

  const confirm = () => {
    const trimmed = value.trim()
    if (trimmed) onConfirm(trimmed)
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-control/30 p-3">
      <label htmlFor={id} className="text-xs font-medium text-text-3">
        {label}
      </label>
      <Input
        id={id}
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
  renaming,
  onRenaming,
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
  /** Its name is being typed. */
  renaming: boolean
  onRenaming: (on: boolean) => void
  onSwitch: (slug: string, on: boolean) => void
  onRename: (slug: string, name: string) => Promise<void>
  /** Ask before deleting it. `bin` is the button pressed. */
  onDelete: (hymnal: HymnalInfo, bin: HTMLElement) => void
}) {
  return (
    <div
      data-hymnal={hymnal.slug}
      className="flex items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-2"
    >
      {renaming ? (
        <HymnalName
          name={hymnal.name}
          onRename={(name) => void onRename(hymnal.slug, name)}
          onDone={() => onRenaming(false)}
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
              className={TALL_HIT}
              disabled={busy}
              onClick={() => onRenaming(true)}
            >
              <PencilIcon className="size-3" />
            </Button>

            <Button
              variant="ghost"
              size="icon-xs"
              title="Delete hymnal"
              className={TALL_HIT}
              disabled={busy}
              onClick={(e) => onDelete(hymnal, e.currentTarget)}
            >
              <Trash2Icon className="size-3" />
            </Button>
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
    const filePath = await pickFile([{ name: "OpenLyrics archive", extensions: ["zip"] }])
    if (!filePath) return
    const defaultName = stemToTitle(pathStem(filePath))
    onPendingChange({ kind: "openlyrics", path: filePath, defaultName })
  }

  const pickJson = async () => {
    const filePath = await pickFile([{ name: "Hark Hymnal JSON", extensions: ["json"] }])
    if (filePath) await onImportJson(filePath)
  }

  const pickTxtFolder = async () => {
    const folderPath = await pickFolder()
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
  const hymnals = useSongStore((s) => s.hymnals)
  const hymnalsOff = useSettingsStore((s) => s.hymnalsOff)
  const numberHymnal = useSettingsStore((s) => s.numberHymnal)
  const numbersGoTo = numberHymnalOn(hymnals, numberHymnal, hymnalsOff)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingImport>(null)
  /** The slug of the hymnal being renamed. */
  const [renaming, setRenaming] = useState<string | null>(null)
  const [removal, setRemoval] = useState<Removal | null>(null)
  const [replacement, setReplacement] = useState<Replacement | null>(null)

  // The content mounts each time the dialog opens, so this loads the list
  // then. Radix can hand the same node to the ref again, so each node loads once.
  const loadedFor = useRef<HTMLDivElement | null>(null)
  const loadOnOpen = useCallback((node: HTMLDivElement | null) => {
    if (!node || node === loadedFor.current) return
    loadedFor.current = node
    void songActions.loadHymnals()
  }, [])

  /** Run one change to the hymnals. The dialog's buttons wait while it runs. */
  const run = async (work: () => Promise<void>, failed: string) => {
    setBusy(true)
    notify.clear("hymnals")
    try {
      await work()
    } catch (err) {
      notify.error(failed, { id: "hymnals", detail: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  /** Import a file, and ask first when the operator imported one of that name before. */
  const importFile = (work: () => Promise<Replacement | null>) =>
    run(async () => {
      const found = await work()
      if (!found || loadedFor.current?.isConnected) return setReplacement(found)
      notify.warn(`You already have a hymnal called "${found.hymnal.name}"`, {
        id: "hymnals",
        detail: "Nothing was imported. Import the file again to replace it or keep both.",
      })
    }, NOT_IMPORTED)

  const askDelete = ({ slug, name, songCount }: HymnalInfo, bin: HTMLElement) =>
    setRemoval({
      name,
      body: `Its ${songCount === 1 ? "1 song goes" : `${songCount} songs go`} with it, and you can't undo this. Songs already in the schedule or on screen stay.`,
      remove: () => void run(() => deleteHymnal(slug, name), `Couldn't delete "${name}"`),
      // The bin leaves with its row, so after a delete focus waits on the dialog.
      back: (gone) => (gone ? loadedFor.current : bin)?.focus(),
    })

  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(open) => {
        setRenaming(null)
        onOpenChange(open)
      }}
    >
      <DialogContent
        ref={loadOnOpen}
        className="flex max-h-[80vh] flex-col gap-4 overflow-hidden sm:max-w-lg"
        // Esc first backs out of a name being typed, then closes.
        onEscapeKeyDown={(e) => {
          if (renaming === null && !pending) return
          e.preventDefault()
          setRenaming(null)
          setPending(null)
        }}
      >
        <DialogHeader>
          <DialogTitle>Manage hymnals</DialogTitle>
          <DialogDescription>
            Add hymnals from Hark&apos;s list or import your own. Turn a hymnal off to leave it out
            of searches and what Hark hears. You can rename or delete the ones you added.
          </DialogDescription>
        </DialogHeader>

        <div className="-mr-4 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-4">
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
                renaming={hymnal.slug === renaming}
                onRenaming={(on) => setRenaming(on ? hymnal.slug : null)}
                onSwitch={switchHymnal}
                onRename={(slug, name) =>
                  run(() => renameHymnal(slug, name), "Couldn't rename that hymnal")
                }
                onDelete={askDelete}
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
            onPendingChange={(next) => {
              // The last failure was about another file.
              if (next) notify.clear("hymnals")
              setPending(next)
            }}
            onImportOpenLyrics={(path, name) => importFile(() => importOpenLyrics(path, name))}
            onImportJson={(path) => importFile(() => importHarkHymnal(path))}
            onImportTxtFolder={(path, name) => importFile(() => importHarkHymnal(path, name))}
          />
        </div>
        <RemoveAsk removal={removal} onClose={() => setRemoval(null)} />
        <ReplaceAsk
          replacement={replacement}
          onReplace={({ hymnal, replace }) =>
            void run(replace, `Couldn't replace "${hymnal.name}"`)
          }
          onKeepBoth={({ keepBoth }) => void run(keepBoth, NOT_IMPORTED)}
          onClose={() => setReplacement(null)}
          // The button that asked waits while the import runs, so focus goes to the dialog.
          back={() => loadedFor.current?.focus()}
        />
      </DialogContent>
    </Dialog>
  )
}
