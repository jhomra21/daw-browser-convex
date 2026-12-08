type WorkArea = { width: number; height: number }

// The window opens at 1200x800 and can shrink to 1024x700, the smallest size the timeline lays out without covering its transport; a smaller display caps each size.
export const mainWindowSize = (workArea: WorkArea) => ({
  width: Math.min(1200, workArea.width),
  height: Math.min(800, workArea.height),
  minWidth: Math.min(1024, workArea.width),
  minHeight: Math.min(700, workArea.height),
})
