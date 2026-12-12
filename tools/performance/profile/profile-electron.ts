#!/usr/bin/env bun
// Attribution run for the packaged desktop app: startup timeline, then memory and CPU attribution per process while playing.
// Usage: bun tools/performance/profile/profile-electron.ts --out <abs dir> [--startup-runs 3] [--profile-seconds 30]
// Needs the packaged app (cd apps/desktop && VST3_SDK_PATH=... bun run package) and the 30-track fixture.
import { spawn, type ChildProcess } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import type { z } from "zod"
import { thirtyTrackArchiveName } from "../30-track/spec"
import { createElectronBaselineProbe } from "../baseline/electron-probe"
import { connectCdp, evaluate, heapSnapshotToFile, memoryDumpSummary, observeMutations, traceEnd, traceStart, type Cdp } from "./cdp"

const root = path.resolve(import.meta.dir, "../../..")
const arg = (name: string, fallback: string) => Bun.argv[Bun.argv.indexOf(name) + 1] ?? fallback
const out = arg("--out", "")
const startupRuns = Number(arg("--startup-runs", "3"))
const profileSeconds = Number(arg("--profile-seconds", "30"))
const executable = path.join(root, "apps/desktop/out/Crossplat DAW-darwin-arm64/Crossplat DAW.app/Contents/MacOS/Crossplat-DAW")

if (!path.isAbsolute(out)) throw new Error("--out must be absolute")

const save = (name: string, value: z.core.util.JSONType) => writeFile(path.join(out, name), JSON.stringify(value))
const sleep = (ms: number) => Bun.sleep(ms)

type Launched = { app: ChildProcess; profile: string; spawnedAt: number; stages: { stage: string; ms: number }[]; kill: () => Promise<void> }

const launch = async (): Promise<Launched> => {
  const profile = await mkdtemp("/tmp/dawprof-")
  const stages: { stage: string; ms: number }[] = []
  const spawnedAt = performance.now()

  const app = spawn(executable, ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`], {
    cwd: root, env: { ...process.env, DAW_DESKTOP_USER_DATA: profile, DAW_BENCHMARK_STARTUP_TRACE: "1" }, stdio: ["ignore", "pipe", "pipe"],
  })

  const onChunk = (chunk: Buffer) => {
    for (const match of chunk.toString().matchAll(/\[benchmark-startup\] ([\w-]+)/g)) stages.push({ stage: match[1]!, ms: performance.now() - spawnedAt })
  }

  app.stdout?.on("data", onChunk)
  app.stderr?.on("data", onChunk)

  return {
    app, profile, spawnedAt, stages,
    kill: async () => {
      const pid = app.pid

      if (pid) {
        // Only descendants of the app this script spawned.
        const rows = (await $`ps -axo pid=,ppid=`.text()).split("\n").map((row) => row.trim().split(/\s+/).map(Number))
        const owned = new Set([pid])

        for (let grew = true; grew;) { grew = false;

 for (const [child, parent] of rows) if (child && parent !== undefined && owned.has(parent) && !owned.has(child)) { owned.add(child); grew = true } }

        for (const target of owned) { try { process.kill(target, "SIGKILL") } catch { /* already gone */ } }
      }

      await rm(profile, { recursive: true, force: true }).catch(() => undefined)
    },
  }
}

const connectBoth = async (launched: Launched) => {
  let active: string[] = []
  const startedAt = performance.now()

  while (active.length < 2) {
    if (performance.now() - startedAt > 60_000) throw new Error("DevToolsActivePort never appeared")
    active = (await readFile(path.join(launched.profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")

    if (active.length < 2) await sleep(10)
  }

  const cdpReadyMs = performance.now() - launched.spawnedAt
  const port = Number(active[0])
  const browser = await connectCdp(`ws://127.0.0.1:${port}${active[1]}`)
  let page: { webSocketDebuggerUrl: string } | undefined

  while (!page) {
    if (performance.now() - startedAt > 60_000) throw new Error("renderer target never appeared")
    const targets: { type: string; url: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    page = targets.find((target) => target.type === "page" && target.url.startsWith("daw://app/"))

    if (!page) await sleep(10)
  }

  const targetFoundMs = performance.now() - launched.spawnedAt

  return { browser, cdp: await connectCdp(page.webSocketDebuggerUrl), port, cdpReadyMs, targetFoundMs }
}

const waitFor = async (cdp: Cdp, expression: string, timeoutMs = 60_000) => {
  const startedAt = performance.now()

  for (;;) {
    const value = await evaluate(cdp, expression).catch(() => null)

    if (value) return value

    if (performance.now() - startedAt > timeoutMs) throw new Error(`timeout waiting for ${expression.slice(0, 100)}`)
    await sleep(15)
  }
}

const NEW_PROJECT = "[...document.querySelectorAll('button')].some((e)=>e.textContent?.trim()==='New project')"
const RULER = "location.search.includes('projectId=') && document.querySelector('[data-timeline-ruler=\"1\"]') !== null"

// The button can render before its handler is attached; retry the click until the editor mounts.
const openNewProject = async (cdp: Cdp) => {
  const startedAt = performance.now()

  for (;;) {
    await evaluate(cdp, "[...document.querySelectorAll('button')].find((e)=>e.textContent?.trim()==='New project')?.click()")

    if (await evaluate(cdp, RULER)) return

    if (performance.now() - startedAt > 60_000) throw new Error("editor never mounted after New project")
    await sleep(250)
  }
}

const startupRun = async (index: number) => {
  const launched = await launch()

  try {
    const { cdp, cdpReadyMs, targetFoundMs } = await connectBoth(launched)
    await cdp.send("Runtime.enable")
    await waitFor(cdp, NEW_PROJECT)
    const landingMs = performance.now() - launched.spawnedAt
    await openNewProject(cdp)
    const editorMs = performance.now() - launched.spawnedAt
    const renderer = JSON.parse(await evaluate(cdp, "JSON.stringify({origin: performance.timeOrigin, now: performance.now(), nav: performance.getEntriesByType('navigation')[0], paint: performance.getEntriesByType('paint').map(p=>[p.name,p.startTime]), res: performance.getEntriesByType('resource').map(r=>[r.name.split('/').pop(), Math.round(r.startTime), Math.round(r.responseEnd)])})"))
    const result = { run: index, cdpReadyMs, targetFoundMs, landingMs, editorMs, stages: launched.stages.map((s) => ({ ...s, ms: Math.round(s.ms) })), rendererTimeOriginAfterSpawnMs: renderer.origin - (Date.now() - (performance.now() - launched.spawnedAt)), renderer }

    return result
  } finally {
    await launched.kill()
  }
}

const processRows = async () => (await $`ps -axo pid=,ppid=,rss=,command=`.text()).split("\n").flatMap((line) => {
  const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)

  return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), command: match[4] ?? "" }] : []
})

const descendants = (rows: Awaited<ReturnType<typeof processRows>>, rootPid: number) => {
  const owned = new Map([[rootPid, rows.find((row) => row.pid === rootPid)]])

  for (let grew = true; grew;) { grew = false;

 for (const row of rows) if (owned.has(row.ppid) && !owned.has(row.pid)) { owned.set(row.pid, row); grew = true } }

  return [...owned.values()].filter((row): row is NonNullable<typeof row> => row !== undefined)
}

const kindOf = (command: string) => /--type=renderer/.test(command) ? "renderer" : /--type=gpu-process/.test(command) ? "gpu" : /--type=utility/.test(command) ? "utility" : /daw-audio-host-macos/.test(command) ? "audio-host" : /daw-vst3|scanner|file-capability/.test(command) ? "helper" : "main"

const captureProcesses = async (launched: Launched, label: string) => {
  const rows = descendants(await processRows(), launched.app.pid ?? 0)
  const pids: Record<string, number[]> = {}

  for (const row of rows) (pids[kindOf(row.command)] ??= []).push(row.pid)
  await save(`processes-${label}.json`, rows.map((row) => ({ pid: row.pid, kind: kindOf(row.command), rssMb: Math.round(row.rssKb / 1024), command: row.command.slice(0, 120) })))

  for (const [kind, list] of Object.entries(pids)) {
    for (const pid of list) {
      await $`footprint -p ${pid} > ${path.join(out, `footprint-${label}-${kind}-${pid}.txt`)}`.nothrow().quiet()

      if (kind === "audio-host" || kind === "main") await $`vmmap -summary ${pid} > ${path.join(out, `vmmap-${label}-${kind}.txt`)}`.nothrow().quiet()
    }
  }

  return pids
}

const fullRun = async () => {
  const launched = await launch()

  try {
    const { cdp, browser } = await connectBoth(launched)
    const probe = createElectronBaselineProbe(path.join(out, "cpu-window.json"), launched.app.pid ?? 0)
    await cdp.send("Runtime.enable")
    await cdp.send("Performance.enable")
    await waitFor(cdp, NEW_PROJECT)
    await openNewProject(cdp)
    await sleep(1500)
    const starter = await evaluate(cdp, "new URL(location.href).searchParams.get('projectId')")

    await cdp.send("DOM.enable")
    const { root: documentRoot } = await cdp.send("DOM.getDocument", { depth: 1 })
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: documentRoot.nodeId, selector: "input[accept='.dawproject,application/vnd.dawproject,application/zip']" })
    await cdp.send("DOM.setFileInputFiles", { nodeId, files: [path.join(root, "tools/performance/fixtures", thirtyTrackArchiveName)] })
    await waitFor(cdp, `(()=>{const id=new URL(location.href).searchParams.get('projectId');return id && id!==${JSON.stringify(starter)} && document.querySelectorAll('[aria-label^="Select track "]').length===31 && document.querySelectorAll('[title$=" Clip"]').length===31})()`, 120_000)
    await sleep(4000)
    await probe.snapshot("afterOpen")
    const pidsOpen = await captureProcesses(launched, "open")
    await cdp.send("HeapProfiler.collectGarbage")
    await save("state-open.json", { heap: await cdp.send("Runtime.getHeapUsage"), dom: await cdp.send("Memory.getDOMCounters"), metrics: (await cdp.send("Performance.getMetrics")).metrics })
    await save("memory-dump-open.json", await memoryDumpSummary(browser))
    await heapSnapshotToFile(cdp, "/tmp/perf-profile/heap-electron-open.heapsnapshot")

    await evaluate(cdp, "document.querySelector(\"button[aria-label='Play']\").click()")
    await waitFor(cdp, "document.querySelector(\"button[aria-label='Pause']\") !== null", 30_000)
    await sleep(8000)

    // Concurrent window: baseline-style CPU deltas, renderer CPU profile + trace, and native samples of each process.
    const rendererPid = pidsOpen.renderer?.[0] ?? 0
    const hostPid = pidsOpen["audio-host"]?.[0] ?? 0
    const mainPid = pidsOpen.main?.[0] ?? 0
    const gpuPid = pidsOpen.gpu?.[0] ?? 0
    const hold = probe.hold(profileSeconds)
    await cdp.send("Profiler.enable")
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 })
    await cdp.send("Profiler.start")
    const events = await traceStart(cdp, "v8.gc,devtools.timeline")
    const samples = Promise.all([[rendererPid, "renderer"], [hostPid, "audio-host"], [mainPid, "main"], [gpuPid, "gpu"]].map(([pid, name]) => pid ? $`sample ${pid} 10 1 -file ${path.join(out, `sample-${name}-playing.txt`)}`.nothrow().quiet() : undefined))
    await sleep(15_000)
    await Promise.all([[rendererPid, "renderer"], [hostPid, "audio-host"]].map(([pid, name]) => pid ? $`ps -M -p ${pid} > ${path.join(out, `threads-${name}-playing.txt`)}`.nothrow().quiet() : undefined))
    await samples
    await hold
    await traceEnd(cdp)
    await save("play-mutations.json", await observeMutations(cdp, 5))
    await save("play-profile.cpuprofile", (await cdp.send("Profiler.stop")).profile)
    const taskByName: Record<string, { n: number; ms: number }> = {}

    for (const event of events) {
      if (event.ph === "X" && event.dur !== undefined && ["FunctionCall", "FireAnimationFrame", "UpdateLayoutTree", "Layout", "Paint", "HitTest", "MinorGC", "MajorGC"].includes(event.name)) {
        const entry = taskByName[event.name] ?? { n: 0, ms: 0 }
        taskByName[event.name] = { n: entry.n + 1, ms: entry.ms + event.dur / 1000 }
      }
    }

    await save("play-trace-summary.json", { windowSeconds: profileSeconds, taskByName })

    await sleep(20_000)
    await captureProcesses(launched, "playing")
    await cdp.send("HeapProfiler.collectGarbage")
    await save("state-playing.json", { heap: await cdp.send("Runtime.getHeapUsage"), dom: await cdp.send("Memory.getDOMCounters"), metrics: (await cdp.send("Performance.getMetrics")).metrics })
    await save("memory-dump-playing.json", await memoryDumpSummary(browser))
    await heapSnapshotToFile(cdp, "/tmp/perf-profile/heap-electron-playing.heapsnapshot")

    if (hostPid) await $`heap ${hostPid} -s > ${path.join(out, "heap-audio-host-playing.txt")}`.nothrow().quiet()
    await $`ps -axo pid=,rss=,%cpu=,command=`.nothrow().quiet()
    cdp.close(); browser.close()
  } finally {
    await launched.kill()
  }
}

await mkdir(out, { recursive: true })

const startups = []

for (let index = 0; index < startupRuns; index += 1) startups.push(await startupRun(index))

if (startups.length > 0) await save("startup.json", startups)

await fullRun()
