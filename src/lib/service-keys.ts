import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { useSettingsStore } from "@/stores/settings-store"

export type KeyService = "deepgram" | "openrouter"

/**
 * What the service said about a key, from `check_service_key`.
 * - `ok`: the service took the key.
 * - `rejected`: the service turned the key down.
 * - `unreachable`: no answer came back at all.
 * - `error`: the check failed (the service was busy, down or rate limited, or
 *   Hark could not run the check), so the key was not checked.
 */
export type KeyCheck = "ok" | "rejected" | "unreachable" | "error"

/**
 * - `idle`: no new key is being entered.
 * - `editing`: the field is open for a new key.
 * - `checking`: Hark is asking the service about the new key.
 * - `rejected`, `unreachable`, `error`: the check's answer, see `KeyCheck`.
 *   Nothing was saved.
 */
export type KeyStatus = "idle" | "editing" | "checking" | Exclude<KeyCheck, "ok">

interface Entry {
  status: KeyStatus
  /** The new key being entered or checked. The saved key stays in use until it passes. */
  draft: string
  /** The check in flight, so an answer to an older check of the same key is ignored. */
  request: number
}

type KeysState = Record<KeyService, Entry>

const IDLE: Entry = { status: "idle", draft: "", request: 0 }

/** Numbers each check. */
let checks = 0

export const useServiceKeys = create<KeysState>(() => ({ deepgram: IDLE, openrouter: IDLE }))

const put = (service: KeyService, entry: Partial<Entry>) =>
  useServiceKeys.setState((s) => ({ [service]: { ...s[service], ...entry } }))

const save = (service: KeyService, key: string | null) => {
  const settings = useSettingsStore.getState()
  if (service === "deepgram") settings.setDeepgramApiKey(key)
  else settings.setOpenrouterApiKey(key)
}

export const savedKey = (service: KeyService): string | null => {
  const s = useSettingsStore.getState()
  return service === "deepgram" ? s.deepgramApiKey : s.openrouterApiKey
}

/** The last four characters, which is enough to tell two keys apart. */
export const keyTail = (key: string) => key.slice(-4)

/**
 * A key is only saved once its service accepts it. Until then the saved key,
 * if there is one, stays in use.
 */
export const serviceKeys = {
  edit(service: KeyService, draft = ""): void {
    put(service, { status: "editing", draft })
  },

  type(service: KeyService, draft: string): void {
    put(service, { status: "editing", draft })
  },

  /** Drop the new key and keep the saved one. */
  cancel(service: KeyService): void {
    put(service, IDLE)
  },

  async check(service: KeyService, raw?: string): Promise<KeyStatus> {
    const key = (raw ?? useServiceKeys.getState()[service].draft).trim()
    if (!key) return useServiceKeys.getState()[service].status
    const request = ++checks
    put(service, { status: "checking", draft: key, request })
    let verdict: KeyCheck
    try {
      verdict = await invoke<KeyCheck>("check_service_key", {
        service,
        key,
      })
    } catch {
      // The invoke itself failed, so this is Hark's own fault, not the service being down.
      verdict = "error"
    }
    // Typing, cancelling or checking again during the check wins over its answer.
    const now = useServiceKeys.getState()[service]
    if (now.status !== "checking" || now.request !== request) return now.status
    if (verdict === "ok") {
      save(service, key)
      put(service, IDLE)
      return "idle"
    }
    put(service, { status: verdict })
    return verdict
  },

  /**
   * Drop every new key that isn't being checked, as Settings closes. A key
   * already out for checking is still saved if its service accepts it.
   */
  cancelDrafts(): void {
    for (const service of ["deepgram", "openrouter"] as const) {
      if (useServiceKeys.getState()[service].status !== "checking") put(service, IDLE)
    }
  },

  /** Forget the saved key. */
  remove(service: KeyService): void {
    save(service, null)
    put(service, IDLE)
  },
}

/** Some new key was turned down, which Settings marks on Service keys. */
export const anyRejected = (s: KeysState) =>
  s.deepgram.status === "rejected" || s.openrouter.status === "rejected"
