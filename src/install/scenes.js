// What the installer shows in its black half. Mac and Linux draw these in the
// window itself (setup.tsx). Windows can't, so src-tauri/windows/art/render.py
// photographs them: run it after a change here or in scenes.css. It opens them
// straight from the folder, which is why this isn't TypeScript.

const el = (cls, words, style = "") => `<div class="${cls}" style="${style}">${words}</div>`
const amber = `<svg width="27" height="24" fill="none" style="top:23px" stroke="#ffb020" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13.1 8.1V14.1M13.1 17.7V18.1M13.1 1.1L25.1 22.1H1.1Z"/></svg>`

const VERSE = "He that hath ears to hear,\nlet him hear."
const WORDS = {
  windows: {
    ready: "It's on your desktop and in the Start menu",
    noFolder: "Windows won't let it use that folder.",
    stillOpen: "It didn't close when Setup asked it to.",
  },
  macos: {
    ready: "It's in your Applications folder",
    noFolder: "This Mac won't let it use that folder.",
    stillOpen: "Setup can't change it while it's open.",
  },
  linux: {
    ready: "It's in your apps menu",
    noFolder: "This computer won't let it use that folder.",
    stillOpen: "Setup can't change it while it's open.",
  },
}

/** Each scene's name and HTML, in the order the Windows sheets have them. */
export function scenes({ mark: markUrl, photo }, platform) {
  const words = WORDS[platform]
  const mark = (x, y, size) =>
    `<img src="${markUrl}" alt="" style="left:${x}px;top:${y}px;width:${(size * 159) / 156}px">`
  // One picture per word: said, being said, not said yet.
  const heard = (name, when, line) => {
    const parts = line.split(/(?<=[ \n])/)
    return parts.map((_, now) => [
      `${name}_${now + 1}`,
      el("when", when) +
        el(
          "words",
          parts
            .map((word, i) =>
              i < now ? word : `<span class="${i === now ? "now" : "later"}">${word}</span>`,
            )
            .join(""),
        ),
    ])
  }
  const found = (where) => el("found", `<b>Hark finds it</b>${where}`)
  const press = el("low", "One press puts it on screen")
  const wrong = (name, line, why) => [name, amber + el("big", line) + el("cap", why)]

  return [
    [
      "START",
      el("big", "Hark hears the verse.\nOne press shows it.") +
        el("cap", "Verses, hymns and slides for your church's screens") +
        mark(492, 58, 156),
    ],
    [
      "WEBVIEW",
      el("big", "One part from\nMicrosoft first.") +
        el("cap", "Hark Setup downloads it once. Then Hark installs."),
    ],
    ...heard("VERSE", "When the preacher reads a verse", VERSE),
    ["VERSE_FOUND", found("Mark 4:9") + el("words", VERSE) + press],
    ...heard("HYMN", "When someone calls a hymn", "Let us sing hymn\none hundred and eight."),
    [
      "HYMN_FOUND",
      found("Hymn 108 · Amazing Grace") +
        el("lyrics", "Amazing grace! how sweet the sound\nThat saved a wretch like me!") +
        press,
    ],
    [
      "PHONE",
      el("big", "Run it from\nyour phone.") +
        el("cap", "See what Hark heard, then show it") +
        `<div class="phone"><div class="card"><div style="left:16.5px;top:14.5px;font:600 15px/20px 'Inter Variable';color:#38d6ff">Heard just now</div>
    <div style="left:16.5px;top:38.5px;font:700 26px/32px 'Inter Variable'">Mark 4:9</div>
    <div style="left:16.5px;top:76.5px;font:400 18px/25px 'Source Serif 4 Variable';color:#d6e8ee">${VERSE}</div>
    <div class="pill" style="left:14.5px">Preview</div><div class="pill" style="left:139.5px">Show</div></div></div>`,
    ],
    [
      "READY",
      mark(28, 22, 64) +
        el("huge", "Hark is ready.", "top:100px") +
        el("cap", words.ready, "top:218px"),
    ],
    ["READY_PLAIN", mark(28, 22, 64) + el("huge", "Hark is ready.", "top:100px")],
    ["UPDATED", mark(28, 24, 84) + el("huge", "Hark is updated.", "top:132px")],
    wrong(
      "NO_INTERNET",
      "Hark isn't\ninstalled yet.",
      "It needs one part from Microsoft, from the internet.",
    ),
    wrong("IN_USE", "Hark isn't\nfinished yet.", "Something else is using one of its files."),
    wrong(
      "NOT_SAVED",
      "Hark isn't\nfinished yet.",
      "This computer couldn't save all of its files.",
    ),
    wrong("NO_ROOM", "Not enough\nroom for Hark.", "This drive is too full."),
    wrong("NO_FOLDER", "Hark can't\nsave there.", words.noFolder),
    wrong("OPEN", "Hark is\nopen now.", "Closing it takes everything off your screens."),
    wrong("STILL_OPEN", "Hark is\nstill open.", words.stillOpen),
    [
      "REMOVE",
      mark(492, 58, 156) +
        el("big", "Remove Hark\nfrom here?") +
        el("cap", "You can install it again any time"),
    ],
    ["REMOVED", mark(28, 24, 84) + el("huge", "Hark is removed.", "top:132px")],
    // Last, because it is a photo and goes in a file of its own.
    [
      "SLIDES",
      el("slides", "Bring your\nPowerPoint\nslides.") +
        `<div class="slide" style="background-image:url(${photo})"><div style="left:22.8px;top:6px">Jesus</div><div style="left:53.8px;top:57.6px;font:italic 700 19.11px/20.58px 'Cormorant Garamond';color:#5e3b08">the</div><div style="left:17.5px;top:72.3px;font-size:37.63px;line-height:36.16px">Creator</div></div>`,
    ],
  ]
}

/** What a screen reader says for a scene. */
export function said(html) {
  const scene = document.createElement("template")
  scene.innerHTML = html
  return [...scene.content.children]
    .map((part) => {
      const texts = []
      const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) texts.push(walk.currentNode.data)
      return texts.join(" ").replace(/ ·/g, ",").replace(/\s+/g, " ").trim()
    })
    .filter(Boolean)
    .map((words) => (/[.?!]$/.test(words) ? words : words + "."))
    .join(" ")
}
