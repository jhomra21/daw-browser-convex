import { updateElectronApp, UpdateSourceType } from "update-electron-app"
import { releaseRepository } from "./product"

export const autoUpdateSource = {
  type: UpdateSourceType.ElectronPublicUpdateService,
  repo: `${releaseRepository.owner}/${releaseRepository.name}`,
} as const

type AutoUpdateEnvironment = {
  isPackaged: boolean
  platform: NodeJS.Platform
  signedRelease: boolean
}

// Squirrel.Mac only applies updates to signed builds, so a local unsigned package must not poll for them.
export const shouldAutoUpdate = (environment: AutoUpdateEnvironment): boolean =>
  environment.isPackaged && environment.platform === "darwin" && environment.signedRelease

// The library checks at startup and every 10 minutes (its default), downloads in the background, and shows its
// restart dialog; quitAndInstall closes the window first, so the existing close flow still guards unsaved work.
export const startAutoUpdate = (
  environment: AutoUpdateEnvironment,
  start: (options: { updateSource: typeof autoUpdateSource }) => void = updateElectronApp,
): void => {
  if (shouldAutoUpdate(environment)) start({ updateSource: autoUpdateSource })
}
