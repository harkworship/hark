import { beforeEach, describe, expect, it, vi } from "vitest"
import { useCloudStore } from "@/stores/cloud-store"

const rust = vi.hoisted(() => ({
  calls: [] as string[],
  status: { signed_in: false, email: null as string | null },
  account: null as unknown,
  signIn: null as null | { done: () => void; fail: (e: unknown) => void },
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    rust.calls.push(cmd)
    if (cmd === "cloud_status") return Promise.resolve(rust.status)
    if (cmd === "cloud_account")
      return rust.account instanceof Error || (rust.account as { kind?: string })?.kind
        ? Promise.reject(rust.account)
        : Promise.resolve(rust.account)
    if (cmd === "cloud_sign_in")
      return new Promise<void>((done, fail) => {
        rust.signIn = { done, fail }
      })
    return Promise.resolve()
  },
}))

import { island } from "./island"
import { asCloudError, cancelSignIn, refreshAccount, signIn, signOut } from "./cloud"

const state = () => useCloudStore.getState()
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  rust.calls.length = 0
  rust.status = { signed_in: false, email: null }
  rust.account = { email: "ama@example.org", free_minutes_left: 42 }
  rust.signIn = null
  island.reset()
  useCloudStore.setState({ phase: "unknown", email: null, minutesLeft: null, signInError: null })
})

describe("asCloudError", () => {
  it("reads what Rust sends", () => {
    expect(
      asCloudError({ kind: "free_hour_used", message: "Used.", resets_at: "2026-12-01T00:00:00Z" }),
    ).toEqual({ kind: "free_hour_used", message: "Used.", resets_at: "2026-12-01T00:00:00Z" })
    expect(asCloudError({ kind: "busy", message: "Wait." }).resets_at).toBeNull()
  })

  it("counts anything else as internal, and keeps its message", () => {
    expect(asCloudError(new Error("boom"))).toMatchObject({ kind: "internal", message: "boom" })
    expect(asCloudError("plain")).toMatchObject({ kind: "internal", message: "plain" })
    expect(asCloudError({ kind: "made_up", message: "x" })).toMatchObject({ kind: "internal" })
    expect(asCloudError(null)).toMatchObject({ kind: "internal" })
  })
})

describe("refreshAccount", () => {
  it("is signed out when no sign-in is kept, without asking the server", async () => {
    await refreshAccount()
    expect(state()).toMatchObject({ phase: "signedOut", email: null, minutesLeft: null })
    expect(rust.calls).toEqual(["cloud_status"])
  })

  it("shows the email and the minutes left when signed in", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    await refreshAccount()
    expect(state()).toMatchObject({
      phase: "signedIn",
      email: "ama@example.org",
      minutesLeft: 42,
    })
  })

  it("stays signed in with the minutes unknown when the server cannot be reached", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    await refreshAccount()
    expect(state()).toMatchObject({
      phase: "signedIn",
      email: "kept@example.org",
      minutesLeft: null,
    })
  })

  it("drops a sign-in the server no longer accepts", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    rust.account = { kind: "unauthorized", message: "Sign in again.", resets_at: null }
    await refreshAccount()
    expect(state()).toMatchObject({ phase: "signedOut", email: null })
  })

  it("leaves a sign-in in progress alone", async () => {
    useCloudStore.setState({ phase: "signingIn" })
    rust.status = { signed_in: true, email: "kept@example.org" }
    await refreshAccount()
    expect(state().phase).toBe("signingIn")
  })
})

describe("signIn", () => {
  it("waits for the browser, then shows the account", async () => {
    rust.status = { signed_in: true, email: "ama@example.org" }
    const done = signIn()
    expect(state().phase).toBe("signingIn")
    rust.signIn!.done()
    await done
    expect(state()).toMatchObject({ phase: "signedIn", email: "ama@example.org", minutesLeft: 42 })
  })

  it("says what went wrong, in Settings and the island, and goes back to signed out", async () => {
    const done = signIn()
    rust.signIn!.fail({ kind: "timed_out", message: "Sign-in took too long.", resets_at: null })
    await done
    expect(state()).toMatchObject({ phase: "signedOut", signInError: "Sign-in took too long." })
    expect(island.get().notice?.title).toBe("Couldn't sign in to Hark Cloud")
  })

  it("is quiet when the operator cancels", async () => {
    const done = signIn()
    cancelSignIn()
    expect(state()).toMatchObject({ phase: "signedOut", signInError: null })
    expect(rust.calls).toContain("cloud_cancel_sign_in")
    rust.signIn!.fail({ kind: "cancelled", message: "Cancelled.", resets_at: null })
    await done
    expect(state()).toMatchObject({ phase: "signedOut", signInError: null })
    expect(island.get().notice).toBeNull()
  })

  it("ignores the end of a sign-in that a newer one replaced", async () => {
    const first = signIn()
    const firstRust = rust.signIn!
    const second = signIn()
    firstRust.fail({ kind: "cancelled", message: "Cancelled.", resets_at: null })
    await first
    expect(state().phase).toBe("signingIn")
    rust.status = { signed_in: true, email: "ama@example.org" }
    rust.signIn!.done()
    await second
    await tick()
    expect(state().phase).toBe("signedIn")
  })
})

describe("signOut", () => {
  it("clears the account", async () => {
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.org", minutesLeft: 3 })
    await signOut()
    expect(rust.calls).toContain("cloud_sign_out")
    expect(state()).toMatchObject({ phase: "signedOut", email: null, minutesLeft: null })
  })
})
