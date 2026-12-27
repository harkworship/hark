/**
 * Five small decks for the tests. They stand in for the five PowerPoint decks
 * the live runs use, which can't load under vitest: each has the shapes of
 * content that matter here (titles, bullets, pictures, a video, tables,
 * charts, notes, hidden slides, footers and decoration).
 */
import type { ChartElement, Presentation, Slide, VideoElement } from "@/types/presentation"
import { bullets, deck, image, shape, slide, table, text } from "./look-test-helpers"

const title = (id: string, t: string, y = 80) =>
  text(id, { text: t, role: "title", y, x: 100, w: 1700, h: 160, fontSize: 80, fontWeight: 700 })

const footer = (id: string) => text(id, { text: "Grace Church", role: "footer", y: 1000 })
const number = (id: string) => text(id, { text: "7", role: "slideNumber", y: 1000, x: 1700 })

function chart(id: string, over: Partial<ChartElement> = {}): ChartElement {
  return {
    id,
    type: "chart",
    kind: "column",
    x: 200,
    y: 300,
    w: 1200,
    h: 600,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    categories: ["2023", "2024", "2025"],
    series: [
      { name: "Giving", values: [10, 14, 18], color: "#4472c4" },
      { name: "Attendance", values: [5, 7, 9], color: "#ed7d31" },
    ],
    title: "Growth",
    font: { family: "Calibri", size: 18, color: "#333333" },
    ...over,
  }
}

function video(id: string): VideoElement {
  return {
    id,
    type: "video",
    path: "deck-media/clip0000000000000.mp4",
    fit: "cover",
    loop: false,
    mute: true,
    x: 300,
    y: 200,
    w: 1200,
    h: 675,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
  }
}

/** 1. A sermon: titles, bullets, a scripture slide and speaker notes. */
export const sermonDeck = (): Presentation =>
  deck(
    [
      slide(
        "a1",
        [title("t", "Why We Give"), text("s", { text: "Pastor Dana", role: "subtitle", y: 300 })],
        {
          notes: ["Welcome everyone.", "Pray first."],
        },
      ),
      slide("a2", [
        title("t", "Three reasons"),
        bullets(
          "b",
          [
            "We were given much",
            "Giving frees us",
            ["It starts at home", 1],
            "God loves a cheerful giver",
          ],
          {
            y: 300,
            role: "body",
          },
        ),
        footer("f"),
        number("n"),
      ]),
      slide(
        "a3",
        [
          text("v", { text: "2 Corinthians 9:7", y: 300 }),
          text("w", { text: "Each of you should give…", y: 450 }),
        ],
        {
          notes: ["Read slowly."],
        },
      ),
      slide("a4", [title("t", "Next steps"), bullets("b", ["Pray", "Plan", "Give"], { y: 300 })]),
    ],
    { id: "sermon", title: "Why We Give" },
  )

/** 2. Photos: a full-slide picture, a small one, and a video. */
export const photoDeck = (): Presentation =>
  deck(
    [
      slide("b1", [
        image("i1", { src: "deck-media/aaaaaaaaaaaaaaaa.jpg" }),
        text("c", { text: "Easter sunrise", y: 900 }),
      ]),
      slide("b2", [
        title("t", "Baptism day"),
        image("i2", {
          src: "deck-media/bbbbbbbbbbbbbbbb.jpg",
          x: 1000,
          y: 300,
          w: 700,
          h: 500,
          crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
          natural: { w: 4000, h: 3000 },
        }),
        bullets("b", ["Twelve baptised", "Thirty came to watch"], { y: 300, w: 800 }),
      ]),
      slide("b3", [title("t", "Watch"), video("v1")]),
      slide("b4", [image("i3", { src: "deck-media/cccccccccccccccc.jpg" })]),
    ],
    { id: "photos", title: "Photos" },
  )

/** 3. Numbers: two tables and a chart. */
export const numbersDeck = (): Presentation =>
  deck(
    [
      slide("c1", [title("t", "Our year")]),
      slide("c2", [
        title("t", "Budget"),
        table("tb", [
          ["Item", "Cost"],
          ["Roof", "12000"],
          ["Sound", "3000"],
        ]),
      ]),
      slide("c3", [title("t", "Growth"), chart("ch")]),
      slide("c4", [
        table("tb2", [
          ["Year", "Members"],
          ["2024", "180"],
        ]),
        text("note", { text: "Up ten percent", y: 800 }),
      ]),
    ],
    { id: "numbers", title: "Annual report" },
  )

/** 4. Hidden slides, links, emphasis, shapes with text, decoration and empty text. */
export const messyDeck = (): Presentation =>
  deck(
    [
      slide("d1", [
        shape("deco", { role: "decor" }),
        shape("plain"),
        shape("line", { shape: "line" }),
        image("icon", { src: "deck-media/dddddddddddddddd.png", x: 80, y: 80, w: 64, h: 64 }),
        image("bar", { src: "deck-media/eeeeeeeeeeeeeeee.png", x: 80, y: 1000, w: 900, h: 12 }),
        text("empty", { text: "   ", y: 500 }),
        title("t", "Welcome"),
        text("rich", {
          text: "Bold and italic and link",
          y: 300,
          fontWeight: 400,
          paragraphs: [
            {
              runs: [
                { text: "Bold ", fontWeight: 700, color: "#ff0000", fontSize: 30 },
                { text: "italic ", italic: true, fontFamily: "Papyrus" },
                { text: "link", link: { slide: 2 }, underline: true },
                { text: " web", link: { url: "https://example.org" } },
              ],
            },
          ],
        }),
        shape("labelled", {
          y: 600,
          text: {
            text: "Shape text",
            fontFamily: "Inter",
            fontSize: 50,
            fontWeight: 400,
            color: "#000",
            italic: false,
            underline: false,
            align: "left",
            vAlign: "top",
            lineHeight: 1.2,
            letterSpacing: 0,
          },
        }),
      ]),
      slide("d2", [title("t", "Secret slide"), text("x", { text: "Not for the room", y: 300 })], {
        hidden: true,
        notes: ["Hidden notes"],
      }),
      slide("d3", [title("t", "Plans"), bullets("b", ["One", "Two"], { y: 300 })], {
        notes: ["Say the dates."],
      }),
      slide("d4", [
        text("tiny", { text: "?", fontSize: 400, y: 100 }),
        text("date", { text: "Nov 2026", role: "date" }),
      ]),
    ],
    { id: "messy", title: "Messy" },
  )

/** 5. Many slides, some with a lot on them, for the plans that merge and split. */
export const longDeck = (): Presentation => {
  const slides: Slide[] = []
  for (let i = 1; i <= 12; i++) {
    slides.push(
      slide(
        `e${i}`,
        [
          title("t", `Point ${i}`),
          bullets(
            "b",
            [`First thing about ${i}`, `Second thing about ${i}`, `Third thing about ${i}`],
            { y: 300 },
          ),
          ...(i % 4 === 0
            ? [image("i", { src: `deck-media/${String(i).padStart(16, "0")}.png`, w: 600, h: 400 })]
            : []),
        ],
        i % 3 === 0 ? { notes: [`Note for ${i}`] } : {},
      ),
    )
  }
  return deck(slides, { id: "long", title: "Long" })
}

export const TEST_DECKS: [string, () => Presentation][] = [
  ["sermon", sermonDeck],
  ["photos", photoDeck],
  ["numbers", numbersDeck],
  ["messy", messyDeck],
  ["long", longDeck],
]
