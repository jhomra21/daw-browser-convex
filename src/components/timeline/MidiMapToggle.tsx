import type { Component } from "solid-js";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { useMidiMapMode } from "~/context/midi-map-mode";
import { cn } from "~/lib/utils";
import { nativeMenuTriggerClass } from "./toolbar-context";

// The MIDI switch of Live's control bar: Map Mode on shows the assignable controls and the Mapping Browser.
export const MidiMapToggle: Component = () => {
  const mapMode = useMidiMapMode();
  const title = () => mapMode.active() ? "Leave MIDI Map Mode (Esc)" : "MIDI Map Mode (Cmd/Ctrl+M)";

  return (
    <Tooltip>
      <TooltipTrigger
        as={Button}
        variant="ghost"
        size="sm"
        onClick={mapMode.toggle}
        aria-pressed={mapMode.active() ? "true" : "false"}
        aria-label="MIDI Map Mode"
        class={cn(
          nativeMenuTriggerClass,
          "h-7 px-2 text-xs font-semibold",
          mapMode.active() && "border-cyan-400/60 bg-cyan-500/20 text-cyan-200",
        )}
      >
        MIDI
      </TooltipTrigger>
      <TooltipContent>{title()}</TooltipContent>
    </Tooltip>
  );
};
