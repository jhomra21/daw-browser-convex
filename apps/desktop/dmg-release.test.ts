import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { finalizeDmgArtifact, notarytoolCredentialArguments } from "./dmg-release"
import { macDmgFileName } from "./product"

const withDmg = async (body: (dmgPath: string, directory: string) => Promise<void>) => {
  const directory = await mkdtemp(path.join(tmpdir(), "daw-dmg-"))

  try {
    const dmgPath = path.join(directory, "Crossplat DAW-0.1.0-arm64.dmg")
    await writeFile(dmgPath, "dmg")
    await body(dmgPath, directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test("renames the DMG to the stable versionless name and runs no signing for a local unsigned package", async () => {
  await withDmg(async (dmgPath, directory) => {
    const calls: string[] = []
    const finalPath = await finalizeDmgArtifact(dmgPath, undefined, async (command) => { calls.push(command) })

    expect(path.basename(finalPath)).toBe(macDmgFileName)
    expect(macDmgFileName).not.toMatch(/\d+\.\d+\.\d+/)
    expect(await readdir(directory)).toEqual([macDmgFileName])
    expect(calls).toEqual([])
  })
})

test("signs, notarizes, staples, and validates the DMG in order for a signed release", async () => {
  await withDmg(async (dmgPath) => {
    const calls: string[][] = []

    const finalPath = await finalizeDmgArtifact(
      dmgPath,
      { identity: "Developer ID Application: Example (TEAMID)", notarize: { keychainProfile: "DAW_NOTARY_PROFILE" } },
      async (command, arguments_) => { calls.push([command, ...arguments_]) },
    )

    expect(calls).toEqual([
      ["codesign", "--force", "--sign", "Developer ID Application: Example (TEAMID)", "--timestamp", finalPath],
      ["xcrun", "notarytool", "submit", finalPath, "--wait", "--keychain-profile", "DAW_NOTARY_PROFILE"],
      ["xcrun", "stapler", "staple", finalPath],
      ["xcrun", "stapler", "validate", finalPath],
      ["spctl", "-a", "-t", "open", "--context", "context:primary-signature", "-v", finalPath],
    ])
  })
})

test("signs but skips notarization when notarization is explicitly skipped", async () => {
  await withDmg(async (dmgPath) => {
    const commands: string[] = []

    await finalizeDmgArtifact(dmgPath, { identity: "Developer ID Application: Example (TEAMID)" }, async (command, arguments_) => {
      commands.push(`${command} ${arguments_[0]}`)
    })

    expect(commands).toEqual(["codesign --force"])
  })
})

test("maps every notary credential form to notarytool arguments", () => {
  expect(notarytoolCredentialArguments({ keychainProfile: "P", keychain: "/k.keychain" })).toEqual(["--keychain-profile", "P", "--keychain", "/k.keychain"])
  expect(notarytoolCredentialArguments({ appleId: "a@b.c", appleIdPassword: "pw", teamId: "T" })).toEqual(["--apple-id", "a@b.c", "--password", "pw", "--team-id", "T"])

  expect(notarytoolCredentialArguments({ appleApiKey: "/k.p8", appleApiKeyId: "ID", appleApiIssuer: "ISS" }))
    .toEqual(["--key", "/k.p8", "--key-id", "ID", "--issuer", "ISS"])
})
