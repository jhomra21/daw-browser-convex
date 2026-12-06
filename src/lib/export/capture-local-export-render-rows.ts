import { normalizeLocalAutomationEnvelopes } from "~/lib/local-automation"
import { currentLocalEffectRows, type LocalEffectRow } from "~/lib/local-effects"
import { openLocalProjectDb } from "~/lib/local-project-db"
import { AUTOMATION_ROW_KIND, EFFECT_ROW_KIND } from "~/lib/local-project-rows"
import { effectParamsByInstanceId, type JsonValue } from "@daw-browser/shared"
import { DEFAULT_BPM } from "@daw-browser/timeline-core/project-defaults"
import { z } from "zod"

type LocalExportRenderRowsSnapshot = {
  effects: LocalEffectRow<JsonValue>[]
  automationEnvelopes: ReturnType<typeof normalizeLocalAutomationEnvelopes>
  bpm: number
}

export const captureLocalExportRenderRowsSnapshot = async (
  projectId: string,
): Promise<LocalExportRenderRowsSnapshot> => {
  const db = await openLocalProjectDb(projectId)
  const tx = db.transaction(["entities", "projectState"], "readonly")
  const index = tx.objectStore("entities").index("by-kind")

  const [effectRows, automationRows, bpmRow] = await Promise.all([
    index.getAll(EFFECT_ROW_KIND),
    index.getAll(AUTOMATION_ROW_KIND),
    tx.objectStore("projectState").get("bpm"),
  ])

  await tx.done
  const storedBpm = z.number().finite().safeParse(bpmRow?.value)
  const bpm = storedBpm.success ? storedBpm.data : DEFAULT_BPM

  const effects = currentLocalEffectRows(effectRows)

  return {
    effects,
    automationEnvelopes: normalizeLocalAutomationEnvelopes(automationRows.map((row) => row.value), effectParamsByInstanceId(effects)),
    bpm,
  }
}
