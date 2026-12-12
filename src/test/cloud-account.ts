import type { CloudAccount, CloudChurch } from "@/stores/cloud-store"

export const GRACE: CloudChurch = {
  id: "6f1c4e1e-0000-4000-8000-000000000001",
  name: "Grace Chapel",
  role: "owner",
}

/** A paid church account with 10h 20m of 13h left. Pass what differs. */
export function accountOf(over: Partial<CloudAccount> = {}): CloudAccount {
  return {
    email: "ama@example.com",
    church: GRACE,
    churches: [GRACE],
    invites: [],
    plan: { kind: "active", period_end: "2027-01-12T09:00:00Z", renews: true },
    summaries: { used_minutes: 160, total_minutes: 780, resets_at: "2027-01-12T09:00:00Z" },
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
    summaries: { used_minutes: 25, total_minutes: 60, resets_at: "2027-01-01T00:00:00Z" },
    ...over,
  })
}
