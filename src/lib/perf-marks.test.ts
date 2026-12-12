import { expect, test } from "bun:test"
import { createPerfMark } from "./perf-marks"

test("records nothing and never touches the performance timeline while the benchmark flag is off", () => {
  const marked: string[] = []
  const perfMark = createPerfMark({ enabled: () => false, mark: (name) => marked.push(name) })

  perfMark("daw:project-open-start")
  perfMark("daw:ready-to-play")
  expect(marked).toEqual([])
})

test("records each named mark while the flag is on", () => {
  const marked: string[] = []
  const perfMark = createPerfMark({ enabled: () => true, mark: (name) => marked.push(name) })

  perfMark("daw:project-open-start")
  perfMark("daw:ready-to-play")
  expect(marked).toEqual(["daw:project-open-start", "daw:ready-to-play"])
})

test("reads the flag at every call so a harness can switch it on after the module loads", () => {
  const marked: string[] = []
  let on = false
  const perfMark = createPerfMark({ enabled: () => on, mark: (name) => marked.push(name) })

  perfMark("daw:landing-ready")
  on = true
  perfMark("daw:editor-interactive")
  expect(marked).toEqual(["daw:editor-interactive"])
})
