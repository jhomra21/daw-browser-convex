import { createEffect, createSignal, Show } from 'solid-js'

import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { TextField, TextFieldInput, TextFieldLabel } from '~/components/ui/text-field'
import type { ProjectDialogProject } from './project-rename-dialog'

type ProjectDeleteDialogProps = {
  open: boolean
  project: ProjectDialogProject | null
  busy: boolean
  error?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (project: ProjectDialogProject) => void
}

export default function ProjectDeleteDialog(props: ProjectDeleteDialogProps) {
  const [confirmation, setConfirmation] = createSignal('')

  createEffect(
    () => {
      void props.project?.id

      return props.open
    },
    (open) => {
      if (!open) setConfirmation('')
    },
  )

  const confirmDelete = () => {
    const project = props.project

    if (!project || confirmation() !== project.name) return
    props.onConfirm(project)
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent class="border border-border bg-app-surface text-foreground">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            confirmDelete()
          }}
        >
          <DialogHeader>
            <DialogTitle>Delete project?</DialogTitle>
            <DialogDescription>
              <Show when={props.project}>
                {(project) => (
                  <>
                    Type <span class="break-all font-medium text-foreground">{project().name}</span> to permanently delete this project.
                  </>
                )}
              </Show>
            </DialogDescription>
          </DialogHeader>
          <TextField class="mt-4">
            <TextFieldLabel>Project name</TextFieldLabel>
            <TextFieldInput value={confirmation()} onInput={(event) => setConfirmation(event.currentTarget.value)} />
          </TextField>
          {props.error && <div class="mt-3 text-sm text-destructive" role="alert">{props.error}</div>}
          <DialogFooter class="mt-6">
            <Button variant="outline" type="button" onClick={() => props.onOpenChange(false)} disabled={props.busy}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              type="submit"
              disabled={props.busy || confirmation() !== props.project?.name}
            >
              Delete
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
