import { For, Match, Show, Switch } from 'solid-js'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import {
  CLOUD_MOVE_PHASE_COUNT,
  cloudMovePhaseLabel,
  describeCloudMoveBlocker,
  formatUploadSize,
  type CloudMoveMenuModel,
} from '~/lib/cloud-move/view'

export default function CloudMoveDialog(props: { cloudMove: CloudMoveMenuModel }) {
  const move = () => props.cloudMove

  return (
    <Dialog open={move().dialogOpen} onOpenChange={(open) => { if (!open) move().onClose() }}>
      <DialogContent class="border border-border bg-app-surface text-foreground">
        <DialogHeader>
          <DialogTitle>Move to cloud</DialogTitle>
          <DialogDescription>
            A copy is uploaded to your cloud, where it can be shared, and your local project stays on this device.
          </DialogDescription>
        </DialogHeader>
        <Switch>
          <Match when={move().status === 'moved'}>
            <p class="text-sm">Moved to cloud. This local copy is no longer backed up. Open the cloud project to keep working.</p>
          </Match>
          <Match when={move().status === 'running'}>
            <div class="grid gap-2">
              <p class="text-sm">{cloudMovePhaseLabel(move().phase)}...</p>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={CLOUD_MOVE_PHASE_COUNT}
                aria-valuenow={move().phase + 1}
                class="h-1.5 w-full bg-border"
              >
                <div class="h-full bg-primary" style={{ width: `${((move().phase + 1) / CLOUD_MOVE_PHASE_COUNT) * 100}%` }} />
              </div>
              <p class="text-xs text-muted-foreground">This project is read-only until the move finishes.</p>
            </div>
          </Match>
          <Match when={true}>
            <Show when={move().summary} fallback={<Show when={!move().failure}><p class="text-sm text-muted-foreground">Reading the project...</p></Show>}>
              {(summary) => (
                <div class="grid gap-3 text-sm">
                  <Show when={summary().blockers.length > 0}>
                    <div>
                      <p class="font-medium">Fix these before moving:</p>
                      <ul class="mt-1 list-disc pl-5">
                        <For each={summary().blockers}>{(blocker) => <li>{describeCloudMoveBlocker(blocker)}</li>}</For>
                      </ul>
                    </div>
                  </Show>
                  <ul class="list-disc pl-5 text-muted-foreground">
                    <li>Samples are uploaded again (about {formatUploadSize(summary().uploadBytes)}), so they are stored twice until you delete this local project.</li>
                    <li>Undo history and desktop plug-ins do not move.</li>
                    <li>This project is read-only while the move runs.</li>
                  </ul>
                </div>
              )}
            </Show>
          </Match>
        </Switch>
        <Show when={move().failure}>
          {(failure) => (
            <div role="alert" class="text-sm text-destructive">
              <p>{failure().message}</p>
              <Show when={failure().sections.length > 0}>
                <p class="mt-1">Differs in: {failure().sections.join(', ')}.</p>
              </Show>
            </div>
          )}
        </Show>
        <DialogFooter>
          <Switch>
            <Match when={move().status === 'moved'}>
              <Button variant="outline" onClick={() => move().onClose()}>Close</Button>
              <Button onClick={() => move().onOpenCloudProject()}>Open cloud project</Button>
            </Match>
            <Match when={move().status === 'running'}>
              <Button disabled>Moving...</Button>
            </Match>
            <Match when={move().status === 'interrupted'}>
              <Button variant="outline" onClick={() => move().onCancel()}>Cancel move</Button>
              <Button onClick={() => move().onStart()}>{move().failure ? 'Retry' : 'Resume'}</Button>
            </Match>
            <Match when={true}>
              <Button variant="outline" onClick={() => move().onClose()}>Cancel</Button>
              <Button disabled={!move().canStart.enabled || !move().summary} onClick={() => move().onStart()}>Move to cloud</Button>
            </Match>
          </Switch>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
