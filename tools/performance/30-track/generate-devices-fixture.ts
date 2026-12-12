#!/usr/bin/env bun
// Generates the effects-and-instruments project. Unlike the 30-track fixture it is byte-reproducible (counter ids), so
// the checked-in .sha256 is verified on every run and a mismatch fails instead of rewriting it.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import path from "node:path"
import { z } from "zod"
import { browserCommand, buildBrowserRuntime, waitForBrowserValue, withBrowserServer } from "../browser-harness"
import { devicesArchiveName, devicesFixtureResultSchema } from "./devices-spec"

const root = path.resolve(import.meta.dir, "../../..")
const fixtureDirectory = path.join(root, "tools/performance/fixtures")
const archivePath = path.join(fixtureDirectory, devicesArchiveName)
const hashPath = `${archivePath}.sha256`

await mkdir(fixtureDirectory, { recursive: true })

const runtimePath = await buildBrowserRuntime({ entrypoint: path.join(import.meta.dir, "devices-runtime.ts"), name: "devices-generator" })
let archive: Uint8Array = new Uint8Array()

const result = await withBrowserServer(runtimePath, async (server) => {
  const session = `daw-devices-fixture-${crypto.randomUUID()}`
  const uploadUrl = new URL("/fixture", server.url)
  uploadUrl.searchParams.set("token", server.uploadToken)
  server.upload = async (body) => {
    archive = body

    return new Response("ok")
  }

  try {
    await browserCommand(session, ["open", `${server.url}?upload=${encodeURIComponent(uploadUrl.toString())}`])
    const output = await waitForBrowserValue(session, "window.__thirtyTrackFixtureResult", 120_000)
    const decoded: unknown = JSON.parse(output)

    const wrapped = z.string().safeParse(decoded)

    return devicesFixtureResultSchema.parse(wrapped.success ? JSON.parse(wrapped.data) : decoded)
  } catch (error) {
    const stage = await browserCommand(session, ["eval", "window.__thirtyTrackFixtureStage ?? 'stage unavailable'"]).catch(() => "stage unavailable")

    throw new Error(`${error instanceof Error ? error.message : String(error)}; stage: ${stage}`)
  } finally {
    await browserCommand(session, ["close"]).catch(() => undefined)
  }
})

if ("error" in result) throw new Error(result.error)

if (archive.byteLength === 0) throw new Error("Fixture generator returned an empty archive.")

await writeFile(archivePath, archive)

const hash = createHash("sha256").update(archive).digest("hex")
const expected = (await readFile(hashPath, "utf8").catch(() => "")).split(" ")[0]

if (Bun.argv.includes("--record") || expected === "") await writeFile(hashPath, `${hash}  ${devicesArchiveName}\n`)
else if (expected !== hash) throw new Error(`Devices fixture is not reproducible: expected ${expected}, generated ${hash}.`)

console.log(JSON.stringify({ archive: archivePath, bytes: archive.byteLength, sha256: hash, ...result }, null, 2))
