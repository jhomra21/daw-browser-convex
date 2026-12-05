import { For, type Component } from "solid-js";
import type { TimeSignature } from "@daw-browser/timeline-core/types";
import { useSteppedValueControl } from "~/hooks/useSteppedValueControl";
import { useTypedValueDraft } from "~/hooks/typed-value-draft";
import {
  arrangementPositionFields,
  parsePositionDraft,
  positionFieldMaximum,
  timeAfterFieldChange,
  type PositionField,
} from "~/lib/arrangement-position";

const fieldLabels: Record<PositionField, string> = {
  bar: "bars",
  beat: "beats",
  sixteenth: "sixteenths",
};

// A digit field: drag, arrow keys and typed digits (Enter commits, Escape or blur discards) all locate the playhead.
const PositionFieldControl: Component<{
  field: PositionField;
  playheadSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  onLocate: (sec: number) => void;
}> = (props) => {
  const value = () => arrangementPositionFields(props.playheadSec, props.bpm, props.timeSignature)[props.field];

  const control = useSteppedValueControl({
    value,
    min: () => 1,
    max: () => positionFieldMaximum(props.field, props.timeSignature),
    step: () => 1,
    disabled: () => false,
    onValueChange: (next) => props.onLocate(timeAfterFieldChange(props.playheadSec, props.bpm, props.field, next, props.timeSignature)),
    // 0.25 value per pixel dragged up: about four pixels per step.
    valueFromDrag: ({ startValue, startPosition, currentPosition, fine }) =>
      startValue + (startPosition.y - currentPosition.y) * (fine ? 0.05 : 0.25),
  });

  const typedValue = useTypedValueDraft({
    parse: parsePositionDraft,
    onCommit: control.commitValue,
  });

  return (
    <span
      role="spinbutton"
      tabindex="0"
      aria-label={`Arrangement position ${fieldLabels[props.field]}`}
      aria-valuenow={value()}
      aria-valuemin={1}
      aria-valuemax={positionFieldMaximum(props.field, props.timeSignature)}
      class="min-w-[1.25ch] cursor-ns-resize px-0.5 text-center tabular-nums text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
      onPointerDown={(event) => {
        event.currentTarget.focus();
        control.onPointerDown(event);
      }}
      onKeyDown={(event) => {
        if (!typedValue.onKeyDown(event)) control.handleKeyDown(event);
      }}
      onKeyUp={control.handleKeyUp}
      onBlur={() => {
        typedValue.onBlur();
        control.handleBlur();
      }}
    >
      {typedValue.draft() ?? control.visualValue()}
    </span>
  );
};

const fields: PositionField[] = ["bar", "beat", "sixteenth"];

// Ableton's Arrangement Position: bars.beats.sixteenths fields left of the transport buttons.
const ArrangementPosition: Component<{
  playheadSec: number;
  bpm: number;
  timeSignature: TimeSignature;
  onLocate: (sec: number) => void;
}> = (props) => (
  <div role="group" aria-label="Arrangement position" class="flex items-center border border-border bg-timeline-surface px-1 py-1 text-xs text-muted-foreground">
    <For each={fields}>
      {(field, index) => (
        <>
          {index() > 0 && <span aria-hidden="true">.</span>}
          <PositionFieldControl
            field={field}
            playheadSec={props.playheadSec}
            bpm={props.bpm}
            timeSignature={props.timeSignature}
            onLocate={props.onLocate}
          />
        </>
      )}
    </For>
  </div>
);

export default ArrangementPosition;
