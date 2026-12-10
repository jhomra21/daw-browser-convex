// Only the project page attaches a close handler. Every other page (About, the dashboard) holds no timeline state,
// so there is nothing to flush and closing it must not look like a failed save.
export const prepareRendererClose = (handler: (() => Promise<{ flushed: boolean }>) | undefined) =>
  handler ? handler() : Promise.resolve({ flushed: true })
