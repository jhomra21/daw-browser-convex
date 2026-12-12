// The measurement protocol both targets share. A set is N runs; each run is two separate launches, because the numbers
// have conflicting needs: timing runs keep DevTools attached and record product marks, window runs detach DevTools
// before anything is measured, and the JS heap is read only after a forced GC in its own launch.
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { evaluate, type Cdp } from "../profile/cdp"
import { armAutoPlay, clickPlay, marksNamed, openProjectByName, readMarks, waitForLoadedProject, waitForPlaying, waitForProjectRow, waitUntil, importFixture } from "./drive"
import type { Launched } from "./launch"
import { cpuPercentByType, footprintMbOfType, quietLoadAverage, readProcessRows, readTreeFootprints, sumFootprintMb } from "./machine"
import { median } from "./stats"
import { fixtures, type FixtureName, type RunResult, type Target } from "./spec"
import { ownedTree } from "../baseline/stats"

export type NumberRecord = Record<string, number>

export type Session = {
  readonly launched: Launched
  readonly rootUrl: string
  readonly urlPrefix: string
  // Attaches DevTools to the first page, installs the target's page scripts and loads rootUrl.
  readonly attachAndLoad: () => Promise<Cdp>
  // Target-specific setup after the fixture is imported (the macOS devices run adds the VST3 here).
  readonly afterImport: (cdp: Cdp, projectId: string) => Promise<void>
  // Wall-clock time at which the project's audio was ready to play, for an open that started at openStartEpochMs.
  readonly readyEpochMs: (cdp: Cdp, openStartEpochMs: number) => Promise<number>
  // Snapshots taken outside DevTools around the playing window; the macOS adapter reads host diagnostics here.
  readonly beforePlay: () => Promise<NumberRecord>
  readonly afterPlayStart: (cdp: Cdp) => Promise<NumberRecord>
  // Returns the target's extra metrics for the run (audio clock drift on web, native gates on macOS).
  readonly afterWindow: (cdp: Cdp, state: { before: NumberRecord; started: NumberRecord }) => Promise<NumberRecord>
  readonly close: () => Promise<void>
}

export type Adapter = {
  readonly target: Target
  readonly open: (input: { fixture: FixtureName; marks: boolean }) => Promise<Session>
}

const settleSeconds = Number(Bun.env.PERF_SETTLE_SECONDS ?? "30")
const windowSeconds = Number(Bun.env.PERF_WINDOW_SECONDS ?? "60")
const sleep = (ms: number) => Bun.sleep(ms)

const loadProject = async (session: Session, fixture: FixtureName) => {
  const spec = fixtures[fixture]
  const cdp = await session.attachAndLoad()
  const projectId = await importFixture(cdp, { archivePath: spec.archive, tracks: spec.tracks, clips: spec.clips })
  await session.afterImport(cdp, projectId)
  await sleep(2000)
  await cdp.send("Page.navigate", { url: session.rootUrl })
  await waitForProjectRow(cdp, spec.projectName)

  return cdp
}

export const timingRun = async (adapter: Adapter, fixture: FixtureName, run: number): Promise<RunResult> => {
  const loadAverage1m = await quietLoadAverage()
  const spec = fixtures[fixture]
  const session = await adapter.open({ fixture, marks: true })

  try {
    const cdp = await loadProject(session, fixture)
    await armAutoPlay(cdp, spec)
    await openProjectByName(cdp, spec.projectName)
    await waitUntil(cdp, "performance.getEntriesByName('daw:project-open-start').length > 0", 10_000)
    const openStart = marksNamed(await readMarks(cdp), "daw:project-open-start").at(-1)

    if (!openStart) throw new Error("The open mark was not recorded.")
    const readyEpochMs = await session.readyEpochMs(cdp, openStart.epochMs)
    await waitForLoadedProject(cdp, spec)
    const marks = await readMarks(cdp)
    // Secondary: a fresh document load of the opened project to an interactive editor, from navigation start.
    const projectUrl = z.string().parse(await evaluate(cdp, "location.href"))
    await cdp.send("Page.navigate", { url: projectUrl })
    await waitUntil(cdp, "performance.getEntriesByName('daw:editor-interactive').length > 0", 120_000)
    const reload = marksNamed(await readMarks(cdp), "daw:editor-interactive")[0]
    cdp.close()

    const metrics = definedMetrics({
      openToReadyMs: readyEpochMs - openStart.epochMs,
      pageLoadToEditorInteractiveMs: reload?.startTime,
    })

    return { target: adapter.target, fixture, kind: "timing", run, loadAverage1m, metrics, detail: { startupTrace: session.launched.output().split("\n").filter((line) => line.includes("[benchmark-startup]")), marks, openStartEpochMs: openStart.epochMs, readyEpochMs, reloadMark: reload } }
  } finally {
    await session.close()
  }
}

const definedMetrics = (metrics: Record<string, number | undefined>) => Object.fromEntries(Object.entries(metrics).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]))

// Opens the fixture from the dashboard, presses Play, and detaches DevTools. Returns the data the adapter read around Play.
const openAndPlay = async (session: Session, fixture: FixtureName, beforePlay: () => Promise<void>) => {
  const spec = fixtures[fixture]
  let cdp = await loadProject(session, fixture)
  await openProjectByName(cdp, spec.projectName)
  await waitForLoadedProject(cdp, spec)
  cdp.close()
  await beforePlay()
  const before = await session.beforePlay()
  cdp = await session.launched.attachPage(session.urlPrefix)
  await clickPlay(cdp)
  await waitForPlaying(cdp)
  const started = await session.afterPlayStart(cdp)
  cdp.close()

  return { before, started }
}

const sampleFootprints = async (pid: number, count: number, spacingMs: number) => {
  const samples = []

  for (let index = 0; index < count; index += 1) {
    const startedAt = performance.now()
    samples.push(await readTreeFootprints(pid))

    if (index < count - 1) await sleep(Math.max(0, spacingMs - (performance.now() - startedAt)))
  }

  return samples
}

const medianSample = (samples: Awaited<ReturnType<typeof sampleFootprints>>, pick: (processes: Awaited<ReturnType<typeof readTreeFootprints>>) => number) => median(samples.map(pick))

const largestOfType = (processes: Awaited<ReturnType<typeof readTreeFootprints>>, type: string) => Math.max(0, ...processes.filter((entry) => entry.type === type).map((entry) => entry.footprintMb))

export const windowRun = async (adapter: Adapter, fixture: FixtureName, run: number): Promise<RunResult> => {
  const loadAverage1m = await quietLoadAverage()
  const session = await adapter.open({ fixture, marks: false })

  try {
    const pid = session.launched.pid
    let idle: Awaited<ReturnType<typeof sampleFootprints>> = []

    // Nothing is attached while the fixture idles, plays, and is measured.
    const { before, started } = await openAndPlay(session, fixture, async () => {
      await sleep(settleSeconds * 1000)
      idle = await sampleFootprints(pid, 3, 5000)
    })

    await sleep(settleSeconds * 1000)
    const startRows = ownedTree(await readProcessRows(), pid)
    const windowStart = performance.now()
    const playing = await sampleFootprints(pid, 6, 5000)
    await sleep(Math.max(0, windowSeconds * 1000 - (performance.now() - windowStart)))
    const endRows = ownedTree(await readProcessRows(), pid)
    const measuredSeconds = (performance.now() - windowStart) / 1000
    const cpu = cpuPercentByType(startRows, endRows, measuredSeconds)
    const cdp = await session.launched.attachPage(session.urlPrefix)

    try {
      if (!(await evaluate(cdp, "document.querySelector(\"button[aria-label='Pause']\") !== null"))) throw new Error("The transport stopped playing during the window.")
      const extra = await session.afterWindow(cdp, { before, started })

      const metrics = {
        footprintIdleTotalMb: medianSample(idle, sumFootprintMb),
        footprintPlayingTotalMb: medianSample(playing, sumFootprintMb),
        footprintPlayingRendererMb: medianSample(playing, (processes) => largestOfType(processes, "renderer")),
        footprintPlayingGpuMb: medianSample(playing, (processes) => footprintMbOfType(processes, "gpu-process")),
        cpuPlayingTotalPercent: cpu.total,
        cpuPlayingRendererPercent: cpu.byType.renderer ?? 0,
        cpuPlayingRendererGpuPercent: (cpu.byType.renderer ?? 0) + (cpu.byType["gpu-process"] ?? 0),
        windowSeconds: measuredSeconds,
        ...extra,
      }

      return { target: adapter.target, fixture, kind: "window", run, loadAverage1m, metrics: z.record(z.string(), z.number().finite()).parse(metrics), detail: { idle, playing, cpuByType: cpu.byType, processCount: endRows.length } }
    } finally {
      cdp.close()
    }
  } finally {
    await session.close()
  }
}

const heapSchema = z.object({ usedSize: z.number(), totalSize: z.number() })

export const heapRun = async (adapter: Adapter, fixture: FixtureName, run: number): Promise<RunResult> => {
  const loadAverage1m = await quietLoadAverage()
  const session = await adapter.open({ fixture, marks: false })

  try {
    await openAndPlay(session, fixture, async () => undefined)
    await sleep(settleSeconds * 1000)
    const cdp = await session.launched.attachPage(session.urlPrefix)

    try {
      await cdp.send("HeapProfiler.collectGarbage")
      await cdp.send("HeapProfiler.collectGarbage")
      const heap = heapSchema.parse(await cdp.send("Runtime.getHeapUsage"))

      return { target: adapter.target, fixture, kind: "heap", run, loadAverage1m, metrics: { jsHeapUsedAfterGcMb: heap.usedSize / 1024 ** 2, jsHeapTotalAfterGcMb: heap.totalSize / 1024 ** 2 }, detail: null }
    } finally {
      cdp.close()
    }
  } finally {
    await session.close()
  }
}

export const runFixture = async (adapter: Adapter, fixture: FixtureName, input: { runs: number; outDirectory: string }) => {
  const directory = path.join(input.outDirectory, `${adapter.target}-${fixture}`)
  await mkdir(directory, { recursive: true })
  const results: RunResult[] = []

  const record = async (result: RunResult) => {
    results.push(result)
    await writeFile(path.join(directory, `${result.kind}-${result.run}.json`), JSON.stringify(result, null, 2))
    console.log(`${adapter.target} ${fixture} ${result.kind} ${result.run}: ${JSON.stringify(result.metrics)}`)
  }

  for (let run = 1; run <= input.runs; run += 1) {
    await record(await timingRun(adapter, fixture, run))

    if (Bun.env.PERF_ONLY_TIMING !== "1") await record(await windowRun(adapter, fixture, run))
  }

  if (Bun.env.PERF_ONLY_TIMING !== "1") await record(await heapRun(adapter, fixture, 1))

  return results
}
