import type { Accessor } from "solid-js";

export type TempoFieldController = {
  bpm: number;
  tempoDraft: Accessor<string>;
  setTempoDraft: (value: string) => void;
  tempoEditing: Accessor<boolean>;
  setTempoEditing: (value: boolean) => void;
  commitTempo: () => void;
  beginTempoDrag: (event: PointerEvent) => void;
  updateTempoDrag: (event: PointerEvent) => void;
  endTempoDrag: (event: PointerEvent) => void;
};

export default function TempoField(props: { tempo: TempoFieldController }) {
  return (
    <label class="flex items-center gap-1 text-xs text-muted-foreground pr-1">
      <input
        type="text"
        value={props.tempo.tempoDraft()}
        size={Math.max(props.tempo.tempoDraft().length + 1, 2)}
        class="w-auto appearance-none border border-border bg-timeline-surface px-2 py-1 text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
        inputmode="numeric"
        pattern="[0-9]*"
        onFocus={(event) => {
          props.tempo.setTempoEditing(true);
          event.currentTarget.select();
        }}
        // The click's default action places the caret after focus selected the text.
        onClick={(event) => event.currentTarget.select()}
        onBlur={() => {
          if (props.tempo.tempoEditing()) {
            props.tempo.commitTempo();
          }

          props.tempo.setTempoEditing(false);
        }}
        onInput={(event) =>
          props.tempo.setTempoDraft(event.currentTarget.value)
        }
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            props.tempo.commitTempo();
            props.tempo.setTempoEditing(false);
            event.currentTarget.blur();
          } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "a") {
            event.preventDefault();
            event.currentTarget.select();
          } else if (event.key === "Escape") {
            event.preventDefault();
            props.tempo.setTempoDraft(String(props.tempo.bpm));
            props.tempo.setTempoEditing(false);
            event.currentTarget.blur();
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          props.tempo.beginTempoDrag(event);
        }}
        onPointerMove={(event) => props.tempo.updateTempoDrag(event)}
        onPointerUp={(event) => props.tempo.endTempoDrag(event)}
        onPointerCancel={(event) => props.tempo.endTempoDrag(event)}
      />
      <span class="text-xs text-muted-foreground">BPM</span>
    </label>
  );
}
