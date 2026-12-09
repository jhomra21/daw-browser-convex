// One device subscription over both engines: the browser's portable core answers until a native session is prepared, and
// from then on the Mac host does, the way the track meters switch.
export const createDeviceTapDelivery = <Value>(engines: {
  isNativePrepared: () => boolean
  subscribeNative: (listener: (value: Value | null) => void) => () => void
  subscribeBrowser: (listener: (value: Value | null) => void) => () => void
}) => (listener: (value: Value | null) => void) => {
  const stopNative = engines.subscribeNative((value) => {
    if (engines.isNativePrepared()) listener(value)
  })

  const stopBrowser = engines.subscribeBrowser((value) => {
    if (!engines.isNativePrepared()) listener(value)
  })

  return () => {
    stopNative()
    stopBrowser()
  }
}
