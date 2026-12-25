const SCROLLS = /(^|[\s:])overflow(-[xy])?-auto(\s|$)/
const HIDDEN = /(^|[\s:])sr-only(\s|$)/
const POSITIONED = /(^|\s)(relative|absolute|fixed|sticky)(\s|$)/

const nearest = (el: Element, rule: RegExp) => {
  let at = el.parentElement
  while (at && !rule.test(at.className)) at = at.parentElement
  return at
}

/**
 * Hidden labels (`sr-only`) that would get out of the list that scrolls them.
 * The class places them absolutely, so with no positioned element between the
 * label and its list they don't scroll with it: they sit below the list and
 * make the whole desk taller, and the wheel slides the desk away. jsdom has no
 * layout, so this reads the classes.
 */
export function looseLabels(host: Element): string[] {
  return [...host.querySelectorAll('[class*="sr-only"]')]
    .filter((label) => {
      if (!HIDDEN.test(label.className)) return false
      const list = nearest(label, SCROLLS)
      return !!list && !list.contains(nearest(label, POSITIONED))
    })
    .map((label) => label.textContent ?? "")
}
