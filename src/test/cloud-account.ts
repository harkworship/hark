import type { CloudAccount, CloudChurch } from "@/stores/cloud-store"

export const GRACE: CloudChurch = {
  id: "6f1c4e1e-0000-4000-8000-000000000001",
  name: "Grace Chapel",
  role: "owner",
}

/**
 * Noon on a day in this computer's time zone, as Hark Cloud writes times. A
 * date shown from it is the same day wherever the tests run.
 */
export function noonOn(year: number, month: number, day: number): string {
  return new Date(year, month - 1, day, 12).toISOString()
}

/** A paid church account with 10h 20m of 13h left. Pass what differs. */
export function accountOf(over: Partial<CloudAccount> = {}): CloudAccount {
  return {
    email: "ama@example.com",
    church: GRACE,
    churches: [GRACE],
    invites: [],
    plan: { kind: "active", period_end: noonOn(2027, 1, 12), renews: true },
    summaries: { used_minutes: 160, total_minutes: 780, resets_at: noonOn(2027, 1, 12) },
    checked_at: "2026-12-12T09:12:00Z",
    ...over,
  }
}

/** The free hour with no church: 35m left of 1h. */
export function freeAccount(over: Partial<CloudAccount> = {}): CloudAccount {
  return accountOf({
    church: null,
    churches: [],
    plan: { kind: "free", period_end: null, renews: false },
    summaries: { used_minutes: 25, total_minutes: 60, resets_at: noonOn(2027, 1, 1) },
    ...over,
  })
}
