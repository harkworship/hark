import { beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn()
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }))

import { displayLabel, loadDisplayLabels, useDisplayLabels } from "./display-labels"

beforeEach(() => {
  useDisplayLabels.setState({}, true)
  invoke.mockReset()
})

describe("display labels", () => {
  it("names a Windows output by its monitor once the backend says", async () => {
    expect(displayLabel("\\\\.\\DISPLAY2", "Display 1")).toBe("Display 2")
    invoke.mockResolvedValue([
      { name: "\\\\.\\DISPLAY1", label: "HP M27fw" },
      { name: "\\\\.\\DISPLAY2", label: "Built-in screen" },
    ])
    await loadDisplayLabels()
    expect(invoke).toHaveBeenCalledWith("display_labels")
    expect(displayLabel("\\\\.\\DISPLAY1", "Display 1")).toBe("HP M27fw")
    expect(displayLabel("\\\\.\\DISPLAY2", "Display 2")).toBe("Built-in screen")
  })

  it("keeps a name after its display goes, and the list's own names", async () => {
    invoke.mockResolvedValueOnce([{ name: "\\\\.\\DISPLAY1", label: "HP M27fw" }])
    await loadDisplayLabels()
    invoke.mockResolvedValueOnce([])
    await loadDisplayLabels()
    invoke.mockRejectedValueOnce(new Error("no backend"))
    await loadDisplayLabels()
    expect(displayLabel("\\\\.\\DISPLAY1", "x")).toBe("HP M27fw")
    expect(displayLabel("DELL U2415", "x")).toBe("DELL U2415")
    expect(displayLabel(null, "Display 3")).toBe("Display 3")
  })
})
