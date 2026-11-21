import { fuzzyHost, type FuzzyRequest } from "./context-search-index"

const host = fuzzyHost()

addEventListener("message", (e: MessageEvent<FuzzyRequest>) => {
  const reply = host(e.data)
  if (reply) postMessage(reply)
})
