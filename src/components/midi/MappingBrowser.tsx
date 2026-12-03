import { For, Show, type Component } from "solid-js";
import { getAutomationParameterDescriptor, type ProjectMidiMapping } from "@daw-browser/shared";
import { useMidiMapMode } from "~/context/midi-map-mode";
import { mappingSourceLabel } from "~/lib/midi/midi-mapping-edit";
import { cn } from "~/lib/utils";

type RangeInputProps = {
  name: string;
  mapping: ProjectMidiMapping;
  endpoint: "outputMin" | "outputMax";
  disabled: boolean;
};

// Live's Mapping Browser: it replaces the browser while MIDI Map Mode is on and lists every mapping of the project.
// Min above Max inverts the control. Several sources on one parameter, or one source on several, are all listed.
export const MappingBrowser: Component<{ widthPx: number }> = (props) => {
  const mapMode = useMidiMapMode();

  const RangeInput: Component<RangeInputProps> = (inputProps) => (
    <input
      type="number"
      step="any"
      aria-label={`${inputProps.endpoint === "outputMin" ? "Minimum" : "Maximum"} of ${inputProps.name}`}
      class="h-6 w-16 border border-border bg-transparent px-1 text-right text-xs tabular-nums text-foreground outline-none focus:bg-app-surface/60 disabled:opacity-50"
      disabled={inputProps.disabled}
      value={inputProps.mapping[inputProps.endpoint]}
      onChange={(event) => {
        const value = event.currentTarget.valueAsNumber;

        const range = inputProps.endpoint === "outputMin"
          ? { outputMin: value, outputMax: inputProps.mapping.outputMax }
          : { outputMin: inputProps.mapping.outputMin, outputMax: value };

        void (Number.isFinite(value) ? mapMode.setRange(inputProps.mapping, range) : mapMode.refresh());
      }}
    />
  );

  return (
    <aside
      class="relative flex h-full shrink-0 flex-col border-r border-border bg-background text-foreground"
      data-midi-mapping-browser="1"
      style={{ width: `${Math.max(props.widthPx, 360)}px` }}
    >
      <div class="border-b border-border p-2">
        <div class="text-xs font-semibold">Mapping Browser</div>
        <Show
          when={mapMode.selected()}
          fallback={<div class="mt-1 text-xs text-muted-foreground">Click a highlighted control, then move or press a MIDI control to map it.</div>}
        >
          {(target) => (
            <div class="mt-1 text-xs text-cyan-300" role="status">
              Move or press a MIDI control to map {getAutomationParameterDescriptor(target().parameterId)?.label ?? target().parameterId}.
            </div>
          )}
        </Show>
        <Show when={mapMode.error()}>
          {(message) => <div class="mt-1 text-xs text-red-400" role="alert">{message()}</div>}
        </Show>
      </div>

      <div class="grid grid-cols-[minmax(0,1fr)_4rem_4rem_1.5rem] gap-2 border-b border-border px-2 py-1 text-[10px] uppercase tracking-wide text-muted-foreground">
        <span>Source · Path · Name</span>
        <span class="text-right">Min</span>
        <span class="text-right">Max</span>
        <span />
      </div>

      <ul class="min-h-0 flex-1 overflow-y-auto" aria-label="MIDI mappings">
        <For each={mapMode.rows()} fallback={<li class="p-3 text-xs text-muted-foreground">No MIDI mappings yet.</li>}>
          {(row) => (
            <li
              data-mapping-id={row.mapping.id}
              data-unresolved={row.resolved ? undefined : ""}
              class={cn("grid grid-cols-[minmax(0,1fr)_4rem_4rem_1.5rem] items-center gap-2 border-b border-border/60 px-2 py-1.5 text-xs", !row.resolved && "opacity-70")}
            >
              <div class="min-w-0">
                <div class="truncate font-medium text-cyan-300">{mappingSourceLabel(row.mapping.source)}</div>
                <div class="truncate text-muted-foreground">{row.path}</div>
                <div class="truncate">
                  {row.name}
                  <Show when={!row.resolved}><span class="ml-1 text-amber-300">Unresolved</span></Show>
                </div>
              </div>
              <RangeInput
                name={row.name}
                mapping={row.mapping}
                endpoint="outputMin"
                disabled={!row.resolved}
              />
              <RangeInput
                name={row.name}
                mapping={row.mapping}
                endpoint="outputMax"
                disabled={!row.resolved}
              />
              <button
                type="button"
                aria-label={`Remove mapping of ${row.name}`}
                class="text-muted-foreground hover:text-foreground"
                onClick={() => void mapMode.remove(row.mapping)}
              >
                ×
              </button>
            </li>
          )}
        </For>
      </ul>
    </aside>
  );
};
