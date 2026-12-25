/** Photo caches the Studio's canvases share. `releasePhotos` empties them when it closes. */

/** Images the stage has loaded. */
export const stageImages = new Map<string, HTMLImageElement>()

/** Images for every tile, shared so each picture loads once. */
export const tileImages = new Map<string, HTMLImageElement>()
