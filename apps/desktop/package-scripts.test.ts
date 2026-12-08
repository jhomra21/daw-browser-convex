import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  createReleasePreparation,
  type ReleaseCommand,
} from "./scripts/run-release"
import {
  assertNoSelfReferentialNodeModules,
  createLocalPackageEnvironment,
  createLocalPackagePreparation,
  type LocalPackageCommand,
} from "./scripts/run-local"
import {
  defaultNotaryProfile,
  type NativeReleaseArtifactPaths,
} from "./release.config"

test("prepares the dry-run release environment with native artifact paths", () => {
  const command: ReleaseCommand = "package"

  const artifactPaths: NativeReleaseArtifactPaths = {
    scannerPath: "/project/native/vst3-scanner",
    workerPath: "/project/native/vst3-worker",
    audioHostPath: "/project/native/audio-host",
  }

  const manifestPath = "/project/apps/desktop/.native/daw-native-artifacts-v1.json"

  const preparation = createReleasePreparation(
    command,
    {
      PATH: "/usr/bin",
      APPLE_API_KEY: "not-forwarded-by-diagnostic",
    },
    "Developer ID Application: Example (TEAMID)",
    defaultNotaryProfile,
    artifactPaths,
    manifestPath,
  )

  expect(preparation.command).toBe("package")
  expect(preparation.artifactPaths).toEqual(artifactPaths)
  expect(preparation.manifestPath).toBe(manifestPath)
  expect(preparation.environment).toMatchObject({
    PATH: "/usr/bin",
    APPLE_API_KEY: "not-forwarded-by-diagnostic",
    APPLE_SIGNING_IDENTITY: "Developer ID Application: Example (TEAMID)",
    APPLE_NOTARY_KEYCHAIN_PROFILE: defaultNotaryProfile,
    DAW_ENABLE_VST3_HOSTING: "1",
    DAW_VST3_SCANNER_PATH: artifactPaths.scannerPath,
    DAW_VST3_WORKER_PATH: artifactPaths.workerPath,
    DAW_AUDIO_HOST_PATH: artifactPaths.audioHostPath,
    DAW_NATIVE_ARTIFACT_MANIFEST_PATH: manifestPath,
  })
})

test("keeps the desktop version a real semver and the mac release scripts arm64-only", async () => {
  const manifest = await Bun.file(path.join(import.meta.dirname, "package.json")).json()

  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(manifest.version).not.toBe("0.0.0")
  expect(manifest.scripts["release:mac:make"]).toBe("bun scripts/run-release.ts make --arch=arm64")
  expect(manifest.scripts["release:mac:publish"]).toBe("bun scripts/run-release.ts publish --arch=arm64")
})

test("prepares local desktop start with native artifact paths", () => {
  const command: LocalPackageCommand = "start"

  const artifactPaths: NativeReleaseArtifactPaths = {
    scannerPath: "/project/native/vst3-scanner",
    workerPath: "/project/native/vst3-worker",
    audioHostPath: "/project/native/audio-host",
  }

  const manifestPath = "/project/apps/desktop/.native/daw-native-artifacts-v1.json"

  const preparation = createLocalPackagePreparation(
    command,
    { PATH: "/usr/bin" },
    artifactPaths,
    manifestPath,
  )

  expect(preparation.command).toBe("start")
  expect(preparation.environment).toMatchObject({
    DAW_ENABLE_VST3_HOSTING: "1",
    DAW_VST3_SCANNER_PATH: artifactPaths.scannerPath,
    DAW_VST3_WORKER_PATH: artifactPaths.workerPath,
    DAW_AUDIO_HOST_PATH: artifactPaths.audioHostPath,
    DAW_NATIVE_ARTIFACT_MANIFEST_PATH: manifestPath,
  })
})

test("refuses a node_modules that links back to itself and accepts a plain one", () => {
  const root = mkdtempSync(path.join(tmpdir(), "daw-nm-"))

  try {
    mkdirSync(path.join(root, "node_modules"))
    expect(() => assertNoSelfReferentialNodeModules(root)).not.toThrow()
    symlinkSync(path.join(root, "node_modules"), path.join(root, "node_modules", "node_modules"))
    expect(() => assertNoSelfReferentialNodeModules(root)).toThrow(/links back to/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("assembles local package environment without signing or notarization", () => {
  const artifactPaths: NativeReleaseArtifactPaths = {
    scannerPath: "/project/native/vst3-scanner",
    workerPath: "/project/native/vst3-worker",
    audioHostPath: "/project/native/audio-host",
  }

  const manifestPath = "/project/apps/desktop/.native/daw-native-artifacts-v1.json"

  const environment = createLocalPackageEnvironment({
    PATH: "/usr/bin",
    APPLE_SIGNING_IDENTITY: "must-not-forward",
    APPLE_NOTARY_KEYCHAIN_PROFILE: "must-not-forward",
    DAW_NOTARY_PROFILE: "must-not-forward",
    DAW_SKIP_NOTARIZATION: "1",
  }, artifactPaths, manifestPath)

  expect(environment).toMatchObject({
    PATH: "/usr/bin",
    DAW_LOCAL_UNSIGNED_PACKAGE: "1",
    DAW_ENABLE_VST3_HOSTING: "1",
    DAW_VST3_SCANNER_PATH: artifactPaths.scannerPath,
    DAW_VST3_WORKER_PATH: artifactPaths.workerPath,
    DAW_AUDIO_HOST_PATH: artifactPaths.audioHostPath,
    DAW_NATIVE_ARTIFACT_MANIFEST_PATH: manifestPath,
  })
  expect(environment).not.toHaveProperty("APPLE_SIGNING_IDENTITY")
  expect(environment).not.toHaveProperty("APPLE_NOTARY_KEYCHAIN_PROFILE")
  expect(environment).not.toHaveProperty("DAW_NOTARY_PROFILE")
  expect(environment).not.toHaveProperty("DAW_SKIP_NOTARIZATION")
})
