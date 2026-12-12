#!/usr/bin/env bun
// macOS contract run: the packaged Electron app with a private profile; transport and diagnostics through the control CLI.
// Usage: bun tools/performance/contract/measure-mac.ts --out <absolute dir> [--fixture 30-track|devices|both] [--runs 5]
// Build first: VST3_SDK_PATH=<sdk> bun run package (apps/desktop) and bun run build (packages/control-cli).
// The devices fixture also adds ValhallaSupermassive through the Effects browser, so that VST3 must be installed and trusted-scannable.
import path from "node:path"
import { $ } from "bun"
import { z } from "zod"
import { evaluate } from "../profile/cdp"
import { addValhallaSupermassive } from "./drive"
import { launch } from "./launch"
import { runFixture, type Adapter } from "./measure-core"
import { writeSummary } from "./report"
import { argumentValue, root, selectedFixtures, type FixtureName, type RunResult } from "./spec"

const out = argumentValue("--out", "")
const runs = Number(argumentValue("--runs", "5"))
const executable = Bun.env.PERF_MAC_APP ?? path.join(root, "apps/desktop/out/Crossplat DAW-darwin-arm64/Crossplat DAW.app/Contents/MacOS/Crossplat-DAW")
const cli = path.join(root, "packages/control-cli/dist/daw-control.js")

if (!path.isAbsolute(out)) throw new Error("--out must be an absolute directory.")

const count = z.string().regex(/^\d+$/).transform(Number)

const diagnosticsSchema = z.object({
  data: z.object({
    audio: z.object({ workletFaultCount: z.number() }),
    native: z.object({
      status: z.string(),
      diagnostics: z.object({
        rejectedBlocks: z.number(),
        realtimePerformance: z.object({ deadlineMisses: count, processingP50Nanoseconds: count, processingMaximumNanoseconds: count, observationCount: count }).optional(),
      }).optional(),
    }),
  }),
})

const readDiagnostics = async (profile: string) => {
  const text = await $`bun ${cli} host diagnostics-v2`.env({ ...process.env, DAW_DESKTOP_USER_DATA: profile, DAW_CONTROL_AUTH_PATH: path.join(profile, "control-auth.json") }).quiet().text()
  const parsed = diagnosticsSchema.parse(JSON.parse(text))
  const native = parsed.data.native.diagnostics

  if (!native?.realtimePerformance) throw new Error(`Native realtime diagnostics are unavailable (status ${parsed.data.native.status}).`)

  return {
    deadlineMisses: native.realtimePerformance.deadlineMisses,
    rejectedBlocks: native.rejectedBlocks,
    workletFaults: parsed.data.audio.workletFaultCount,
    callbackP50Ns: native.realtimePerformance.processingP50Nanoseconds,
    callbackMaxNs: native.realtimePerformance.processingMaximumNanoseconds,
    observations: native.realtimePerformance.observationCount,
  }
}

const readySchema = z.number()

const main = async () => {
  const adapter: Adapter = {
    target: "mac",
    open: async ({ fixture }) => {
      const launched = await launch({
        executable,
        args: ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"],
        env: { ...process.env, DAW_BENCHMARK_STARTUP_TRACE: "1" },
        profilePrefix: "dawperf-mac-",
        profileArgument: (profile) => `--user-data-dir=${profile}`,
      })

      return {
        launched,
        rootUrl: "daw://app/",
        urlPrefix: "daw://app/",
        attachAndLoad: async () => {
          const cdp = await launched.attachPage("daw://app/")
          await cdp.send("Page.enable")

          return cdp
        },
        afterImport: async (cdp) => {
          if (fixture !== "devices") return
          const label = z.string().parse(await evaluate(cdp, "document.querySelector('[aria-label^=\"Select track \"]')?.getAttribute('aria-label')"))
          await addValhallaSupermassive(cdp, label)
        },
        // The first native session commit after the open mark: the graph is published to the audio host and the paused preview is prepared.
        readyEpochMs: async (_cdp, openStartEpochMs) => {
          const startedAt = performance.now()

          for (;;) {
            const stamps = [...launched.output().matchAll(/\[benchmark-startup\] session-committed epochMs=(\d+)/g)].map((match) => Number(match[1]))
            const ready = stamps.find((stamp) => stamp >= openStartEpochMs)

            if (ready !== undefined) return readySchema.parse(ready)

            if (performance.now() - startedAt > 120_000) throw new Error("The native session never committed after the project opened.")
            await Bun.sleep(20)
          }
        },
        beforePlay: async () => ({ ...(await readDiagnostics(launched.profile)) }),
        afterPlayStart: async () => ({}),
        afterWindow: async (_cdp, state) => {
          const before = state.before
          const after = await readDiagnostics(launched.profile)

          return {
            deadlineMisses: after.deadlineMisses - (before.deadlineMisses ?? 0),
            rejectedBlocks: after.rejectedBlocks - (before.rejectedBlocks ?? 0),
            workletFaults: after.workletFaults - (before.workletFaults ?? 0),
            callbackP50Ns: after.callbackP50Ns,
            callbackMaxNs: after.callbackMaxNs,
            callbackObservations: after.observations,
          }
        },
        close: () => launched.quit(),
      }
    },
  }

  const results = new Map<FixtureName, RunResult[]>()

  for (const fixture of selectedFixtures()) results.set(fixture, await runFixture(adapter, fixture, { runs, outDirectory: out }))
  await writeSummary(out, "mac", results)
}

await main()
