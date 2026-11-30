// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const rust = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    rust.calls.push(cmd)
    return cmd === "cloud_sign_in" ? new Promise(() => {}) : Promise.resolve(null)
  },
}))

import { useCloudStore } from "@/stores/cloud-store"
import { planLine } from "@/lib/cloud-plan"
import { CloudCard } from "./cloud-card"

let root: Root
let host: HTMLElement

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  rust.calls.length = 0
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (patch: Partial<ReturnType<typeof useCloudStore.getState>>) => {
  useCloudStore.setState({
    phase: "signedOut",
    email: null,
    minutesLeft: null,
    signInError: null,
    ...patch,
  })
  act(() => root.render(<CloudCard />))
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

describe("planLine", () => {
  it("names the plan, and the minutes once they are known", () => {
    expect(planLine(null)).toBe("Free plan")
    expect(planLine(42)).toBe("Free plan, 42 minutes left this month")
    expect(planLine(1)).toBe("Free plan, 1 minute left this month")
    expect(planLine(0)).toBe("Free plan, 0 minutes left this month")
  })
})

describe("the Hark Cloud card in Settings", () => {
  it("offers Sign in when signed out, and says summaries are off", () => {
    show({ phase: "signedOut" })
    expect(host.textContent).toContain("Hark Cloud")
    expect(host.textContent).toContain("Summaries stay off until you sign in")
    expect(button("Sign out")).toBeUndefined()
    act(() => button("Sign in")!.click())
    expect(rust.calls).toContain("cloud_sign_in")
  })

  it("shows why the last sign-in did not finish", () => {
    show({ phase: "signedOut", signInError: "Sign-in took too long." })
    expect(host.textContent).toContain("Sign-in took too long.")
    expect(button("Sign in")).toBeDefined()
  })

  it("asks to finish in the browser, with Cancel, while signing in", () => {
    show({ phase: "signingIn" })
    expect(host.textContent).toContain("Finish signing in in your browser")
    expect(button("Sign in")).toBeUndefined()
    act(() => button("Cancel")!.click())
    expect(rust.calls).toContain("cloud_cancel_sign_in")
    expect(useCloudStore.getState().phase).toBe("signedOut")
  })

  it("shows the email, the plan and Sign out when signed in", () => {
    show({ phase: "signedIn", email: "ama@example.org", minutesLeft: 42 })
    expect(host.textContent).toContain("ama@example.org")
    expect(host.textContent).toContain("Free plan, 42 minutes left this month")
    expect(button("Sign in")).toBeUndefined()
    act(() => button("Sign out")!.click())
    expect(rust.calls).toContain("cloud_sign_out")
  })

  it("says just Free plan until the minutes are known", () => {
    show({ phase: "signedIn", email: "ama@example.org", minutesLeft: null })
    expect(host.textContent).toContain("Free plan")
    expect(host.textContent).not.toContain("minutes left")
  })

  it("never offers an upgrade or a payment", () => {
    show({ phase: "signedIn", email: "ama@example.org", minutesLeft: 0 })
    expect(host.textContent?.toLowerCase()).not.toMatch(/upgrade|pay|subscribe|\$/)
  })

  it("shows no button before it knows who is signed in", () => {
    show({ phase: "unknown" })
    expect(host.querySelectorAll("button")).toHaveLength(0)
  })
})
