/** Whether a slide's videos and sound play on the surface it is drawn on. */
import { createContext } from "react"
import { loopProps, stillProps } from "@/lib/playable"

/**
 * Whether a slide's videos play, with their own sound, or stand still and
 * silent on their first picture. The room, the monitors and the Studio's stage
 * play. A thumbnail stands still. Every place that draws a slide has to say.
 */
export type SlideVideos = "play" | "still"

export const videoProps = (videos: SlideVideos, video: { loop?: boolean; mute?: boolean }) =>
  videos === "still"
    ? stillProps
    : { autoPlay: true, ...loopProps(video.loop), muted: video.mute, playsInline: true }

/** True on the main screen, the one surface that plays a slide's sound. */
export const PlaysAudio = createContext(false)
