#!/usr/bin/env bun
// Electron baseline: runs the packaged 30-track harness N times with a fixed playback window and aggregates the results.
// Usage: VST3_SDK_PATH=<sdk> bun tools/performance/baseline/measure-electron.ts --out <absolute path> [--runs 3] [--play-seconds 60]
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { z } from "zod"
import { median } from "./stats"

const root = path.resolve(import.meta.dir, "../../..")
const argumentValue = (name: string, fallback: string) => Bun.argv[Bun.argv.indexOf(name) + 1] ?? fallback
const out = argumentValue("--out", "")
const runs = Number(argumentValue("--runs", "3"))
const playSeconds = argumentValue("--play-seconds", "60")

if (!path.isAbsolute(out)) throw new Error("--out must be an absolute path.")

const summarySchema = z.object({
  processCount: z.number(),
  totalRssMb: z.number(),
  totalCpuPercent: z.number(),
  byType: z.record(z.string(), z.object({ count: z.number(), rssMb: z.number(), cpuPercent: z.number() })),
})

const soakSchema = z.object({
  startupMs: z.object({ cdpReady: z.number(), editorInteractive: z.number() }),
  windowSeconds: z.number(),
  snapshots: z.object({ afterOpen: summarySchema, playing: summarySchema }),
})

const resultSchema = z.object({
  errors: z.array(z.string()),
  electron: z.object({
    host: z.object({
      nativePlaybackDelta: z.object({
        before: z.object({ workletFaultCount: z.number(), inferredApplicationStallCount: z.number() }),
        after: z.object({ workletFaultCount: z.number(), inferredApplicationStallCount: z.number() }),
        callbackIncrease: z.number().nullable(),
        rejectedBlocksIncrease: z.number().nullable(),
      }),
      afterPlayback: z.object({
        native: z.object({
          diagnostics: z.object({
            realtimePerformance: z.object({
              observationCount: z.string(),
              processingP50Nanoseconds: z.string(),
              processingP99Nanoseconds: z.string(),
              processingMaximumNanoseconds: z.string(),
              deadlineMisses: z.string(),
            }),
          }),
        }),
      }),
    }),
  }),
})

const runOnce = async (index: number) => {
  const directory = await mkdtemp(path.join(tmpdir(), "daw-baseline-electron-"))
  const soakPath = path.join(directory, "soak.json")
  const resultPath = path.join(directory, "result.json")

  try {
    const child = Bun.spawn(["bun", path.join(root, "tools/performance/30-track/run.ts"), "--surface", "electron", "--out", resultPath], {
      cwd: root,
      env: { ...process.env, DAW_PERF_BASELINE_OUT: soakPath, DAW_PERF_BASELINE_PLAY_SECONDS: playSeconds },
      stdout: "ignore",
      stderr: "inherit",
    })

    if ((await child.exited) !== 0) throw new Error(`Electron harness run ${index + 1} failed.`)

    const soak = soakSchema.parse(JSON.parse(await readFile(soakPath, "utf8")))
    const result = resultSchema.parse(JSON.parse(await readFile(resultPath, "utf8")))
    const native = result.electron.host.afterPlayback.native.diagnostics.realtimePerformance

    return {
      soak,
      harnessErrors: result.errors,
      dropouts: {
        nativeDeadlineMisses: Number(native.deadlineMisses),
        rejectedBlocksDuringPlayback: result.electron.host.nativePlaybackDelta.rejectedBlocksIncrease,
        workletFaultsDuringPlayback: result.electron.host.nativePlaybackDelta.after.workletFaultCount - result.electron.host.nativePlaybackDelta.before.workletFaultCount,
        inferredStallsDuringPlayback: result.electron.host.nativePlaybackDelta.after.inferredApplicationStallCount - result.electron.host.nativePlaybackDelta.before.inferredApplicationStallCount,
      },
      nativeCallbackMsP50: Number(native.processingP50Nanoseconds) / 1e6,
      nativeCallbackMsP99: Number(native.processingP99Nanoseconds) / 1e6,
      nativeCallbackMsMax: Number(native.processingMaximumNanoseconds) / 1e6,
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const results: Awaited<ReturnType<typeof runOnce>>[] = []

for (let index = 0; index < runs; index += 1) results.push(await runOnce(index))

const aggregate = {
  cdpReadyMs: median(results.map((run) => run.soak.startupMs.cdpReady)),
  editorInteractiveMs: median(results.map((run) => run.soak.startupMs.editorInteractive)),
  totalRssAfterOpenMb: median(results.map((run) => run.soak.snapshots.afterOpen.totalRssMb)),
  totalRssPlayingMb: median(results.map((run) => run.soak.snapshots.playing.totalRssMb)),
  totalCpuPercentPlaying: median(results.map((run) => run.soak.snapshots.playing.totalCpuPercent)),
  rendererCpuPercentPlaying: median(results.map((run) => run.soak.snapshots.playing.byType.renderer?.cpuPercent ?? Number.NaN)),
  nativeAudioHostCpuPercentPlaying: median(results.map((run) => run.soak.snapshots.playing.byType["daw-audio-host-macos"]?.cpuPercent ?? Number.NaN)),
  totalDeadlineMisses: results.reduce((total, run) => total + run.dropouts.nativeDeadlineMisses, 0),
}

await Bun.write(out, JSON.stringify({ measuredAt: new Date().toISOString(), runs, playSeconds: Number(playSeconds), aggregate, results }, null, 2))

console.log(JSON.stringify(aggregate, null, 2))
