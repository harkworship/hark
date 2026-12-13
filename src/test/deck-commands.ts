/**
 * Test stand-ins for the backend's deck commands. A test keeps the library as
 * a list of decks and these turn it into what `decks_open` answers and apply
 * what `decks_write` receives.
 */

interface WriteArgs {
  saves: { id: string; json: string }[]
  deletes: string[]
  order: string[]
}

type Deck = { id: string }

/** What `decks_open` answers for a library of `items`. */
export function opened(items: unknown) {
  const list = Array.isArray(items) ? items : []
  return { decks: list.map((d) => JSON.stringify(d)), skipped: [] as string[], moved: 0 }
}

/** The library after a `decks_write`: saved decks replaced, deleted ones gone, `order` kept. */
export function written(items: unknown, args: unknown): Deck[] {
  const { saves, deletes, order } = args as WriteArgs
  const byId = new Map(((Array.isArray(items) ? items : []) as Deck[]).map((p) => [p.id, p]))
  for (const s of saves) byId.set(s.id, JSON.parse(s.json) as Deck)
  for (const id of deletes) byId.delete(id)
  const rest = [...byId.keys()].filter((id) => !order.includes(id))
  return [...order, ...rest].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
}
