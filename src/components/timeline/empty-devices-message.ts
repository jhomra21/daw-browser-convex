export const emptyDevicesMessage = (targetId: string) => targetId === "master"
  ? "No devices on the Master track. Drag an effect here from Effects."
  : "No devices on this track. Drag an instrument or effect here from the left panel.";
