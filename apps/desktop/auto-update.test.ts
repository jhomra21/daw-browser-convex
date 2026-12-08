import { expect, test } from "bun:test"
import { releaseRepository } from "./product"
import { autoUpdateSource, shouldAutoUpdate, startAutoUpdate } from "./auto-update"

const signedPackagedMac = { isPackaged: true, platform: "darwin", signedRelease: true } as const

test("auto-update runs only for packaged, signed darwin builds", () => {
  expect(shouldAutoUpdate(signedPackagedMac)).toBeTrue()
  expect(shouldAutoUpdate({ ...signedPackagedMac, isPackaged: false })).toBeFalse()
  expect(shouldAutoUpdate({ ...signedPackagedMac, platform: "win32" })).toBeFalse()
  expect(shouldAutoUpdate({ ...signedPackagedMac, platform: "linux" })).toBeFalse()
  expect(shouldAutoUpdate({ ...signedPackagedMac, signedRelease: false })).toBeFalse()
})

test("starts the update service for the release repository only when enabled", () => {
  const sources: unknown[] = []
  startAutoUpdate(signedPackagedMac, (options) => { sources.push(options.updateSource) })
  startAutoUpdate({ ...signedPackagedMac, signedRelease: false }, (options) => { sources.push(options.updateSource) })

  expect(sources).toEqual([autoUpdateSource])
  expect(autoUpdateSource.repo).toBe(`${releaseRepository.owner}/${releaseRepository.name}`)
})
