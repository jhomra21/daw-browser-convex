import { Show } from 'solid-js'
import { Button } from '~/components/ui/button'
import { cloudMovePhaseLabel, type CloudMoveMenuModel } from '~/lib/cloud-move/view'

/** Shown for a local project whose move is running or was interrupted (a closed tab, a lost connection). The dialog covers the rest. */
export default function CloudMoveBanner(props: { cloudMove: CloudMoveMenuModel }) {
  return (
    <Show when={!props.cloudMove.dialogOpen && (props.cloudMove.status === 'interrupted' || props.cloudMove.status === 'running')}>
      <div role="status" class="flex items-center gap-3 border border-border bg-app-surface px-3 py-2 text-sm text-foreground">
        <Show
          when={props.cloudMove.status === 'interrupted'}
          fallback={<span>Moving to cloud: {cloudMovePhaseLabel(props.cloudMove.phase)}...</span>}
        >
          <span>Move to cloud was interrupted. This project is read-only until it finishes or is cancelled.</span>
          <Button size="sm" onClick={() => props.cloudMove.onStart()}>Resume</Button>
          <Button size="sm" variant="outline" onClick={() => props.cloudMove.onCancel()}>Cancel</Button>
        </Show>
        <Show when={props.cloudMove.failure}>{(failure) => <span class="text-destructive">{failure().message}</span>}</Show>
      </div>
    </Show>
  )
}
