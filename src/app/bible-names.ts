import { bibleActions } from "@/search/bible"
import { notify } from "@/engine/notify"

/** How long to wait before each new try at the list of Bibles, in ms. */
const WAITS = [1000, 3000, 8000]

/** Read the list that names each Bible, and say whether it came. */
export const readBibleNames = (): Promise<boolean> =>
  bibleActions.loadTranslations().then(
    () => true,
    (e: unknown) => {
      console.error("[startup] could not read the list of Bibles", e)
      return false
    },
  )

function sayMissing() {
  notify.error("The list of Bibles did not load", {
    id: "bible-names",
    detail:
      "Verses still work, but show without their Bible's name. If Try again doesn't help, restart Hark.",
    action: {
      label: "Try again",
      run: () => void readBibleNames().then((came) => came || sayMissing()),
    },
  })
}

/** Try the list again a few times after the read at start failed, then tell the operator. */
export async function retryBibleNames(): Promise<void> {
  for (const wait of WAITS) {
    await new Promise((resolve) => setTimeout(resolve, wait))
    if (await readBibleNames()) return
  }
  sayMissing()
}
