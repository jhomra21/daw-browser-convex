import { processorRegistry } from "@daw-browser/audio-core-contract/generated";
import type { EffectParamsCommitPayload, EffectType } from "~/lib/undo/types";
import type { LiveProcessorEditIdentity } from "~/lib/live-processor-control";

// A renderer-local discriminator that keeps a synth target distinct from the built-in processor kinds. Native synths
// are instrument nodes, dispatched by instrument events; a synth is identified everywhere by its instanceId.
export const SYNTH_KIND_ID = 18;

// Sampler and Granular targets carry the kinds their publication joins already use (see sampledKindId).
export const instrumentKindId = (kind: string | undefined): number | undefined => (
  kind === "synth" ? SYNTH_KIND_ID : kind === "sampler" ? 19 : kind === "granular" ? 20 : undefined
);

export const isInstrumentKindId = (kindId: number) => kindId >= SYNTH_KIND_ID && kindId <= 20;

// What the parameter mapper reads of an edit: the effect and its two contents, never where the effect lives.
export type EffectChange<Effect extends EffectType = EffectType> = {
  [E in Effect]: Pick<EffectParamsCommitPayload<E>, "effect" | "from" | "to">;
}[Effect];

// Dispatches can explicitly re-send touched fields even when from/to are equal.
export type NativeBuiltInParameterPayload = EffectParamsCommitPayload & {
  parameterIds?: ReadonlySet<string>;
  edit?: LiveProcessorEditIdentity;
};

const processorKindIdsByName = new Map(processorRegistry.map((processor) => [processor.name, processor.id]));

export const processorEditKindId = (effect: string): number | undefined => {
  const kind = effect.replace(/^master-/, "");

  return kind === "instrument" ? SYNTH_KIND_ID : processorKindIdsByName.get(kind);
};
