import { createEffect, createSignal } from 'solid-js'
import { RadioGroup } from '@kobalte/core/radio-group'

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

type ProjectKind = 'local' | 'cloud'

type NewProjectDialogProps = {
  open: boolean
  nextName: string
  busy: boolean
  error?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (kind: ProjectKind, name: string) => void
}

export default function NewProjectDialog(props: NewProjectDialogProps) {
  const [name, setName] = createSignal('')
  const [kind, setKind] = createSignal<ProjectKind>('local')

  // Only opening resets the fields: a project list that refreshes while the dialog is open must not replace a typed name.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return
      setName(props.nextName)
      setKind('local')
    },
  )

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent class="border border-border bg-app-surface text-foreground">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            props.onConfirm(kind(), name().trim())
          }}
        >
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>Choose where to keep this project.</DialogDescription>
          </DialogHeader>
          <TextField class="mt-4" value={name()} onChange={setName}>
            <TextFieldLabel>Project name</TextFieldLabel>
            <TextFieldInput />
          </TextField>
          <RadioGroup
            class="mt-4 grid gap-2"
            value={kind()}
            onChange={(value) => {
              if (value === 'local' || value === 'cloud') setKind(value)
            }}
            aria-label="Project storage"
          >
            <RadioGroup.Item as="label" value="local" class="flex cursor-pointer items-start gap-3 border border-border p-3 data-[checked]:border-primary">
              <RadioGroup.ItemInput />
              <RadioGroup.ItemControl class="mt-0.5 size-4 rounded-full border border-border data-[checked]:border-primary">
                <RadioGroup.ItemIndicator class="m-1 block size-2 rounded-full bg-primary" />
              </RadioGroup.ItemControl>
              <span>
                <RadioGroup.ItemLabel as="span" class="block text-sm font-medium">Local</RadioGroup.ItemLabel>
                <RadioGroup.ItemDescription as="span" class="block text-xs text-muted-foreground">This device only</RadioGroup.ItemDescription>
              </span>
            </RadioGroup.Item>
            <RadioGroup.Item as="label" value="cloud" class="flex cursor-pointer items-start gap-3 border border-border p-3 data-[checked]:border-primary">
              <RadioGroup.ItemInput />
              <RadioGroup.ItemControl class="mt-0.5 size-4 rounded-full border border-border data-[checked]:border-primary">
                <RadioGroup.ItemIndicator class="m-1 block size-2 rounded-full bg-primary" />
              </RadioGroup.ItemControl>
              <span>
                <RadioGroup.ItemLabel as="span" class="block text-sm font-medium">Cloud</RadioGroup.ItemLabel>
                <RadioGroup.ItemDescription as="span" class="block text-xs text-muted-foreground">Can be shared</RadioGroup.ItemDescription>
              </span>
            </RadioGroup.Item>
          </RadioGroup>
          {props.error && <div class="mt-3 text-sm text-destructive" role="alert">{props.error}</div>}
          <DialogFooter class="mt-6">
            <Button variant="outline" type="button" onClick={() => props.onOpenChange(false)} disabled={props.busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={props.busy || !name().trim()}>
              Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
