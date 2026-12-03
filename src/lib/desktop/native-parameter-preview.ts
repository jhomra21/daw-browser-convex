import type { AudioCoreGraphSnapshot } from "@daw-browser/audio-core-contract"
import type { LiveProcessorControlRequest, LiveProcessorControlResult } from "~/lib/live-processor-control"
import type { createNativeParameterEvents } from "./native-parameter-events"

type NativeParameterPreviewHost = {
  state: () => { prepared: boolean; graph: AudioCoreGraphSnapshot | undefined; transportEpoch: number }
  epochApplied: (epoch: number) => boolean
  nextSequence: () => number
  queue: ReturnType<typeof createNativeParameterEvents>
}

// A controller's move of one parameter: the newest value goes to native on the live parameter lane, with no edit identity.
// It is no registry edit and takes no part in a gesture: the value the controller settles on is saved by the project, and
// the row that save writes is the edit that follows it. A session still to apply its transport epoch would drop the batch.
export const createNativeParameterPreview = (host: NativeParameterPreviewHost) => async (request: LiveProcessorControlRequest): Promise<LiveProcessorControlResult> => {
  const { prepared, graph, transportEpoch } = host.state()

  if (!prepared || !graph) return { accepted: false, reason: "unprepared" }

  if (!host.epochApplied(transportEpoch)) return { accepted: false, reason: "stale" }

  const sequence = host.nextSequence()
  const result = await host.queue({ ...request, revision: graph.revision, epoch: transportEpoch, sequence })

  if (result.ok) return { accepted: true, sequence }

  if (result.kind === "not-sent") return { accepted: false, reason: result.reason }

  return { accepted: false, reason: "bridge-error", error: result.error }
}
