/** The sermon summary choices: on or off, their theme, and saving them to a folder. */
import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { FolderIcon, LockIcon } from "lucide-react"
import { SummaryThemePicker } from "@/components/sermon/summary-theme-picker"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { pickFolder } from "@/engine/pick"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, Field, SwitchRow } from "./parts"

/** The folder's last parts, joined the way the folder row shows them. */
function folderPath(path: string): string {
  return path
    .split(/[\\/]+/)
    .filter(Boolean)
    .join(" › ")
}

/** Whether the saved folder is there. Unknown (null) when the check itself can't run. */
function useFolderThere(folder: string, watch: unknown): boolean | null {
  const [there, setThere] = useState<boolean | null>(null)
  useEffect(() => {
    if (!folder) return
    let live = true
    invoke<boolean>("summary_folder_exists", { path: folder })
      .then((ok) => live && setThere(ok))
      .catch(() => live && setThere(null))
    return () => {
      live = false
    }
  }, [folder, watch])
  return folder ? there : null
}

/** The two summary switches. Signed out, they show off and dimmed, and keep the stored choice. */
export function SummarySwitches({ signedOut }: { signedOut: boolean }) {
  const summaries = useSettingsStore((s) => s.summariesEnabled)
  const setSummaries = useSettingsStore((s) => s.setSummariesEnabled)
  const auto = useSettingsStore((s) => s.autoSaveSummaries)
  const setAuto = useSettingsStore((s) => s.setAutoSaveSummaries)
  const themeId = useSettingsStore((s) => s.summaryThemeId)
  const setThemeId = useSettingsStore((s) => s.setSummaryThemeId)
  const folder = useSettingsStore((s) => s.summaryFolder)
  const setFolder = useSettingsStore((s) => s.setSummaryFolder)
  const there = useFolderThere(folder, auto)
  const missing = folder !== "" && there === false

  const choose = async () => {
    const picked = await pickFolder(folder)
    if (picked) setFolder(picked)
    return !!picked
  }

  const summariesDim = signedOut
  const autoDim = signedOut || !summaries || missing
  const autoWhy = signedOut
    ? "Sign in to use auto-save. Your folder is kept."
    : !summaries
      ? "Turn on Sermon summaries to save them. Your choice of folder is kept."
      : missing
        ? "Summaries won't save: this folder isn't there now. Plug the drive back in or choose another folder. Your choice is kept and turns back on when the folder is back."
        : null

  return (
    <>
      <Card>
        <div className={summariesDim ? "opacity-50" : undefined}>
          <SwitchRow
            id="summaries-enabled"
            title="Sermon summaries"
            detail="While Sermon is on, Hark Cloud writes a short summary you can show or save. With this off, Sermon still runs the timer."
          >
            <Switch
              id="summaries-enabled"
              checked={summaries && !summariesDim}
              disabled={summariesDim}
              onCheckedChange={setSummaries}
            />
          </SwitchRow>
        </div>
        <Field id="summary-theme" label="Summary theme">
          <SummaryThemePicker
            id="summary-theme"
            own={themeId || null}
            onPick={setThemeId}
            className="w-full justify-between"
          />
        </Field>
        {signedOut && (
          <p className="text-compact text-text-2">
            Sign in to use these. Hark keeps your choices for when you do.
          </p>
        )}
        <p className="flex items-start gap-2 text-compact text-text-2">
          <LockIcon className="mt-px size-4 shrink-0" aria-hidden />
          <span>
            While summaries are on, the sermon&apos;s words go through Hark Cloud to an AI service
            run by another company, which writes the summary. Hark Cloud keeps only how much each
            sermon used, never the words or the summary.
          </span>
        </p>
      </Card>
      <Card>
        <div className={autoDim ? "flex flex-col gap-3 opacity-50" : "flex flex-col gap-3"}>
          <SwitchRow
            id="summaries-autosave"
            title="Save summaries automatically"
            detail="When a sermon ends, Hark saves its summary as a file in this folder."
          >
            <Switch
              id="summaries-autosave"
              checked={auto && !autoDim}
              disabled={signedOut || !summaries}
              onCheckedChange={(on) => {
                if (!on) return setAuto(false)
                if (folder) return setAuto(true)
                void choose().then((ok) => ok && setAuto(true))
              }}
            />
          </SwitchRow>
          <div
            className={
              "flex items-center justify-between gap-3 rounded-2xl border px-4 py-2 " +
              (missing ? "border-warning" : "border-field-edge")
            }
          >
            <span className="flex min-w-0 items-center gap-2 text-compact text-text">
              <FolderIcon className="size-4 shrink-0" aria-hidden />
              <span className="truncate" title={folder}>
                {folder ? folderPath(folder) : "No folder chosen"}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={signedOut || !summaries}
              onClick={() => void choose()}
            >
              Choose folder
            </Button>
          </div>
        </div>
        {autoWhy && (
          <p
            role="status"
            className={
              "text-compact " +
              (missing && !signedOut && summaries ? "text-warning" : "text-text-2")
            }
          >
            {autoWhy}
          </p>
        )}
      </Card>
    </>
  )
}
