// Product timing marks for the performance contract (tools/performance/contract). Off unless a harness sets
// globalThis.__dawBenchmarkMarks or the desktop app was launched with DAW_BENCHMARK_STARTUP_TRACE=1; then each mark is a
// performance.mark the harness reads back. With the flag off a call is one property read and records nothing.
export type PerfMarkName =
  | "daw:landing-ready"
  | "daw:project-open-start"
  | "daw:editor-interactive"
  | "daw:ready-to-play"

type PerfMarkHost = {
  enabled: () => boolean
  mark: (name: PerfMarkName) => void
}

declare global {
  var __dawBenchmarkMarks: boolean | undefined
}

export const createPerfMark = (host: PerfMarkHost) => (name: PerfMarkName) => {
  if (host.enabled()) host.mark(name)
}

export const perfMark = createPerfMark({
  enabled: () => globalThis.__dawBenchmarkMarks === true || globalThis.window?.dawDesktop?.benchmarkMarks === true,
  mark: (name) => { performance.mark(name) },
})
