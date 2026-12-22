import { create } from "zustand"
import { themeDesigner } from "./designer"
import { editor } from "./editor"
import { elementEdits } from "./elements"
import { history } from "./history"
import { library } from "./library"
import { lookEdits } from "./look"
import { slideEdits } from "./slides"
import { themeLibrary } from "./themes"
import type { PresentationState } from "./state"

export const usePresentationStore = create<PresentationState>((...api) => ({
  ...library(...api),
  ...themeLibrary(...api),
  ...themeDesigner(...api),
  ...editor(...api),
  ...history(...api),
  ...elementEdits(...api),
  ...slideEdits(...api),
  ...lookEdits(...api),
}))
