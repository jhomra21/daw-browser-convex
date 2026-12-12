// Starts a Chromium-based program (Helium, chrome-headless-shell or the packaged Electron app) with a private profile and a
// DevTools port, and tears down exactly the process tree it started.
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { ownedTree } from "../baseline/stats"
import { connectCdp, type Cdp } from "../profile/cdp"
import { readProcessRows } from "./machine"

const targetListSchema = z.array(z.object({ type: z.string(), url: z.string(), webSocketDebuggerUrl: z.string().optional() }))

export type Launched = {
  readonly pid: number
  readonly profile: string
  readonly spawnedAtEpochMs: number
  readonly output: () => string
  // Opens a CDP session on the page whose URL starts with the prefix; close() detaches it.
  readonly attachPage: (urlPrefix: string) => Promise<Cdp>
  readonly quit: () => Promise<void>
}

const sleep = (ms: number) => Bun.sleep(ms)

export const launch = async (input: { executable: string; args: readonly string[]; env: NodeJS.ProcessEnv; profilePrefix: string; profileArgument: (profile: string) => string }): Promise<Launched> => {
  const profile = await mkdtemp(path.join("/tmp", input.profilePrefix))
  const spawnedAtEpochMs = Date.now()
  let output = ""

  const child = spawn(input.executable, [...input.args, input.profileArgument(profile)], {
    env: { ...input.env, DAW_DESKTOP_USER_DATA: profile, DAW_CONTROL_AUTH_PATH: path.join(profile, "control-auth.json") },
    stdio: ["ignore", "pipe", "pipe"],
  })

  child.stdout.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(-200_000) })
  child.stderr.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(-200_000) })

  if (!child.pid) throw new Error("Launch did not return a process ID.")
  const pid = child.pid
  const startedAt = performance.now()
  let port = 0

  while (port === 0) {
    if (performance.now() - startedAt > 60_000) throw new Error(`DevToolsActivePort never appeared; output: ${output.slice(-1000)}`)
    const first = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]
    port = Number(first) || 0

    if (port === 0) await sleep(20)
  }

  const attachPage = async (urlPrefix: string) => {
    for (;;) {
      if (performance.now() - startedAt > 180_000) throw new Error(`No page target for ${urlPrefix}`)
      const response = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => undefined)
      const targets = response ? targetListSchema.parse(await response.json()) : []
      const page = targets.find((target) => target.type === "page" && target.url.startsWith(urlPrefix))

      if (page?.webSocketDebuggerUrl) return connectCdp(page.webSocketDebuggerUrl)
      await sleep(50)
    }
  }

  const quit = async () => {
    // Only descendants of the process this function launched.
    const owned = ownedTree(await readProcessRows(), pid)

    for (const row of owned) {
      try { process.kill(row.pid, "SIGKILL") } catch { /* already gone */ }
    }

    await rm(profile, { recursive: true, force: true }).catch(() => undefined)
  }

  return { pid, profile, spawnedAtEpochMs, output: () => output, attachPage, quit }
}
