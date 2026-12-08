import { execFile } from "node:child_process"
import { rename } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { macDmgFileName } from "./product"

export type NotaryCredentials =
  | { keychainProfile: string; keychain?: string }
  | { appleId: string; appleIdPassword: string; teamId: string }
  | { appleApiKey: string; appleApiKeyId: string; appleApiIssuer: string }

type DmgSigning = { identity: string; notarize?: NotaryCredentials }

type RunCommand = (command: string, arguments_: readonly string[]) => Promise<void>

const execute = promisify(execFile)
const runCommand: RunCommand = async (command, arguments_) => { await execute(command, [...arguments_]) }

export const notarytoolCredentialArguments = (credentials: NotaryCredentials): string[] => {
  if ("keychainProfile" in credentials) {
    return ["--keychain-profile", credentials.keychainProfile, ...(credentials.keychain ? ["--keychain", credentials.keychain] : [])]
  }

  if ("appleId" in credentials) {
    return ["--apple-id", credentials.appleId, "--password", credentials.appleIdPassword, "--team-id", credentials.teamId]
  }

  return ["--key", credentials.appleApiKey, "--key-id", credentials.appleApiKeyId, "--issuer", credentials.appleApiIssuer]
}

// Forge's maker names the DMG with the version; the stable name is applied afterwards.
// The app inside is already signed and notarized by Packager; this makes the DMG container itself trusted.
export const finalizeDmgArtifact = async (
  dmgPath: string,
  signing: DmgSigning | undefined,
  run: RunCommand = runCommand,
): Promise<string> => {
  const finalPath = path.join(path.dirname(dmgPath), macDmgFileName)
  await rename(dmgPath, finalPath)

  if (!signing) return finalPath

  await run("codesign", ["--force", "--sign", signing.identity, "--timestamp", finalPath])

  if (signing.notarize) {
    await run("xcrun", ["notarytool", "submit", finalPath, "--wait", ...notarytoolCredentialArguments(signing.notarize)])
    await run("xcrun", ["stapler", "staple", finalPath])
    await run("xcrun", ["stapler", "validate", finalPath])
    await run("spctl", ["-a", "-t", "open", "--context", "context:primary-signature", "-v", finalPath])
  }

  return finalPath
}
