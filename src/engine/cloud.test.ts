import { beforeEach, describe, expect, it, vi } from "vitest"
import { minutesLeftOf, useCloudStore } from "@/stores/cloud-store"
import { accountOf, freeAccount, GRACE } from "@/test/cloud-account"

const rust = vi.hoisted(() => ({
  calls: [] as string[],
  status: { signed_in: false, email: null as string | null },
  account: null as unknown,
  /** What the next switch, accept and decline calls answer. */
  change: null as unknown,
  /** What `cloud_sign_out` fails with, or null when it works. */
  signOutError: null as unknown,
  signIn: null as null | { done: () => void; fail: (e: unknown) => void },
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => {
    rust.calls.push(args ? `${cmd} ${JSON.stringify(args)}` : cmd)
    if (
      cmd === "cloud_switch_church" ||
      cmd === "cloud_accept_invite" ||
      cmd === "cloud_decline_invite"
    )
      return (rust.change as { kind?: string } | null)?.kind
        ? Promise.reject(rust.change)
        : Promise.resolve(rust.change)
    if (cmd === "cloud_status") return Promise.resolve(rust.status)
    if (cmd === "cloud_account")
      return rust.account instanceof Error || (rust.account as { kind?: string })?.kind
        ? Promise.reject(rust.account)
        : Promise.resolve(rust.account)
    if (cmd === "cloud_sign_out")
      return rust.signOutError ? Promise.reject(rust.signOutError) : Promise.resolve()
    if (cmd === "cloud_sign_in")
      return new Promise<void>((done, fail) => {
        rust.signIn = { done, fail }
      })
    return Promise.resolve()
  },
}))

import { island } from "./island"
import {
  acceptInvite,
  asCloudError,
  cancelSignIn,
  declineInvite,
  markSignedOut,
  noteMinutesLeft,
  refreshAccount,
  signIn,
  signOut,
  switchChurch,
} from "./cloud"

const state = () => useCloudStore.getState()
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  rust.calls.length = 0
  rust.status = { signed_in: false, email: null }
  rust.account = accountOf({ email: "ama@example.org" })
  rust.change = null
  rust.signOutError = null
  rust.signIn = null
  island.reset()
  useCloudStore.setState({
    phase: "unknown",
    email: null,
    account: null,
    offline: false,
    readError: null,
    refreshing: false,
    busy: null,
    actionError: null,
    signInError: null,
  })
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
    expect(asCloudError({ kind: 7, message: "x" })).toMatchObject({ kind: "internal" })
    expect(asCloudError(null)).toMatchObject({ kind: "internal" })
  })

  it("reads every kind the server has, and a newer one as other with its message", () => {
    for (const kind of ["owner_only", "no_church", "not_found", "last_owner", "no_subscription"]) {
      expect(asCloudError({ kind, message: "m" }).kind).toBe(kind)
    }
    expect(asCloudError({ kind: "made_up", message: "Paused." })).toMatchObject({
      kind: "other",
      message: "Paused.",
    })
  })
})

describe("refreshAccount", () => {
  it("is signed out when no sign-in is kept, without asking the server", async () => {
    await refreshAccount()
    expect(state()).toMatchObject({ phase: "signedOut", email: null })
    expect(rust.calls).toEqual(["cloud_status"])
  })

  it("keeps the whole account when signed in", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    await refreshAccount()
    expect(state()).toMatchObject({ phase: "signedIn", email: "ama@example.org", offline: false })
    expect(state().account).toEqual(accountOf({ email: "ama@example.org" }))
    expect(minutesLeftOf(state().account)).toBe(620)
  })

  it("keeps the last good account and says offline when a refresh gets no answer", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    await refreshAccount()
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    await refreshAccount()
    expect(state()).toMatchObject({
      phase: "signedIn",
      offline: true,
      readError: null,
      refreshing: false,
    })
    expect(state().account?.plan.kind).toBe("active")
    expect(state().account?.church?.name).toBe("Grace Chapel")
  })

  it("keeps what Hark Cloud said when it answered, but not with the account", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    rust.account = { kind: "upstream", message: "Hark Cloud had a problem.", resets_at: null }
    await refreshAccount()
    expect(state()).toMatchObject({ offline: true, readError: "Hark Cloud had a problem." })
    rust.account = accountOf()
    await refreshAccount()
    expect(state()).toMatchObject({ offline: false, readError: null })
  })

  it("never turns a paid church into Free on any failure but unauthorized", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    await refreshAccount()
    for (const kind of ["upstream", "internal", "billing_unavailable", "other"]) {
      rust.account = { kind, message: "x", resets_at: null }
      await refreshAccount()
      expect(state().account?.plan.kind).toBe("active")
      expect(state()).toMatchObject({ offline: true, readError: "x" })
    }
  })

  it("comes back from offline when a later refresh works", async () => {
    rust.status = { signed_in: true, email: "kept@example.org" }
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    await refreshAccount()
    expect(state()).toMatchObject({ phase: "signedIn", email: "kept@example.org", offline: true })
    expect(state().account).toBeNull()
    rust.account = accountOf()
    await refreshAccount()
    expect(state()).toMatchObject({ offline: false })
    expect(state().account).not.toBeNull()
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
    expect(state()).toMatchObject({ phase: "signedIn", email: "ama@example.org" })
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
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.org", account: accountOf() })
    await signOut()
    expect(rust.calls).toContain("cloud_sign_out")
    expect(state()).toMatchObject({ phase: "signedOut", email: null, account: null })
  })

  const locked = {
    kind: "internal",
    message: "Hark could not remove your sign-in from this computer (Permission denied).",
    resets_at: null,
  }

  it("is signed out for now when the saved sign-in can't be removed, and says it may come back", async () => {
    const hope = { ...GRACE, id: "6f1c4e1e-0000-4000-8000-000000000009", name: "Hope Hall" }
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.org", account: accountOf() })
    // Rust lets go of the sign-in before it fails to remove the saved copy.
    rust.status = { signed_in: false, email: null }
    rust.change = accountOf({ church: hope, churches: [GRACE, hope] })
    rust.signOutError = locked
    const switched = switchChurch(hope.id)
    await signOut()
    await switched
    expect(state()).toMatchObject({
      phase: "signedOut",
      account: null,
      busy: null,
      refreshing: false,
    })
    expect(island.get().errors[0]).toMatchObject({
      title: "Hark Cloud sign-in is still saved",
      detail: expect.stringContaining("If it does, sign out again."),
    })
  })

  it("ends a read that was out when the saved sign-in can't be removed", async () => {
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.org", account: accountOf() })
    rust.status = { signed_in: true, email: "ama@example.org" }
    let release: (a: unknown) => void = () => {}
    rust.account = new Promise((done) => {
      release = done
    })
    const read = refreshAccount()
    await tick()
    expect(state().refreshing).toBe(true)
    rust.status = { signed_in: false, email: null }
    rust.signOutError = locked
    await signOut()
    expect(state()).toMatchObject({ phase: "signedOut", refreshing: false })
    // The read that was out lands after, and is left out.
    release(accountOf())
    await read
    expect(state()).toMatchObject({ phase: "signedOut", account: null, refreshing: false })
  })
})

describe("noteMinutesLeft", () => {
  it("moves the allowance so the card changes without a refresh", () => {
    useCloudStore.setState({ phase: "signedIn", account: accountOf() })
    noteMinutesLeft(100, GRACE.id)
    expect(state().account?.summaries).toMatchObject({ used_minutes: 680, total_minutes: 780 })
    expect(minutesLeftOf(state().account)).toBe(100)
  })

  it("never goes below nothing used, and ignores null and another church", () => {
    useCloudStore.setState({ phase: "signedIn", account: accountOf() })
    noteMinutesLeft(5000, GRACE.id)
    expect(state().account?.summaries.used_minutes).toBe(0)
    noteMinutesLeft(null, GRACE.id)
    noteMinutesLeft(3, "someone-else")
    expect(state().account?.summaries.used_minutes).toBe(0)
  })

  it("works for the free hour, which has no church", () => {
    useCloudStore.setState({ phase: "signedIn", account: freeAccount() })
    noteMinutesLeft(20, null)
    expect(minutesLeftOf(state().account)).toBe(20)
  })

  it("does nothing before an account is known", () => {
    noteMinutesLeft(10, null)
    expect(state().account).toBeNull()
  })
})

describe("switching church and answering invites", () => {
  const other = { ...GRACE, id: "6f1c4e1e-0000-4000-8000-000000000009", name: "Hope Hall" }
  const invite = {
    id: "6f1c4e1e-0000-4000-8000-0000000000aa",
    church_id: other.id,
    church_name: "Hope Hall",
    role: "operator" as const,
    invited_by: "kofi@example.com",
    expires_at: "2026-12-19T09:00:00Z",
  }
  beforeEach(() => {
    useCloudStore.setState({
      phase: "signedIn",
      email: "ama@example.com",
      account: accountOf({ churches: [GRACE, other], invites: [invite] }),
    })
  })

  it("switches church with the church's id and shows the account that comes back", async () => {
    rust.change = accountOf({ church: other, churches: [GRACE, other] })
    const done = switchChurch(other.id)
    expect(state().busy).toBe("switch")
    await done
    expect(rust.calls).toContain(`cloud_switch_church ${JSON.stringify({ churchId: other.id })}`)
    expect(state().account?.church?.name).toBe("Hope Hall")
    expect(state()).toMatchObject({ busy: null, actionError: null })
  })

  it("accepts an invite and shows the account that comes back", async () => {
    rust.change = accountOf({ church: other, churches: [GRACE, other], invites: [] })
    await acceptInvite(invite.id)
    expect(rust.calls).toContain(`cloud_accept_invite ${JSON.stringify({ id: invite.id })}`)
    expect(state().account?.invites).toEqual([])
    expect(state().account?.church?.name).toBe("Hope Hall")
  })

  it("declines an invite and then reads the account again", async () => {
    rust.change = null
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = accountOf({ churches: [GRACE, other], invites: [] })
    await declineInvite(invite.id)
    expect(rust.calls).toContain(`cloud_decline_invite ${JSON.stringify({ id: invite.id })}`)
    expect(rust.calls).toContain("cloud_account")
    expect(state().account?.invites).toEqual([])
    expect(state().busy).toBeNull()
  })

  it("says what went wrong in the server's words, and reads the invites again", async () => {
    rust.change = { kind: "not_found", message: "This invite has run out.", resets_at: null }
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = accountOf({ churches: [GRACE, other], invites: [] })
    await acceptInvite(invite.id)
    expect(state()).toMatchObject({
      busy: null,
      actionError: { key: `accept:${invite.id}`, message: "This invite has run out." },
    })
    // The invite ran out, so it leaves the list instead of failing again on the next press.
    expect(state().account?.invites).toEqual([])
    expect(state().account?.church?.name).toBe("Grace Chapel")
    // The next press clears the old message.
    rust.change = accountOf()
    await switchChurch(GRACE.id)
    expect(state().actionError).toBeNull()
  })

  it("reads the invites again when a decline fails", async () => {
    rust.change = { kind: "not_found", message: "This invite has gone.", resets_at: null }
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = accountOf({ churches: [GRACE, other], invites: [] })
    await declineInvite(invite.id)
    expect(state()).toMatchObject({
      busy: null,
      actionError: { key: `decline:${invite.id}`, message: "This invite has gone." },
    })
    expect(rust.calls).toContain("cloud_account")
    expect(state().account?.invites).toEqual([])
  })

  it("reads the churches again when a switch fails", async () => {
    rust.change = { kind: "not_found", message: "You're no longer in Hope Hall.", resets_at: null }
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = accountOf({ churches: [GRACE] })
    await switchChurch(other.id)
    expect(state().actionError).toEqual({
      key: "switch",
      message: "You're no longer in Hope Hall.",
    })
    expect(rust.calls).toContain("cloud_account")
    expect(state().account?.churches).toEqual([GRACE])
  })

  it("signs out when the server no longer accepts the sign-in", async () => {
    rust.change = { kind: "unauthorized", message: "Sign in again.", resets_at: null }
    await switchChurch(other.id)
    expect(state()).toMatchObject({ phase: "signedOut", account: null, busy: null })
  })

  it("does not start a second change while one is out", async () => {
    rust.change = accountOf()
    const first = switchChurch(other.id)
    await switchChurch(GRACE.id)
    await first
    expect(rust.calls.filter((c) => c.startsWith("cloud_switch_church"))).toHaveLength(1)
  })

  it("keeps a change's account when a refresh starts while it is out", async () => {
    rust.change = accountOf({ church: other, churches: [GRACE, other] })
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = accountOf({ churches: [GRACE, other] })
    const switched = switchChurch(other.id)
    const read = refreshAccount()
    await switched
    await read
    expect(state().account?.church?.name).toBe("Hope Hall")
    expect(rust.calls).not.toContain("cloud_account")
  })

  it("takes a declined invite off the card at once, even if the refresh after fails", async () => {
    rust.change = null
    rust.status = { signed_in: true, email: "ama@example.com" }
    rust.account = { kind: "offline", message: "No answer.", resets_at: null }
    await declineInvite(invite.id)
    expect(state().account?.invites).toEqual([])
    expect(state()).toMatchObject({ offline: true, busy: null, actionError: null })
  })

  it("says nothing about a change that fails after the operator signed out", async () => {
    rust.change = { kind: "not_found", message: "This invite has run out.", resets_at: null }
    const accepted = acceptInvite(invite.id)
    markSignedOut()
    await accepted
    expect(state()).toMatchObject({ phase: "signedOut", busy: null, actionError: null })
  })

  it("lets an older account read lose to a change made after it", async () => {
    markSignedOut()
    useCloudStore.setState({ phase: "signedIn", account: accountOf() })
    rust.change = accountOf({ church: other, churches: [GRACE, other] })
    rust.status = { signed_in: true, email: "ama@example.com" }
    const read = refreshAccount()
    await switchChurch(other.id)
    await read
    expect(state().account?.church?.name).toBe("Hope Hall")
    // The older read stops, so Try now doesn't spin on.
    expect(state().refreshing).toBe(false)
  })

  it("stays signed out when a summary signs out while a read waits on Rust", async () => {
    useCloudStore.setState({ phase: "signedIn", account: accountOf() })
    rust.status = { signed_in: true, email: "ama@example.com" }
    const read = refreshAccount()
    markSignedOut()
    await read
    expect(state()).toMatchObject({ phase: "signedOut", account: null, refreshing: false })
    expect(rust.calls).not.toContain("cloud_account")
  })
})
