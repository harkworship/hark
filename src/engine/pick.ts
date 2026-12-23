import { open, type DialogFilter } from "@tauri-apps/plugin-dialog"
import { errorText } from "@/lib/error-text"
import { notify } from "./notify"

/**
 * Ask for something in the system picker. Null when the operator closes it,
 * and when it can't open, which the island says: a button that does nothing
 * when pressed looks broken.
 */
async function ask<T>(what: string, picker: () => Promise<T | null>): Promise<T | null> {
  try {
    return await picker()
  } catch (err) {
    notify.error(`Hark couldn't open the ${what} picker`, { id: "picker", detail: errorText(err) })
    return null
  }
}

/** Ask for one file. */
export const pickFile = (filters: DialogFilter[]): Promise<string | null> =>
  ask("file", () => open({ multiple: false, filters }))

/** Ask for any number of files. Empty when none were picked. */
export const pickFiles = async (filters: DialogFilter[]): Promise<string[]> =>
  (await ask("file", () => open({ multiple: true, filters }))) ?? []

/** Ask for a folder, starting in `from` when there is one. */
export const pickFolder = (from?: string): Promise<string | null> =>
  ask("folder", () => open({ directory: true, multiple: false, defaultPath: from || undefined }))
