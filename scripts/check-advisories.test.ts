import { expect, it } from "vitest"
import { type Advisory, stops } from "./check-advisories.ts"

const hole = (severity: string): Advisory => ({
  ghsa_id: "GHSA-aaaa-bbbb-cccc",
  html_url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
  severity,
  references: ["https://rustsec.org/advisories/RUSTSEC-2030-0001.html"],
  vulnerabilities: [{ package: { name: "some-crate" }, vulnerable_version_range: "< 2.0.0" }],
})

// GitHub sends "unknown" before anybody has rated a hole.
it.each(["medium", "high", "critical", "unknown"])("stops at a %s hole", (severity) => {
  expect(stops(hole(severity), ["RUSTSEC-2030-0002"])).toBe(true)
})

it("lets a low one through", () => {
  expect(stops(hole("low"), [])).toBe(false)
})

it.each(["RUSTSEC-2030-0001", "GHSA-aaaa-bbbb-cccc"])(
  "lets one through that deny.toml ignores as %s",
  (id) => {
    expect(stops(hole("high"), [id])).toBe(false)
  },
)
