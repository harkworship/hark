import { invoke } from "@tauri-apps/api/core"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import {
  REMOTE_ROLES,
  useRemoteStore,
  type CodeHold,
  type RemoteCode,
  type RemoteRole,
} from "@/stores/remote-store"
import { notify } from "../notify"
import { live } from "./runs"

export const ROLE_NAME: Record<RemoteRole, string> = {
  preacher: "Preacher",
  operator: "Operator",
}

/** A code with less than this left is replaced when Settings is looking at it. */
const CODE_MIN_MS = 30_000

/*
 * The backend tells us every code change, in order, through `remote:code` and
 * `remote:code_retired`. Those events are the only thing that sets a code.
 * A request's reply only says whether it worked. Each role has its own code,
 * so each keeps its own bookkeeping.
 */
interface CodeWork {
  busy: boolean
  /** A code event came in while a request was out, so look again when it ends. */
  dirty: boolean
  /**
   * Goes up on every code event and when the server stops. A failed request
   * only marks the code failed if nothing newer came in while it was out.
   */
  generation: number
}

const codeWork: Record<RemoteRole, CodeWork> = {
  preacher: { busy: false, dirty: false, generation: 0 },
  operator: { busy: false, dirty: false, generation: 0 },
}
let codeTimer: ReturnType<typeof setTimeout> | undefined

const setCode = (role: RemoteRole, code: RemoteCode | null) =>
  useRemoteStore.setState((s) => ({ codes: { ...s.codes, [role]: code } }))

const setHold = (role: RemoteRole, hold: CodeHold) =>
  useRemoteStore.setState((s) => ({ codeHold: { ...s.codeHold, [role]: hold } }))

export const viewingRemote = () => {
  const d = useSettingsDialogStore.getState()
  return d.isOpen && d.activeSection === "remote"
}

/** Choose which role's code and QR Settings shows. Only that role's code is kept fresh. */
export function chooseRemoteRole(role: RemoteRole): void {
  useRemoteStore.setState({ role })
}

/**
 * While Settings shows Remote control and the phone server runs, keep a code
 * phones can type for the role Settings shows. Codes are never made while
 * Settings is closed. The timer fires when the code runs out, so the card
 * never shows a dead one.
 */
export function ensureCode(): void {
  clearTimeout(codeTimer)
  const { servers, role, codes, codeHold } = useRemoteStore.getState()
  if (!viewingRemote() || !servers.running || live.http === null || codeHold[role]) return
  const code = codes[role]
  if (code) {
    const left = code.expiresAt - Date.now()
    if (left >= CODE_MIN_MS) {
      codeTimer = setTimeout(ensureCode, left + 50)
      return
    }
  }
  const work = codeWork[role]
  if (work.busy) return
  work.busy = true
  work.dirty = false
  const mine = work.generation
  invoke<RemoteCode>("new_remote_code", { role })
    .catch(() => {
      if (mine === work.generation) setHold(role, "failed")
    })
    .finally(() => {
      work.busy = false
      // Disconnect all or a retirement while this was out left no code.
      if (work.dirty) ensureCode()
    })
}

/** Make a new code for one role now, for the New code button. The other role's code stays. */
export async function newRemoteCode(role: RemoteRole): Promise<void> {
  const mine = codeWork[role].generation
  try {
    await invoke<RemoteCode>("new_remote_code", { role })
  } catch (e) {
    if (mine === codeWork[role].generation) setHold(role, "failed")
    notify.error("Hark couldn't make a new code", { detail: String(e) })
  }
}

/** The backend made a code, or says there is none. */
export function codeChanged(role: RemoteRole, code: RemoteCode | null): void {
  const work = codeWork[role]
  work.generation += 1
  if (work.busy) work.dirty = true
  if (code && typeof code.code === "string") {
    useRemoteStore.setState((s) => ({
      codes: { ...s.codes, [role]: code },
      codeHold: { ...s.codeHold, [role]: null },
    }))
  } else setCode(role, null)
}

/** Too many wrong guesses. The code is gone until the operator asks for a new one. */
export function codeRetired(role: RemoteRole): void {
  codeWork[role].generation += 1
  useRemoteStore.setState((s) => ({
    codes: { ...s.codes, [role]: null },
    codeHold: { ...s.codeHold, [role]: "guessing" },
  }))
  notify.warn(`Hark stopped the ${ROLE_NAME[role]} phone code`, {
    id: `remote-code-retired-${role}`,
    detail: "Someone typed too many wrong codes. Press New code in Settings when you need one.",
  })
}

/** The phone server run ended, so what its requests come back with is out of date. */
export function forgetCodes(): void {
  for (const role of REMOTE_ROLES) codeWork[role].generation += 1
}

/** Remote control is closing down, so no code is due any more. */
export function stopCodeTimer(): void {
  clearTimeout(codeTimer)
}
