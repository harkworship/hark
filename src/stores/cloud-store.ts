import { create } from "zustand"

/**
 * - `unknown`: the app has not asked yet, so Settings shows nothing either way.
 * - `signedOut`, `signedIn`: what Hark Cloud knows about this computer.
 * - `signingIn`: the browser is open and Hark is waiting for it to come back.
 */
export type CloudPhase = "unknown" | "signedOut" | "signingIn" | "signedIn"

interface CloudState {
  phase: CloudPhase
  email: string | null
  /** Free minutes of summaries left this month, null until Hark Cloud has said. */
  minutesLeft: number | null
  /** Why the last sign-in did not finish, for Settings to show. Null otherwise. */
  signInError: string | null

  set: (patch: Partial<Omit<CloudState, "set">>) => void
}

export const useCloudStore = create<CloudState>((set) => ({
  phase: "unknown",
  email: null,
  minutesLeft: null,
  signInError: null,
  set: (patch) => set(patch),
}))

export const isSignedIn = () => useCloudStore.getState().phase === "signedIn"
