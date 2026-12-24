import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { invoke } from "@tauri-apps/api/core"
import { useOutputStore } from "@/stores/output-store"
import { island } from "./island"
import {
  ANSWER_WAIT_MS,
  expectAnswer,
  RESTART_WAIT_MS,
  restartRoom,
  watchRoomPage,
} from "./room-page"

const handlers = new Map<string, (e: { payload: unknown }) => void>()

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler)
    return Promise.resolve(() => handlers.delete(event))
  },
}))

const answer = (push: number) => handlers.get("live-output-answered")!({ payload: push })
const said = () => island.get().errors.map((n) => n.title)
const busy = () => island.get().notice?.title
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const STOPPED = "The room screen stopped answering"

let stop: () => void

beforeEach(async () => {
  vi.useFakeTimers()
  vi.mocked(invoke).mockReset().mockResolvedValue(null)
  island.reset()
  useOutputStore.setState({ outputOpen: true })
  stop = watchRoomPage()
  await pass(0)
})

afterEach(() => {
  stop()
  vi.useRealTimers()
  useOutputStore.setState(useOutputStore.getInitialState(), true)
})

describe("a frame sent to the room", () => {
  it("says nothing when the room answers it", async () => {
    expectAnswer(1)
    answer(1)
    await pass(ANSWER_WAIT_MS * 3)
    expect(said()).toEqual([])
  })

  it("says so when the room never answers", async () => {
    expectAnswer(1)
    await pass(ANSWER_WAIT_MS - 1)
    expect(said()).toEqual([])
    await pass(1)
    expect(said()).toEqual([STOPPED])
  })

  it("counts from the first one the room has left unanswered", async () => {
    expectAnswer(1)
    await pass(ANSWER_WAIT_MS - 100)
    expectAnswer(2)
    await pass(100)
    expect(said()).toEqual([STOPPED])
  })

  it("gives a room that is behind but answers its time again", async () => {
    expectAnswer(1)
    expectAnswer(2)
    await pass(ANSWER_WAIT_MS - 1)
    answer(1)
    await pass(ANSWER_WAIT_MS - 1)
    expect(said()).toEqual([])
    await pass(1)
    expect(said()).toEqual([STOPPED])
  })

  it("takes the message down when the room answers after all", async () => {
    expectAnswer(1)
    await pass(ANSWER_WAIT_MS)
    answer(1)
    expect(said()).toEqual([])
  })

  it("says nothing while the room screen is off", async () => {
    useOutputStore.setState({ outputOpen: false })
    expectAnswer(1)
    await pass(ANSWER_WAIT_MS)
    expect(said()).toEqual([])
  })
})

describe("Restart it", () => {
  const press = async () => {
    expectAnswer(1)
    await pass(ANSWER_WAIT_MS)
    const { action } = island.get().errors[0]!
    expect(action!.label).toBe("Restart it")
    action!.run()
    await pass(0)
  }

  it("starts the room's page again and says so until it is back", async () => {
    await press()
    expect(invoke).toHaveBeenCalledExactlyOnceWith("restart_live_output")
    expect(busy()).toBe("Restarting the room screen")
    expect(said()).toEqual([])
    answer(1)
    await pass(RESTART_WAIT_MS * 2)
    expect(busy()).toBeUndefined()
    expect(said()).toEqual([])
  })

  it("says so again when it doesn't come back", async () => {
    await press()
    await pass(RESTART_WAIT_MS)
    expect(said()).toEqual([STOPPED])
  })

  it("says no more about a screen that was turned off meanwhile", async () => {
    await press()
    useOutputStore.setState({ outputOpen: false })
    await pass(RESTART_WAIT_MS)
    expect(said()).toEqual([])
  })

  it("says so again when it can't be started", async () => {
    vi.mocked(invoke).mockRejectedValue("no such window")
    vi.spyOn(console, "error").mockImplementation(() => {})
    await press()
    expect(said()).toEqual([STOPPED])
  })
})

it("restarts the page once for everyone who asks while it is on its way", async () => {
  const pressed = restartRoom()
  await pass(100)
  const shown = restartRoom()
  await pass(0)
  expect(invoke).toHaveBeenCalledTimes(1)
  answer(9)
  await expect(Promise.all([pressed, shown])).resolves.toEqual([true, true])

  // The next one starts it again.
  const next = restartRoom()
  await pass(0)
  expect(invoke).toHaveBeenCalledTimes(2)
  answer(9)
  await expect(next).resolves.toBe(true)
})

it("doesn't say the room stopped answering while it is being restarted", async () => {
  const restart = restartRoom()
  expectAnswer(1)
  await pass(ANSWER_WAIT_MS + 1)
  expect(said()).toEqual([])
  answer(1)
  await expect(restart).resolves.toBe(true)
})

it("isn't taken in by an answer to an older frame while it restarts the page", async () => {
  const restart = restartRoom()
  expectAnswer(9)
  answer(8)
  await pass(RESTART_WAIT_MS)
  await expect(restart).resolves.toBe(false)
})

it("tells whoever restarted the page whether it came back", async () => {
  const back = restartRoom()
  await pass(0)
  answer(9)
  await expect(back).resolves.toBe(true)
  const gone = restartRoom()
  await pass(RESTART_WAIT_MS)
  await expect(gone).resolves.toBe(false)
})
