#!/usr/bin/env bun
// Web contract run: production build, headed Chromium (Helium by default) with a private profile.
// Usage: bun tools/performance/contract/measure-web.ts --out <absolute dir> [--fixture 30-track|devices|both] [--runs 5] [--skip-build]
//   PERF_BROWSER=<executable> overrides the browser; PERF_SETTLE_SECONDS and PERF_WINDOW_SECONDS shorten a smoke run only.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import { z } from "zod"
import { evaluate } from "../profile/cdp"
import { withProductionBrowserServer } from "../browser-harness"
import { launch } from "./launch"
import { runFixture, type Adapter } from "./measure-core"
import { writeSummary } from "./report"
import { argumentValue, root, selectedFixtures, type FixtureName, type RunResult } from "./spec"

const out = argumentValue("--out", "")
const runs = Number(argumentValue("--runs", "5"))
const browser = Bun.env.PERF_BROWSER ?? "/Applications/Helium.app/Contents/MacOS/Helium"

if (!path.isAbsolute(out)) throw new Error("--out must be an absolute directory.")

// Every AudioContext the app creates, so the run can compare the audio clock with wall time.
const audioRecorder = `(()=>{const Native=window.AudioContext;const created=[];window.__dawPerfContexts=created;class Recording extends Native{constructor(options){super(options);created.push(this)}}Object.defineProperty(window,'AudioContext',{configurable:true,value:Recording})})()`

const marksScript = "globalThis.__dawBenchmarkMarks = true"

const audioClockSchema = z.object({ running: z.boolean(), audioSeconds: z.number(), wallMs: z.number() })

const readAudioClock = async (cdp: Parameters<typeof evaluate>[0]) => audioClockSchema.parse(await evaluate(cdp, "(()=>{const c=window.__dawPerfContexts[0];return {running:c?.state==='running',audioSeconds:c?.currentTime??0,wallMs:performance.now()}})()"))

const main = async () => {
  if (!Bun.argv.includes("--skip-build")) await $`bun run build`.cwd(root).quiet()
  const runtimeDirectory = await mkdtemp("/tmp/perf-contract-runtime-")
  const runtimePath = path.join(runtimeDirectory, "runtime.js")
  await writeFile(runtimePath, "export {}\n")

  try {
    await withProductionBrowserServer(path.join(root, "dist/client"), runtimePath, async (server) => {
      const rootUrl = server.url.toString()

      const adapter: Adapter = {
        target: "web",
        open: async ({ marks }) => {
          const launched = await launch({
            executable: browser,
            args: ["--remote-debugging-port=0", "--no-first-run", "--autoplay-policy=no-user-gesture-required", "--no-default-browser-check", "--window-size=1440,900", "about:blank"],
            env: process.env,
            profilePrefix: "dawperf-web-",
            profileArgument: (profile) => `--user-data-dir=${profile}`,
          })

          return {
            launched,
            rootUrl,
            urlPrefix: rootUrl,
            attachAndLoad: async () => {
              const cdp = await launched.attachPage("about:blank")
              await cdp.send("Page.enable")
              await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: audioRecorder })

              if (marks) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: marksScript })
              await cdp.send("Page.navigate", { url: rootUrl })
              await Bun.sleep(500)

              return cdp
            },
            afterImport: async () => undefined,
            readyEpochMs: async (cdp, openStartEpochMs) => {
              const wanted = `performance.getEntriesByName('daw:ready-to-play').some((m)=>performance.timeOrigin+m.startTime>=${openStartEpochMs})`
              const startedAt = performance.now()

              while (!(await evaluate(cdp, wanted))) {
                if (performance.now() - startedAt > 120_000) throw new Error("The project never reached ready-to-play.")
                await Bun.sleep(20)
              }

              const epochs = z.array(z.number()).parse(await evaluate(cdp, "performance.getEntriesByName('daw:ready-to-play').map((m)=>performance.timeOrigin+m.startTime)"))
              const ready = epochs.find((epoch) => epoch >= openStartEpochMs)

              if (ready === undefined) throw new Error("ready-to-play mark disappeared.")

              return ready
            },
            beforePlay: async () => ({}),
            afterPlayStart: async (cdp) => {
              const clock = await readAudioClock(cdp)

              return { audioSeconds: clock.audioSeconds, wallMs: clock.wallMs }
            },
            afterWindow: async (cdp, state) => {
              const end = await readAudioClock(cdp)

              if (!end.running) throw new Error("The audio context is not running after the window.")

              return { audioClockDriftMs: Math.abs(((end.audioSeconds - (state.started.audioSeconds ?? 0)) - (end.wallMs - (state.started.wallMs ?? 0)) / 1000) * 1000) }
            },
            close: () => launched.quit(),
          }
        },
      }

      const results = new Map<FixtureName, RunResult[]>()

      for (const fixture of selectedFixtures()) results.set(fixture, await runFixture(adapter, fixture, { runs, outDirectory: out }))
      await writeSummary(out, "web", results)
    })
  } finally {
    await rm(runtimeDirectory, { recursive: true, force: true })
  }
}

await main()
