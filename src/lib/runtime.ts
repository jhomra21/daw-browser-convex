export const isDesktopRenderer = () => import.meta.env.VITE_DESKTOP === 'true'

export const desktopBridge = () => globalThis.window?.dawDesktop

export const isMacPlatform = () => /Macintosh/.test(navigator.userAgent)

export const isMacDesktop = () => desktopBridge() !== undefined && isMacPlatform()
