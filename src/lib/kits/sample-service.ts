import { SAMPLE_SERVICES } from "./samples"
import type { DesignerKitId, KitId, SampleSlide } from "./types"

const service: SampleSlide[] = []
function add(role: SampleSlide["role"], slots: SampleSlide["slots"], frame: string = role) {
  service.push({ n: service.length + 1, role, frame, slots })
}

add("title", { lockup: "Grace and Truth", sub: "Walking together", reference: "John 1:14" })
add("notes-bg", { label: "Grace and Truth" })
add("lyrics", { lyric: "Amazing grace, how sweet the sound\nThat saved a wretch like me" })
add("point", { title: "Come and see", kicker: "Point 1" })
add("scripture", { verse: "In the beginning was the Word.", reference: "John 1:1" })
add("point-sub", { heading: "A new beginning", line: "Where do we start?" })
add("statement", { title: "Make room for *grace*." })
add("point", { title: "Follow me", kicker: "Point 2" }, "point.2")
add("scripture", { verse: "Jesus wept.", reference: "John 11:35" }, "scripture.2")
add("scripture-long", {
  verse:
    "And the Word was made flesh, and dwelt among us, (and we beheld his glory, the glory as of the only begotten of the Father,) full of grace and truth.",
  reference: "John 1:14",
})
add("statement", { title: "Carry it home" })
add("lyrics", { lyric: "I once was lost, but now am found" })
add("announcement", {
  kicker: "This week",
  what: "Community supper",
  when: "Friday at 6 pm",
  where: "Church hall",
})
add("closing", { heading: "Go in peace", sub: "See you on Sunday" })

export const sampleService = (id: KitId) =>
  Object.hasOwn(SAMPLE_SERVICES, id) ? SAMPLE_SERVICES[id as DesignerKitId] : service
