#!/usr/bin/env bun
// Web baseline: bundle size, cold load, process memory and 60 s playback CPU for the 30-track fixture.
// Usage: bun tools/performance/baseline/measure-web.ts --out <absolute path> [--runs 3] [--play-seconds 60]
import { readdir, readFile, rm, stat } from "node:fs/promises"
import { gzipSync } from "node:zlib"
import path from "node:path"
import { $ } from "bun"
import { z } from "zod"
import { browserCommand, buildBrowserRuntime, waitForBrowserValue, withProductionBrowserServer } from "../browser-harness"
import { thirtyTrackArchiveName } from "../30-track/spec"
import { cpuSeconds, median, ownedTree, summarize, type ProcessRow } from "./stats"

const root = path.resolve(import.meta.dir, "../../..")
const argumentValue = (name: string, fallback: string) => Bun.argv[Bun.argv.indexOf(name) + 1] ?? fallback
const out = argumentValue("--out", "")
const runs = Number(argumentValue("--runs", "3"))
const playSeconds = Number(argumentValue("--play-seconds", "60"))

if (!path.isAbsolute(out)) throw new Error("--out must be an absolute path.")

const bundleSizes = async () => {
  const assets = path.join(root, "dist/client/assets")
  const index = await Bun.file(path.join(root, "dist/client/index.html")).text()
  const mainFile = path.basename(/<script type="module"[^>]+src="[^"]*\/([^"/]+\.js)"/.exec(index)?.[1] ?? "")
  const files = (await readdir(assets)).filter((name) => name.endsWith(".js"))

  const sized = await Promise.all(files.map(async (name) => {
    const bytes = await readFile(path.join(assets, name))

    return { name, raw: bytes.byteLength, gzip: gzipSync(bytes).byteLength }
  }))

  const sum = (key: "raw" | "gzip", list: typeof sized) => list.reduce((total, file) => total + file[key], 0)
  const main = sized.find((file) => file.name === mainFile)

  return {
    mainChunk: main ?? null,
    jsFileCount: sized.length,
    totalRaw: sum("raw", sized),
    totalGzip: sum("gzip", sized),
    largest: sized.toSorted((a, b) => b.raw - a.raw).slice(0, 5),
  }
}

const readRows = async (): Promise<ProcessRow[]> => {
  const output = await $`ps -axo pid=,ppid=,rss=,time=,command=`.text()

  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)

    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpuSeconds: cpuSeconds(match[4] ?? ""), command: match[5] ?? "" }] : []
  })
}

const browserRows = async (knownRoots: ReadonlySet<number>) => {
  const rows = await readRows()
  const rootRow = rows.find((row) => row.command.includes("chrome-headless-shell") && !row.command.includes("--type=") && !knownRoots.has(row.pid))

  return { rootPid: rootRow?.pid ?? null, tree: rootRow ? ownedTree(rows, rootRow.pid) : [] }
}

const heapSchema = z.object({ used: z.number(), total: z.number() })
const audioSchema = z.array(z.object({ state: z.string(), sampleRate: z.number(), baseLatency: z.number(), currentTime: z.number(), playout: z.unknown() }))

// agent-browser may return JSON nested more than once; decode each string layer until the value is not a string.
const jsonLayers: z.ZodType<unknown> = z.lazy(() => z.union([z.string().transform((text) => jsonLayers.parse(JSON.parse(text))), z.unknown()]))

const evalJson = async <Schema extends z.ZodType>(session: string, expression: string, schema: Schema): Promise<z.infer<Schema>> => {
  const value = jsonLayers.parse(await browserCommand(session, ["eval", expression]))

  return schema.parse(value)
}

const evalNumber = async (session: string, expression: string) => Number(await browserCommand(session, ["eval", expression]))

const runOnce = async (archivePath: string, runtimePath: string) => {
  const session = `daw-baseline-web-${crypto.randomUUID()}`
  const before = new Set((await readRows()).filter((row) => row.command.includes("chrome-headless-shell") && !row.command.includes("--type=")).map((row) => row.pid))

  return withProductionBrowserServer(path.join(root, "dist/client"), runtimePath, async (server) => {
    try {
      await browserCommand(session, ["set", "viewport", "1440", "900"])
      await browserCommand(session, ["open", server.url.toString()])
      await waitForBrowserValue(session, "window.__thirtyTrackBenchmark", 30_000)
      await waitForBrowserValue(session, "[...document.querySelectorAll('button')].some((e)=>e.textContent?.trim()==='New project') ? true : null", 30_000)
      const landingMs = await evalNumber(session, "performance.now()")
      await browserCommand(session, ["eval", "[...document.querySelectorAll('button')].find((e)=>e.textContent?.trim()==='New project').click()"])
      await waitForBrowserValue(session, "location.search.includes('projectId=') && document.querySelector('[data-timeline-ruler=\"1\"]') !== null ? true : null", 60_000)
      const editorMs = await evalNumber(session, "performance.now()")
      await waitForBrowserValue(session, "window.__thirtyTrackBenchmark.state().saveStatus", 30_000)
      const starterUrl = await browserCommand(session, ["get", "url"])

      await browserCommand(session, ["upload", "input[accept='.dawproject,application/vnd.dawproject,application/zip']", archivePath])
      await browserCommand(session, ["wait", "--url", "**projectId=**", "--timeout", "60000"])
      await waitForBrowserValue(session, `(()=>{const id=new URL(location.href).searchParams.get('projectId');return id && id!==${JSON.stringify(new URL(starterUrl).searchParams.get("projectId"))} && document.querySelectorAll('[aria-label^="Select track "]').length===31 && document.querySelectorAll('[title$=" Clip"]').length===31 ? true : null})()`, 90_000)

      const afterOpen = await browserRows(before)
      const heapAfterOpen = await evalJson(session, "JSON.stringify({used:performance.memory.usedJSHeapSize,total:performance.memory.totalJSHeapSize})", heapSchema)

      await browserCommand(session, ["find", "role", "button", "click", "--name", "Play"])
      await waitForBrowserValue(session, "document.querySelector(\"button[aria-label='Pause']\") !== null ? true : null", 30_000)
      const playStart = await browserRows(before)
      const audioStart = await evalJson(session, "JSON.stringify(window.__baselineAudio())", audioSchema)
      const startedAt = performance.now()

      // Single fixed measurement window; CPU is the cputime delta across it, not a sampled loop.
      await Bun.sleep(playSeconds * 1000)

      const windowSeconds = (performance.now() - startedAt) / 1000
      const playEnd = await browserRows(before)
      const heapPlaying = await evalJson(session, "JSON.stringify({used:performance.memory.usedJSHeapSize,total:performance.memory.totalJSHeapSize})", heapSchema)
      const audio = await evalJson(session, "JSON.stringify(window.__baselineAudio())", audioSchema)
      const stillPlaying = await browserCommand(session, ["eval", "document.querySelector(\"button[aria-label='Pause']\") !== null"])

      return { landingMs, editorMs, heapAfterOpen, heapPlaying, audioStart, audio, stillPlaying, windowSeconds, afterOpen: summarize(afterOpen.tree), playing: summarize(playEnd.tree, playStart.tree, windowSeconds) }
    } finally {
      await browserCommand(session, ["close"]).catch(() => undefined)
    }
  })
}

const main = async () => {
  await $`bun run build`.quiet()
  const bundle = await bundleSizes()
  const archivePath = path.join(root, "tools/performance/fixtures", thirtyTrackArchiveName)
  await stat(archivePath)
  const results: Awaited<ReturnType<typeof runOnce>>[] = []

  for (let index = 0; index < runs; index += 1) {
    const runtimePath = await buildBrowserRuntime({ entrypoint: path.join(import.meta.dir, "web-runtime.ts"), name: "30-track-probe" })
    process.env.AGENT_BROWSER_ARGS = "--enable-precise-memory-info"

    try {
      results.push(await runOnce(archivePath, runtimePath))
    } finally {
      await rm(path.dirname(runtimePath), { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const medianOf = (pick: (run: (typeof results)[number]) => number) => median(results.map(pick))

  const aggregate = {
    landingMs: medianOf((run) => run.landingMs),
    editorMs: medianOf((run) => run.editorMs),
    jsHeapUsedAfterOpenBytes: medianOf((run) => run.heapAfterOpen.used),
    jsHeapUsedPlayingBytes: medianOf((run) => run.heapPlaying.used),
    totalRssAfterOpenMb: medianOf((run) => run.afterOpen.totalRssMb),
    totalRssPlayingMb: medianOf((run) => run.playing.totalRssMb),
    rendererCpuPercentPlaying: medianOf((run) => run.playing.byType.renderer?.cpuPercent ?? Number.NaN),
    totalCpuPercentPlaying: medianOf((run) => run.playing.totalCpuPercent),
  }

  await Bun.write(out, JSON.stringify({ measuredAt: new Date().toISOString(), runs, playSeconds, bundle, aggregate, results }, null, 2))
  console.log(JSON.stringify({ bundle: { main: bundle.mainChunk, totalRaw: bundle.totalRaw, totalGzip: bundle.totalGzip }, aggregate }, null, 2))
}

await main()
