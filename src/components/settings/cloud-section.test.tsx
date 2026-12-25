// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const rust = vi.hoisted(() => ({
  calls: [] as string[],
  status: { signed_in: true, email: "ama@example.com" as string | null },
  account: null as unknown,
  change: null as unknown,
  hold: false,
  statusHangs: false,
  folderThere: true,
  release: null as null | (() => void),
}))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => {
    rust.calls.push(args ? `${cmd} ${JSON.stringify(args)}` : cmd)
    if (cmd === "summary_folder_exists") return Promise.resolve(rust.folderThere)
    if (cmd === "cloud_sign_in") return new Promise(() => {})
    if (cmd === "cloud_status")
      return rust.statusHangs ? new Promise(() => {}) : Promise.resolve(rust.status)
    if (cmd === "cloud_account") {
      return (rust.account as { kind?: string } | null)?.kind
        ? Promise.reject(rust.account)
        : Promise.resolve(rust.account)
    }
    if (
      cmd === "cloud_switch_church" ||
      cmd === "cloud_accept_invite" ||
      cmd === "cloud_decline_invite"
    ) {
      if (rust.hold) {
        return new Promise((done) => {
          rust.release = () => done(rust.change)
        })
      }
      return (rust.change as { kind?: string } | null)?.kind
        ? Promise.reject(rust.change)
        : Promise.resolve(rust.change)
    }
    return Promise.resolve(null)
  },
}))

const pickFolder = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: pickFolder }))

import { island } from "@/engine/island"
import { useCloudStore, type CloudAccount } from "@/stores/cloud-store"
import { useSettingsStore } from "@/stores/settings-store"
import { accountOf, freeAccount, GRACE, noonOn } from "@/test/cloud-account"
import { CloudSection } from "./cloud-section"

let root: Root
let host: HTMLElement

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  rust.calls.length = 0
  rust.status = { signed_in: true, email: "ama@example.com" }
  rust.account = null
  rust.change = null
  rust.hold = false
  rust.statusHangs = false
  rust.folderThere = true
  rust.release = null
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const flush = () => act(async () => {})

/** Show the card with the store as given. A signed-in card also reads the account again on open. */
async function show(patch: Partial<ReturnType<typeof useCloudStore.getState>>) {
  rust.account = patch.account ?? null
  rust.status = { signed_in: patch.phase === "signedIn", email: patch.email ?? null }
  useCloudStore.setState({
    phase: "signedOut",
    email: null,
    account: null,
    offline: false,
    readError: null,
    refreshing: false,
    busy: null,
    actionError: null,
    signInError: null,
    ...patch,
  })
  await act(async () => root.render(<CloudSection />))
  await flush()
}
const text = () => host.textContent ?? ""
const badge = () => host.querySelector('[data-slot="badge"]')?.textContent
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const signedIn = (account: CloudAccount, more = {}) =>
  show({ phase: "signedIn", email: account.email, account, ...more })

const OTHER = {
  ...GRACE,
  id: "6f1c4e1e-0000-4000-8000-000000000009",
  name: "Hope Hall",
  role: "operator" as const,
}
const INVITE = {
  id: "6f1c4e1e-0000-4000-8000-0000000000aa",
  church_id: OTHER.id,
  church_name: "Hope Hall",
  role: "operator" as const,
  invited_by: "kofi@example.com",
  expires_at: noonOn(2026, 12, 19),
}

describe("signed out and signing in", () => {
  it("offers Sign in and says summaries are off", async () => {
    await show({ phase: "signedOut" })
    expect(host.querySelector("h2")?.textContent).toBe("Hark Cloud")
    expect(text()).toContain("Summaries stay off until you sign in")
    expect(button("Sign out")).toBeUndefined()
    await act(async () => button("Sign in with browser")!.click())
    expect(rust.calls).toContain("cloud_sign_in")
  })

  it("shows why the last sign-in did not finish", async () => {
    await show({ phase: "signedOut", signInError: "Sign-in took too long." })
    expect(text()).toContain("Sign-in took too long.")
    expect(button("Sign in with browser")).toBeDefined()
  })

  it("asks to finish in the browser, with Cancel, while signing in", async () => {
    await show({ phase: "signingIn" })
    expect(text()).toContain("Finish signing in in your browser")
    expect(button("Sign in with browser")).toBeUndefined()
    await act(async () => button("Cancel")!.click())
    expect(rust.calls).toContain("cloud_cancel_sign_in")
    expect(useCloudStore.getState().phase).toBe("signedOut")
  })

  it.each([
    ["signed out", { phase: "signedOut" as const }],
    ["signed in", { phase: "signedIn" as const, email: "ama@example.com", account: freeAccount() }],
  ])(
    "shows the Hark Cloud mark beside the name when %s, hidden from screen readers",
    async (_, patch) => {
      await show(patch)
      const mark = host.querySelector('[data-mark="hark-cloud"]')!
      expect(mark.getAttribute("aria-hidden")).toBe("true")
      expect(mark.querySelector("img")?.getAttribute("alt")).toBe("")
      expect(mark.nextElementSibling?.querySelector("h2")?.textContent).toBe("Hark Cloud")
    },
  )

  it("shows no button before it knows who is signed in", async () => {
    rust.statusHangs = true
    await show({ phase: "unknown" })
    expect(host.querySelectorAll("button")).toHaveLength(0)
  })
})

describe("the free hour", () => {
  it("shows the Free badge, the minutes left, a bar and the reset date", async () => {
    await signedIn(freeAccount())
    expect(text()).toContain("Free")
    expect(text()).toContain("ama@example.com")
    expect(text()).toContain("35m")
    expect(text()).toContain("left of 1h")
    expect(text()).toContain("Resets on Fri 1 Jan 2027")
    const meter = host.querySelector('[role="meter"]')!
    expect(meter.getAttribute("aria-valuenow")).toBe("35")
    expect(meter.getAttribute("aria-valuemax")).toBe("60")
    expect(button("Sign out")).toBeDefined()
  })

  it("says a church's owner can invite this email when there are no invites", async () => {
    await signedIn(freeAccount())
    expect(text()).toContain("A church's owner can invite ama@example.com to share their plan.")
  })

  it("asks the server again when Settings opens", async () => {
    await signedIn(freeAccount())
    expect(rust.calls.filter((c) => c === "cloud_account")).toHaveLength(1)
  })

  it("never offers an upgrade or a payment", async () => {
    await signedIn(freeAccount())
    expect(text().toLowerCase()).not.toMatch(/upgrade|subscribe|\$|open hark cloud/)
  })
})

describe("invites", () => {
  it("lists each invite with who sent it and until when", async () => {
    await signedIn(freeAccount({ invites: [INVITE] }))
    expect(text()).toContain("Hope Hall invited you as operator")
    expect(text()).toContain("From kofi@example.com, until 19 Dec")
    expect(text()).not.toContain("A church's owner can invite")
    expect(button("Accept")).toBeDefined()
    expect(button("Decline")).toBeDefined()
  })

  it("makes only the first invite's Accept the main button", async () => {
    const second = { ...INVITE, id: "6f1c4e1e-0000-4000-8000-0000000000bb", church_name: "Zion" }
    await signedIn(freeAccount({ invites: [INVITE, second] }))
    const accepts = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Accept")
    expect(accepts.map((b) => b.dataset.variant)).toEqual(["default", "secondary"])
  })

  it("accepts with the invite's id and shows the church after", async () => {
    rust.change = accountOf({ church: OTHER, churches: [OTHER], invites: [] })
    await signedIn(freeAccount({ invites: [INVITE] }))
    await act(async () => button("Accept")!.click())
    await flush()
    expect(rust.calls).toContain(`cloud_accept_invite ${JSON.stringify({ id: INVITE.id })}`)
    expect(text()).toContain("Hope Hall · ama@example.com, operator")
    expect(button("Accept")).toBeUndefined()
  })

  it("declines, then reads the account again", async () => {
    await signedIn(freeAccount({ invites: [INVITE] }))
    rust.account = freeAccount({ invites: [] })
    rust.calls.length = 0
    await act(async () => button("Decline")!.click())
    await flush()
    expect(rust.calls).toContain(`cloud_decline_invite ${JSON.stringify({ id: INVITE.id })}`)
    expect(rust.calls).toContain("cloud_account")
    expect(text()).not.toContain("invited you")
    expect(text()).toContain("A church's owner can invite")
  })

  it("shows it is working and cannot be pressed twice", async () => {
    rust.hold = true
    await signedIn(freeAccount({ invites: [INVITE] }))
    await act(async () => button("Accept")!.click())
    expect((button("Accept") as HTMLButtonElement).disabled).toBe(true)
    expect((button("Decline") as HTMLButtonElement).disabled).toBe(true)
    expect(host.querySelector(".animate-spin")).not.toBeNull()
    await act(async () => button("Accept")!.click())
    expect(rust.calls.filter((c) => c.startsWith("cloud_accept_invite"))).toHaveLength(1)
    rust.hold = false
    await act(async () => rust.release!())
    expect((button("Accept") as HTMLButtonElement).disabled).toBe(false)
  })

  it("says what went wrong in the server's words, and drops an invite that has gone", async () => {
    rust.change = {
      kind: "not_found",
      message: "This invite has run out. Ask Kofi to send a new one.",
      resets_at: null,
    }
    await signedIn(freeAccount({ invites: [INVITE] }))
    rust.account = freeAccount()
    await act(async () => button("Accept")!.click())
    await flush()
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain("This invite has run out. Ask Kofi to send a new one.")
    expect(text()).not.toContain("Hope Hall invited you")
    expect(button("Accept")).toBeUndefined()
  })

  it("says why an accept failed inside the invites card while the invite is still there", async () => {
    rust.change = {
      kind: "internal",
      message: "Hark Cloud had a problem. Try again.",
      resets_at: null,
    }
    await signedIn(freeAccount({ invites: [INVITE] }))
    rust.account = freeAccount({ invites: [INVITE] })
    await act(async () => button("Accept")!.click())
    await flush()
    const card = host.querySelector('[role="alert"]')!.closest("section")!
    expect(card.textContent).toContain("Hark Cloud had a problem. Try again.")
    expect(card.textContent).toContain("Hope Hall invited you")
  })

  it("leaves out a role this version of Hark doesn't know", async () => {
    await signedIn(freeAccount({ invites: [{ ...INVITE, role: "other" }] }))
    expect(text()).toContain("Hope Hall invited you")
    expect(text()).not.toContain("as other")
  })
})

describe("a church plan", () => {
  it("shows the church, the email and role, the Plan badge, and hours and minutes", async () => {
    await signedIn(accountOf())
    expect(text()).toContain("Grace Chapel · ama@example.com, owner")
    expect(text()).toContain("Plan")
    expect(text()).toContain("10h 20m")
    expect(text()).toContain("left of 13h")
    expect(text()).toContain("Summaries this month")
    expect(text()).toContain("Resets on Tue 12 Jan 2027. Shared by everyone in Grace Chapel.")
    expect(text()).not.toContain("Free")
    expect(text()).not.toContain("Payment due")
  })

  it("calls an unnamed church Your church", async () => {
    await signedIn(
      accountOf({ church: { ...GRACE, name: null }, churches: [{ ...GRACE, name: null }] }),
    )
    expect(text()).toContain("Your church · ama@example.com, owner")
    expect(text()).toContain("Shared by everyone in your church.")
  })

  it("still shows a plan kind and role from a newer Hark Cloud", async () => {
    const church = { ...GRACE, role: "other" as const }
    await signedIn(
      accountOf({
        church,
        churches: [church],
        plan: { kind: "other", period_end: noonOn(2027, 1, 12), renews: true },
      }),
    )
    expect(text()).toContain("Grace Chapel · ama@example.com")
    expect(text()).not.toMatch(/\bother\b/)
    expect(badge()).toBe("Plan")
    expect(text()).toContain("10h 20m")
  })

  it("says when the plan ends if it is not renewing", async () => {
    await signedIn(
      accountOf({ plan: { kind: "active", period_end: noonOn(2027, 1, 12), renews: false } }),
    )
    expect(badge()).toBe("Ends 12 Jan")
  })

  it("shows a church on the free tier like the free hour", async () => {
    await signedIn(
      accountOf({
        plan: { kind: "free", period_end: null, renews: false },
        summaries: { used_minutes: 25, total_minutes: 60, resets_at: noonOn(2027, 1, 1) },
      }),
    )
    expect(text()).toContain("Free")
    expect(text()).toContain("left of 1h")
  })

  it("shows the owner that payment is due, in amber words, with the grace date", async () => {
    await signedIn(
      accountOf({
        plan: {
          kind: "past_due",
          period_end: noonOn(2027, 1, 12),
          grace_until: noonOn(2026, 12, 20),
          renews: true,
        },
      }),
    )
    expect(text()).toContain("Payment due")
    expect(text()).toContain(
      "Payment didn't go through. The paid plan stays until Sun 20 Dec 2026.",
    )
    expect(text()).not.toContain("The church's owner can fix it.")
    expect(host.querySelector(".text-warning")).not.toBeNull()
    expect(host.innerHTML).not.toMatch(/text-live|bg-live|text-red/)
  })

  it("tells an operator that the owner can fix a payment problem", async () => {
    await signedIn(
      accountOf({
        church: OTHER,
        churches: [OTHER],
        plan: {
          kind: "past_due",
          period_end: noonOn(2027, 1, 12),
          grace_until: noonOn(2026, 12, 20),
          renews: true,
        },
      }),
    )
    expect(text()).toContain("Hope Hall · ama@example.com, operator")
    expect(text()).toContain("The church's owner can fix it.")
  })
})

describe("the church picker", () => {
  it("is hidden with one church", async () => {
    await signedIn(accountOf())
    expect(host.querySelector('[role="radiogroup"]')).toBeNull()
  })

  it("lists the churches and switches with the chosen id", async () => {
    rust.change = accountOf({ church: OTHER, churches: [GRACE, OTHER] })
    await signedIn(accountOf({ churches: [GRACE, OTHER] }))
    expect(host.querySelector('[role="radiogroup"]')).not.toBeNull()
    expect(text()).toContain("Church this computer uses")
    expect(text()).toContain("Hope Hall")
    const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLElement[]
    expect(radios).toHaveLength(2)
    expect(radios[0].getAttribute("aria-checked")).toBe("true")
    await act(async () => radios[1].click())
    await flush()
    expect(rust.calls).toContain(`cloud_switch_church ${JSON.stringify({ churchId: OTHER.id })}`)
    expect(text()).toContain("Hope Hall · ama@example.com, operator")
  })

  it("says why a switch failed inside the picker card", async () => {
    rust.change = { kind: "not_found", message: "You're no longer in Hope Hall.", resets_at: null }
    await signedIn(accountOf({ churches: [GRACE, OTHER] }))
    const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLElement[]
    await act(async () => radios[1].click())
    await flush()
    const card = host.querySelector('[role="alert"]')!.closest("section")!
    expect(card.textContent).toContain("You're no longer in Hope Hall.")
    expect(card.querySelector('[role="radiogroup"]')).not.toBeNull()
  })

  it("keeps the reason where the picker was when the church has gone from the list", async () => {
    rust.change = { kind: "not_found", message: "You're no longer in Hope Hall.", resets_at: null }
    await signedIn(accountOf({ churches: [GRACE, OTHER] }))
    rust.account = accountOf()
    const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLElement[]
    await act(async () => radios[1].click())
    await flush()
    expect(rust.calls).toContain("cloud_account")
    expect(host.querySelector('[role="radiogroup"]')).toBeNull()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "You're no longer in Hope Hall.",
    )
  })

  it("drops a failed press from before when Settings opens again", async () => {
    await signedIn(accountOf({ churches: [GRACE, OTHER] }), {
      actionError: { key: "switch", message: "You're no longer in Hope Hall." },
    })
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(useCloudStore.getState().actionError).toBeNull()
  })
})

describe("offline", () => {
  it("keeps the account, says Offline in amber, and when it last checked", async () => {
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    useCloudStore.setState({
      phase: "signedIn",
      email: "ama@example.com",
      account: accountOf(),
      offline: false,
    })
    await act(async () => root.render(<CloudSection />))
    await flush()
    expect(text()).toContain("Offline")
    expect(text()).toContain("Hark can't reach Hark Cloud.")
    expect(text()).toContain("Summaries pause and the points you have stay.")
    expect(text()).toMatch(/Last checked at \d\d:\d\d/)
    expect(text()).toContain("Grace Chapel · ama@example.com, owner")
    expect(text()).toContain("10h 20m")
    expect(host.querySelector(".text-warning")).not.toBeNull()
  })

  it("tries again when Try now is pressed, and clears the notice when it works", async () => {
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    useCloudStore.setState({
      phase: "signedIn",
      email: "ama@example.com",
      account: accountOf(),
      offline: false,
    })
    await act(async () => root.render(<CloudSection />))
    await flush()
    expect(button("Try now")).toBeDefined()
    rust.account = accountOf()
    await act(async () => button("Try now")!.click())
    await flush()
    expect(text()).not.toContain("Hark can't reach Hark Cloud.")
    expect(button("Try now")).toBeUndefined()
  })

  it("says what Hark Cloud answered, and not Offline, when it answered without the account", async () => {
    rust.account = {
      kind: "upstream",
      message: "Hark Cloud had a problem answering. Try again in a minute.",
      resets_at: null,
    }
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.com", account: accountOf() })
    await act(async () => root.render(<CloudSection />))
    await flush()
    expect(badge()).toBe("Plan")
    expect(text()).not.toContain("Hark can't reach Hark Cloud.")
    expect(text()).toContain("Hark couldn't load your Hark Cloud account.")
    expect(text()).toContain("Hark Cloud had a problem answering. Try again in a minute.")
    expect(text()).toMatch(/Last checked at \d\d:\d\d/)
    expect(button("Try now")).toBeDefined()
  })

  it("with no account yet, shows only the message and Try now", async () => {
    rust.account = { kind: "offline", message: "No connection.", resets_at: null }
    useCloudStore.setState({ phase: "signedIn", email: "ama@example.com", account: null })
    await act(async () => root.render(<CloudSection />))
    await flush()
    expect(text()).toContain("Hark can't reach Hark Cloud.")
    expect(text()).not.toContain("Last checked")
    expect(text()).not.toContain("left of")
    expect(button("Try now")).toBeDefined()
  })
})

describe("signing out", () => {
  it("calls sign out from the card", async () => {
    await signedIn(accountOf())
    await act(async () => button("Sign out")!.click())
    expect(rust.calls).toContain("cloud_sign_out")
  })
})

describe("the summary switches", () => {
  const sw = (id: string) => host.querySelector<HTMLElement>(`#${id}`)!

  beforeEach(() => {
    useSettingsStore.setState({
      summariesEnabled: true,
      autoSaveSummaries: false,
      summaryFolder: "",
    })
  })

  it("shows the privacy line and Sermon summaries on when signed in", async () => {
    await signedIn(freeAccount())
    expect(text()).toContain("never the words or the summary")
    expect(sw("summaries-enabled").getAttribute("aria-checked")).toBe("true")
  })

  it("turns the setting off and on", async () => {
    await signedIn(freeAccount())
    await act(async () => sw("summaries-enabled").click())
    expect(useSettingsStore.getState().summariesEnabled).toBe(false)
  })

  it("shows both off and disabled when signed out, and keeps the stored choice", async () => {
    useSettingsStore.setState({ autoSaveSummaries: true, summaryFolder: "/mnt/church" })
    await show({ phase: "signedOut" })
    expect(sw("summaries-enabled").getAttribute("aria-checked")).toBe("false")
    expect(sw("summaries-enabled").hasAttribute("disabled")).toBe(true)
    expect(sw("summaries-autosave").getAttribute("aria-checked")).toBe("false")
    expect(text()).toContain("Sign in to use these. Hark keeps your choices for when you do.")
    expect(useSettingsStore.getState().summariesEnabled).toBe(true)
    expect(useSettingsStore.getState().autoSaveSummaries).toBe(true)
  })

  it("says why auto-save is off while summaries are off", async () => {
    useSettingsStore.setState({ summariesEnabled: false })
    await signedIn(freeAccount())
    expect(text()).toContain("Turn on Sermon summaries to save them.")
    expect(sw("summaries-autosave").hasAttribute("disabled")).toBe(true)
  })

  it("says the folder is missing when the check says so", async () => {
    useSettingsStore.setState({ autoSaveSummaries: true, summaryFolder: "/mnt/church/Sermons" })
    rust.folderThere = false
    await signedIn(freeAccount())
    const why = [...document.querySelectorAll('[role="status"]')].find((p) =>
      p.textContent!.includes("this folder isn't there now"),
    )
    expect(why?.className).toContain("text-warning")
    expect(text()).toContain("mnt › church › Sermons")
    expect(sw("summaries-autosave").getAttribute("aria-checked")).toBe("false")
    expect(useSettingsStore.getState().autoSaveSummaries).toBe(true)
  })

  it("says so when the folder picker doesn't open, and keeps the folder", async () => {
    island.reset()
    useSettingsStore.setState({ autoSaveSummaries: true, summaryFolder: "/mnt/church/Sermons" })
    pickFolder.mockRejectedValueOnce("no portal")
    await signedIn(freeAccount())
    await act(async () => button("Choose folder")!.click())
    expect(island.get().errors).toMatchObject([
      { title: "Hark couldn't open the folder picker", detail: "no portal" },
    ])
    expect(useSettingsStore.getState().summaryFolder).toBe("/mnt/church/Sermons")
  })
})

describe("the web button", () => {
  const web = () => button("Get more on the web") ?? button("Manage church on the web")

  it("is Get more on the web for the free plan, and opens the portal", async () => {
    await signedIn(freeAccount())
    expect(button("Get more on the web")).toBeDefined()
    await act(async () => button("Get more on the web")!.click())
    expect(rust.calls).toContain("cloud_open_portal")
  })

  it("is Manage church on the web for a church owner", async () => {
    const church = { ...GRACE, role: "owner" as const }
    await signedIn(accountOf({ church, churches: [church] }))
    expect(button("Manage church on the web")).toBeDefined()
  })

  it("is hidden from an operator and while offline", async () => {
    const church = { ...GRACE, role: "operator" as const }
    await signedIn(accountOf({ church, churches: [church] }))
    expect(web()).toBeUndefined()
    await signedIn(freeAccount(), { offline: true })
    expect(web()).toBeUndefined()
  })
})
