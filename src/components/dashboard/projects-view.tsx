import { createEffect, createMemo, createSignal, Errored, For, Loading, Show, type Accessor } from "solid-js";
import { isLocalId } from "@daw-browser/shared";
import { RadioGroup } from "@kobalte/core/radio-group";
import { Button } from "~/components/ui/button";
import ProjectDeleteDialog from "~/components/project-delete-dialog";
import ProjectRenameDialog, { type ProjectDialogProject } from "~/components/project-rename-dialog";
import NewProjectDialog from "~/components/dashboard/new-project-dialog";
import { ProjectSaveStatusBadge } from "~/components/project-save-status-badge";
import { useShareMenuController } from "~/hooks/useShareMenuController";
import { useProjectSaveStatus } from "~/hooks/useProjectSaveStatus";
import { useSharedOutboxFailure } from "~/hooks/useSharedOutboxFailure";
import { cn } from "~/lib/utils";
import { getNextUntitledProjectName } from "~/lib/project-naming";
import { projectKindLabel } from "~/lib/project-kind-label";
import CloudMoveBanner from "./cloud-move-banner";
import CloudMoveDialog from "./cloud-move-dialog";
import { useSessionQuery } from "~/lib/session";
import { createCloudProject, type ShareRole } from "~/lib/cloud-projects-api";
import { convexApi, useConvexQuery } from "~/lib/convex";
import {
  createLocalProject,
  deleteLocalProject,
  isLocalProjectCatalogOpenError,
  listLocalProjects,
  renameLocalProject,
  type LocalProjectEntry,
} from "~/lib/local-project-db";
import { flushLocalProjectPendingWrites } from "~/lib/local-project-pending-writes";
import type { DashboardTimelineModel } from "./types";
import { DashboardRow, DashboardScrollView, DashboardSection, EmptyDashboardState } from "./dashboard-shared";

const formatUpdatedAt = (value: number) => {
  if (!value) return "Never opened";

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
};

type LocalProjectsDashboardViewProps = {
  projects: Accessor<LocalProjectEntry[] | undefined>;
  reloadProjects: () => void;
  onOpenProject: (projectId: string) => void;
};

function LocalProjectsDashboardView(props: LocalProjectsDashboardViewProps) {
  const session = useSessionQuery();

  const cloudProjects = useConvexQuery(
    convexApi.projects.listMineDetailed,
    () => session.data?.user ? ({}) : null,
    () => ["my-projects", session.data?.user?.id],
  );

  const [busy, setBusy] = createSignal(false);
  const [operationError, setOperationError] = createSignal<string | null>(null);
  const [newProjectDialogOpen, setNewProjectDialogOpen] = createSignal(false);
  const [newProjectDialogName, setNewProjectDialogName] = createSignal("Untitled");
  const [renamingProject, setRenamingProject] = createSignal<LocalProjectEntry | null>(null);
  const [deletingProject, setDeletingProject] = createSignal<LocalProjectEntry | null>(null);

  const createProject = async (kind: "local" | "cloud", name: string) => {
    setOperationError(null);
    setBusy(true);

    try {
      if (kind === "cloud") {
        const projectId = crypto.randomUUID();
        await createCloudProject(projectId, name);
        props.onOpenProject(projectId);
      } else {
        const project = await createLocalProject(name);
        props.onOpenProject(project.id);
      }
    } catch {
      setOperationError(kind === "cloud" ? "This cloud project could not be created." : "This local project could not be created.");
    } finally {
      setBusy(false);
    }
  };

  const signedIn = () => Boolean(session.data?.user);
  // useSessionQuery sets retry: false, so an errored session never settles on its own. Treat it as signed out.
  const signedOut = () => session.data === null || session.isLoadingError;
  const nextName = () => getNextUntitledProjectName(props.projects() ?? []);

  const renameProject = async (project: ProjectDialogProject, name: string) => {
    setOperationError(null);
    setBusy(true);

    try {
      await renameLocalProject(project.id, name);
      setRenamingProject(null);
      props.reloadProjects();
    } catch {
      setOperationError("This local project could not be renamed.");
    } finally {
      setBusy(false);
    }
  };

  const removeProject = async (project: ProjectDialogProject) => {
    setOperationError(null);
    setBusy(true);

    try {
      await flushLocalProjectPendingWrites(project.id);
      await deleteLocalProject(project.id);
      setDeletingProject(null);
      props.reloadProjects();
    } catch {
      setOperationError("This local project could not be deleted.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div class="flex items-start justify-between gap-4 px-1">
        <div>
          <h2 class="text-2xl font-semibold tracking-tight text-foreground">Open a local project</h2>
          <p class="mt-2 text-sm text-muted-foreground">
            Create or reopen a browser-local project. Sign-in is not required for local work.
          </p>
        </div>
        <div class="text-right">
          <Button
            onClick={() => {
              if (signedIn()) {
                setNewProjectDialogName(nextName());
                setNewProjectDialogOpen(true);
              }
              else void createProject("local", nextName());
            }}
            disabled={busy() || session.isPending}
          >
            New project
          </Button>
          <Show when={signedOut()}>
            <p class="mt-2 text-xs text-muted-foreground">Sign in to create a cloud project</p>
          </Show>
        </div>
      </div>

      <Show when={!renamingProject() && !deletingProject() && operationError()}>
        {(message) => (
          <div class="border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200">
            {message()}
          </div>
        )}
      </Show>

      <div class="space-y-3">
        {/* Loading shows its fallback only on first load; a reload holds the previous list while the projects memo is pending. */}
        <Errored
          fallback={(error) => {
            const failure = error();

            return (
              <div class="border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200">
                {failure instanceof Error && isLocalProjectCatalogOpenError(failure) ? failure.message : "Local projects could not be loaded."}
                <Button variant="outline" size="sm" class="ml-2" onClick={() => props.reloadProjects()}>
                  Retry
                </Button>
              </div>
            );
          }}
        >
          <Loading
            fallback={
              <div class="border border-border bg-app-surface/80 p-4 text-sm text-muted-foreground">
                Loading local projects...
              </div>
            }
          >
          <Show
            when={props.projects()}
            fallback={
              <div class="border border-border bg-app-surface/80 p-4 text-sm text-muted-foreground">
                Loading local projects...
              </div>
            }
          >
            {(projectList) => (
              <Show
                when={projectList().length > 0}
                fallback={
                  <div class="border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                    No local projects yet.
                  </div>
                }
              >
                <For each={projectList()}>
                  {(project) => (
                    <article class="flex items-center justify-between gap-4 border border-border bg-app-surface/80 p-4">
                      <button
                        class="min-w-0 flex-1 text-left"
                        type="button"
                        onClick={() => props.onOpenProject(project.id)}
                        disabled={busy()}
                      >
                        <div class="truncate font-medium text-foreground" title={project.name}>{project.name}</div>
                        <div class="mt-1 text-xs text-muted-foreground">
                          Last opened {formatUpdatedAt(project.lastOpenedAt)}
                        </div>
                      </button>
                      <div class="flex shrink-0 gap-2">
                        <Button variant="outline" size="sm" onClick={() => setRenamingProject(project)} disabled={busy()}>
                          Rename
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setDeletingProject(project)} disabled={busy()}>
                          Delete
                        </Button>
                      </div>
                    </article>
                  )}
                </For>
              </Show>
            )}
          </Show>
          </Loading>
        </Errored>
      </div>

      <Show when={signedIn() && cloudProjects.status === "success"}>
        <DashboardSection title="Cloud projects">
          <Show
            when={cloudProjects.data && cloudProjects.data.length > 0}
            fallback={<div class="border border-dashed border-border p-6 text-center text-sm text-muted-foreground">No cloud projects yet.</div>}
          >
            <For each={cloudProjects.data}>
              {(project) => (
                <DashboardRow
                  label={<span class="block truncate" title={project.name || project.projectId}>{project.name || project.projectId}</span>}
                  action={
                    <Button size="sm" variant="ghost" onClick={() => props.onOpenProject(project.projectId)}>
                      Open
                    </Button>
                  }
                />
              )}
            </For>
          </Show>
        </DashboardSection>
      </Show>

      <ProjectRenameDialog
        open={Boolean(renamingProject())}
        project={renamingProject()}
        busy={busy()}
        error={operationError()}
        onOpenChange={(open) => { if (!open && !busy()) setRenamingProject(null); }}
        onConfirm={(project, name) => { void renameProject(project, name); }}
      />
      <ProjectDeleteDialog
        open={Boolean(deletingProject())}
        project={deletingProject()}
        busy={busy()}
        error={operationError()}
        onOpenChange={(open) => { if (!open && !busy()) setDeletingProject(null); }}
        onConfirm={(project) => { void removeProject(project); }}
      />
      <NewProjectDialog
        open={newProjectDialogOpen()}
        nextName={newProjectDialogName()}
        busy={busy()}
        error={operationError()}
        onOpenChange={setNewProjectDialogOpen}
        onConfirm={(kind, name) => { void createProject(kind, name); }}
      />
    </>
  );
}

type DashboardProjectsViewProps = {
  model?: DashboardTimelineModel;
  onOpenProject?: (projectId: string) => void;
};

function ShareRoleOption(props: { value: ShareRole; label: string }) {
  return (
    <RadioGroup.Item as="label" value={props.value} class="flex cursor-pointer items-center gap-2 text-xs text-foreground">
      <RadioGroup.ItemInput />
      <RadioGroup.ItemControl class="size-3.5 rounded-full border border-border data-[checked]:border-primary">
        <RadioGroup.ItemIndicator class="m-0.5 block size-2 rounded-full bg-primary" />
      </RadioGroup.ItemControl>
      <RadioGroup.ItemLabel as="span">{props.label}</RadioGroup.ItemLabel>
    </RadioGroup.Item>
  );
}

function DashboardProjectSettings(props: { model: DashboardTimelineModel }) {
  const [shareCopied, setShareCopied] = createSignal(false);
  // Viewing is the narrower grant, so a link copied without a choice cannot change the project.
  const [shareRole, setShareRole] = createSignal<ShareRole>("viewer");
  let loadedMembersProjectId = "";
  const projectMenu = () => props.model.projectMenu;

  const sharedOutboxFailure = useSharedOutboxFailure(() => ({
    projectId: projectMenu().currentProjectId,
    userId: projectMenu().currentUserId,
  }));

  const currentProject = () =>
    projectMenu().projects.find((project) => project.projectId === projectMenu().currentProjectId);

  const isCurrentProjectLocal = () => isLocalId("project", projectMenu().currentProjectId);
  const currentProjectMode = () => currentProject()?.mode;
  const isBackupProject = () => isCurrentProjectLocal() && (currentProjectMode() === "backup" || currentProjectMode() === undefined);
  const cloudMove = () => projectMenu().cloudMove;
  const moved = () => cloudMove()?.status === "moved";
  const moveBusy = () => cloudMove()?.status === "running" || cloudMove()?.status === "interrupted";

  const canShareCurrentProject = () =>
    !isCurrentProjectLocal() && projectMenu().canManageSharing;

  const hasSharedOutboxWork = () => Boolean(
    (projectMenu().sharedOutboxStatus?.pending ?? 0) + (projectMenu().sharedOutboxStatus?.failed ?? 0),
  );

  const currentSaveStatus = useProjectSaveStatus(() => ({
    projectId: projectMenu().currentProjectId,
    userId: projectMenu().currentUserId,
    mode: currentProjectMode(),
    sharedOutboxStatus: projectMenu().sharedOutboxStatus,
    cloudBackupStatus: projectMenu().cloudBackupStatus,
    saveFailed: projectMenu().saveFailed,
    sharedOutboxFailure: sharedOutboxFailure(),
  }));

  const shareMenu = useShareMenuController({
    projectId: () => projectMenu().currentProjectId,
    onShare: (role) => projectMenu().onShare?.(role),
  });

  const onShare = async () => {
    setShareCopied(false);
    await shareMenu.createShareUrl(shareRole());
    setShareCopied(await shareMenu.copy());
  };

  createEffect(
    () => {
      const projectId = projectMenu().currentProjectId;

      return canShareCurrentProject() ? projectId : "";
    },
    (membersProjectId) => {
      if (loadedMembersProjectId === membersProjectId) return;
      loadedMembersProjectId = membersProjectId;
      setShareCopied(false);
      shareMenu.reset();

      if (!membersProjectId) return;
      void shareMenu.loadMembers();
    },
  );

  return (
    <DashboardSection title="Project settings" description="Backup, sharing, storage, and sync controls for the current project.">
      <div class="px-1">
        <Show when={cloudMove()}>
          {(move) => (
            <>
              <div class="mb-3"><CloudMoveBanner cloudMove={move()} /></div>
              <CloudMoveDialog cloudMove={move()} />
            </>
          )}
        </Show>
        <div class="flex items-center justify-between gap-3">
          <div>
            <div class="text-xs uppercase tracking-wide text-muted-foreground">Save status</div>
            <div class="mt-1 text-sm font-medium text-foreground">{currentSaveStatus().label}</div>
          </div>
          <ProjectSaveStatusBadge
            class="shrink-0"
            label="compact"
            projectId={projectMenu().currentProjectId}
            userId={projectMenu().currentUserId}
            mode={currentProjectMode()}
            sharedOutboxStatus={projectMenu().sharedOutboxStatus}
            cloudBackupStatus={projectMenu().cloudBackupStatus}
            sharedOutboxFailure={sharedOutboxFailure()}
            saveFailed={projectMenu().saveFailed}
          />
        </div>
        <div class="mt-4 grid grid-cols-2 gap-2">
          <Button
            variant="secondary"
            size="sm"
            class="justify-center"
            disabled={!isCurrentProjectLocal() || !projectMenu().currentUserId || !projectMenu().onBackUpNow}
            onClick={() => void projectMenu().onBackUpNow?.()}
          >
            Back up now
          </Button>
          <Show when={isCurrentProjectLocal() && cloudMove()}>
            {(move) => (
              <Show
                when={moved()}
                fallback={
                  <Button
                    variant="secondary"
                    size="sm"
                    class="justify-center"
                    disabled={!move().canMove.enabled || moveBusy()}
                    onClick={() => void move().onMoveToCloud()}
                  >
                    Move to cloud
                  </Button>
                }
              >
                <Button variant="secondary" size="sm" class="justify-center" onClick={() => move().onOpenCloudProject()}>
                  Open cloud project
                </Button>
              </Show>
            )}
          </Show>
          <Show when={canShareCurrentProject()}>
            <RadioGroup
              class="col-span-2 flex items-center gap-4"
              aria-label="Share link permission"
              value={shareRole()}
              onChange={(role) => {
                setShareCopied(false);
                setShareRole(role === "editor" ? "editor" : "viewer");
              }}
            >
              <ShareRoleOption value="viewer" label="Can view" />
              <ShareRoleOption value="editor" label="Can edit" />
            </RadioGroup>
          </Show>
          <Button
            variant="secondary"
            size="sm"
            class={cn("col-span-2 justify-center", shareCopied() && "border-emerald-700 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-950/70")}
            disabled={!canShareCurrentProject() || !projectMenu().currentUserId || !projectMenu().onShare}
            onClick={() => void onShare()}
          >
            <Show when={shareCopied()} fallback="Copy share link">Copied</Show>
          </Button>
          <Show when={isCurrentProjectLocal()}>
            <p class="col-span-2 -mt-1 text-xs text-muted-foreground">Move to cloud to share this project</p>
          </Show>
          <Show when={isCurrentProjectLocal() && cloudMove()?.canMove.reason}>
            {(reason) => <p class="col-span-2 -mt-1 text-xs text-muted-foreground">{reason()}</p>}
          </Show>
          <Show when={isCurrentProjectLocal() && projectMenu().onChooseProjectFolder}>
            <Button
              variant="secondary"
              size="sm"
              class="col-span-2 justify-center"
              onClick={() => void projectMenu().onChooseProjectFolder?.()}
            >
              Choose storage folder
            </Button>
          </Show>
          <Show when={isBackupProject()}>
            <Button variant="secondary" size="sm" class="justify-center" disabled={!projectMenu().onRestoreCloudBackup} onClick={() => void projectMenu().onRestoreCloudBackup?.()}>
              Restore cloud backup
            </Button>
            <Button variant="secondary" size="sm" class="justify-center" disabled={!projectMenu().onDuplicateCloudBackup} onClick={() => void projectMenu().onDuplicateCloudBackup?.()}>
              Duplicate cloud backup
            </Button>
            <Button variant="secondary" size="sm" class="justify-center" disabled={!projectMenu().onDownloadForOffline} onClick={() => void projectMenu().onDownloadForOffline?.()}>
              Download for offline
            </Button>
            <Button variant="secondary" size="sm" class="justify-center" disabled={!projectMenu().onDisableBackup} onClick={() => void projectMenu().onDisableBackup?.()}>
              Disable backup
            </Button>
          </Show>
          <Show when={!isCurrentProjectLocal() && hasSharedOutboxWork()}>
            <Button variant="secondary" size="sm" class="col-span-2 justify-center" disabled={!projectMenu().onRetrySharedChanges} onClick={() => void projectMenu().onRetrySharedChanges?.()}>
              Retry shared changes
            </Button>
          </Show>
        </div>
        <Show when={canShareCurrentProject()}>
          <div class="mt-4 border-t border-border pt-3">
            <div class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Members</div>
            <Show when={!shareMenu.membersLoading()} fallback={<div class="text-xs text-muted-foreground">Loading members...</div>}>
              <Show when={shareMenu.members().length > 0} fallback={<div class="text-xs text-muted-foreground">No accepted members yet.</div>}>
                <div class="space-y-2">
                  <For each={shareMenu.members()}>
                    {(member) => (
                      <div class="flex items-center justify-between gap-3 border border-border bg-background/60 px-3 py-2">
                        <div class="min-w-0">
                          <div class="truncate text-xs text-foreground">{member.name ?? "Unknown member"}</div>
                          <div class="text-xs capitalize text-muted-foreground">{member.role}</div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          class="shrink-0 text-red-300 hover:bg-red-950/40 hover:text-red-200"
                          disabled={shareMenu.revokingMemberId() === member.userId}
                          onClick={() => void shareMenu.revokeMember(member.userId)}
                        >
                          {shareMenu.revokingMemberId() === member.userId ? "Removing..." : "Remove"}
                        </Button>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
            <Show when={shareMenu.shareError()}>
              <div class="mt-2 text-xs text-red-300">{shareMenu.shareError()}</div>
            </Show>
            <Show when={shareMenu.membersError()}>
              <div class="mt-2 text-xs text-red-300">{shareMenu.membersError()}</div>
            </Show>
          </div>
        </Show>
      </div>
    </DashboardSection>
  );
}

// The label of a listed project. Only the open project knows its move state: the list does not open every project's journal.
const projectKind = (menu: DashboardTimelineModel["projectMenu"], projectId: string) => {
  const project = menu.projects.find((candidate) => candidate.projectId === projectId);
  const status = projectId === menu.currentProjectId ? menu.cloudMove?.status : undefined;

  const move = status === "moved" ? "moved" : status === "running" || status === "interrupted" ? "moving" : undefined;

  const local = isLocalId("project", projectId);

  // Local entries always carry a mode; a `project:` row without one is the cloud backup shell of a project held on another device.
  return projectKindLabel({ local, cloudBackupOnly: local && project?.mode === undefined, mode: project?.mode, move }).label;
};

export function DashboardProjectsView(props: DashboardProjectsViewProps) {
  const session = useSessionQuery();
  const [localProjectsReloadToken, setLocalProjectsReloadToken] = createSignal(0);
  const [renamingProject, setRenamingProject] = createSignal<ProjectDialogProject | null>(null);
  const [deletingProject, setDeletingProject] = createSignal<ProjectDialogProject | null>(null);
  const [busyProjectId, setBusyProjectId] = createSignal<string | null>(null);
  const [cloudOperationError, setCloudOperationError] = createSignal<string | null>(null);
  const [newProjectDialogOpen, setNewProjectDialogOpen] = createSignal(false);
  const menu = () => props.model?.projectMenu;

  const localProjects = createMemo(() => {
    if (!props.onOpenProject || menu()) return undefined;
    localProjectsReloadToken();

    return listLocalProjects();
  });

  const current = () => menu()?.projects.find((project) => project.projectId === menu()?.currentProjectId);

  const localProjectsView = () => props.onOpenProject
    ? (
      <LocalProjectsDashboardView
        projects={localProjects}
        reloadProjects={() => setLocalProjectsReloadToken((currentToken) => currentToken + 1)}
        onOpenProject={props.onOpenProject}
      />
    )
    : <EmptyDashboardState title="No project context" message="Open a project to manage project state from the dashboard." />;

  const openDialogProject = (projectId: string, name: string): ProjectDialogProject => ({ id: projectId, name });

  const confirmRename = async (
    projectMenu: DashboardTimelineModel["projectMenu"],
    project: ProjectDialogProject,
    name: string,
  ) => {
    if (busyProjectId()) return;
    const nextName = name.trim();

    if (!nextName) {
      setRenamingProject(null);

      return;
    }

    setCloudOperationError(null);
    setBusyProjectId(project.id);

    try {
      const outcome = await projectMenu.onRenameProject(project.id, nextName);

      if (outcome?.status === "error") {
        setCloudOperationError("This project could not be renamed.");

        return;
      }

      setRenamingProject(null);
    } catch {
      setCloudOperationError("This project could not be renamed.");
    } finally {
      setBusyProjectId(null);
    }
  };

  const confirmDelete = async (
    projectMenu: DashboardTimelineModel["projectMenu"],
    project: ProjectDialogProject,
  ) => {
    if (busyProjectId()) return;
    setCloudOperationError(null);
    setBusyProjectId(project.id);

    try {
      const outcome = await projectMenu.onDeleteProject(project.id);

      if (outcome?.status === "error") {
        setCloudOperationError("This project could not be deleted.");

        return;
      }

      setDeletingProject(null);
    } catch {
      setCloudOperationError("This project could not be deleted.");
    } finally {
      setBusyProjectId(null);
    }
  };

  const createProject = async (
    projectMenu: DashboardTimelineModel["projectMenu"],
    kind: "local" | "cloud",
    name: string,
  ) => {
    if (busyProjectId()) return;
    setCloudOperationError(null);
    setBusyProjectId("create");

    try {
      const outcome = await projectMenu.onCreateProject({ kind, name });

      if (outcome?.status === "error") {
        setCloudOperationError("This project could not be created.");

        return;
      }

      setNewProjectDialogOpen(false);
    } catch {
      setCloudOperationError("This project could not be created.");
    } finally {
      setBusyProjectId(null);
    }
  };

  return (
    <DashboardScrollView>
      <Show when={props.model} fallback={localProjectsView()} keyed>
        {(model) => (
          <>
            <DashboardSection title="Current project">
              <DashboardRow
                label={<span class="block truncate" title={current()?.name ?? model.projectMenu.currentProjectId}>{current()?.name ?? model.projectMenu.currentProjectId}</span>}
                value={projectKind(model.projectMenu, model.projectMenu.currentProjectId)}
              />
            </DashboardSection>
            <DashboardProjectSettings model={model} />
            <DashboardSection title="Projects">
              <div class="flex items-center justify-between border-b border-border px-4 py-3">
                <div class="text-xs text-muted-foreground">Create, open, rename, or delete projects.</div>
                <div class="text-right">
                  <Button
                    size="sm"
                    disabled={busyProjectId() !== null}
                    onClick={() => {
                      if (model.projectMenu.currentUserId) {
                        setCloudOperationError(null)
                        setNewProjectDialogOpen(true)
                      } else {
                        void createProject(
                          model.projectMenu,
                          "local",
                          getNextUntitledProjectName(model.projectMenu.projects),
                        )
                      }
                    }}
                  >
                    New project
                  </Button>
                  <Show when={!model.projectMenu.currentUserId && !session.isPending}>
                    <p class="mt-2 text-xs text-muted-foreground">Sign in to create a cloud project</p>
                  </Show>
                </div>
              </div>
              <Show when={!renamingProject() && !deletingProject() && cloudOperationError()}>
                {(message) => (
                  <div class="border border-red-900/70 bg-red-950/40 px-3 py-2 text-sm text-red-200">
                    {message()}
                  </div>
                )}
              </Show>
              <For each={model.projectMenu.projects}>
                {(project) => (
                  <DashboardRow
                    label={
                      <span class="block truncate" title={project.name ?? project.projectId}>{project.name ?? project.projectId}</span>
                    }
                    value={projectKind(model.projectMenu, project.projectId)}
                    action={
                      <div class="flex shrink-0 gap-2">
                        <Button size="sm" variant="ghost" onClick={() => model.projectMenu.onOpenProject(project.projectId)}>
                          Open
                        </Button>
                        <Button size="sm" variant="outline" disabled={busyProjectId() !== null} onClick={() => { setCloudOperationError(null); setRenamingProject(openDialogProject(project.projectId, project.name)); }}>
                          Rename
                        </Button>
                        <Button size="sm" variant="outline" disabled={busyProjectId() !== null} onClick={() => { setCloudOperationError(null); setDeletingProject(openDialogProject(project.projectId, project.name)); }}>
                          Delete
                        </Button>
                      </div>
                    }
                  />
                )}
              </For>
            </DashboardSection>
            <ProjectRenameDialog
              open={Boolean(renamingProject())}
              project={renamingProject()}
              busy={busyProjectId() === renamingProject()?.id}
              error={cloudOperationError()}
              onOpenChange={(open) => { if (!open && busyProjectId() !== renamingProject()?.id) setRenamingProject(null); }}
              onConfirm={(project, name) => { void confirmRename(model.projectMenu, project, name); }}
            />
            <ProjectDeleteDialog
              open={Boolean(deletingProject())}
              project={deletingProject()}
              busy={busyProjectId() === deletingProject()?.id}
              error={cloudOperationError()}
              onOpenChange={(open) => { if (!open && busyProjectId() !== deletingProject()?.id) setDeletingProject(null); }}
              onConfirm={(project) => { void confirmDelete(model.projectMenu, project); }}
            />
            <NewProjectDialog
              open={newProjectDialogOpen()}
              nextName={getNextUntitledProjectName(model.projectMenu.projects)}
              busy={busyProjectId() === "create"}
              error={cloudOperationError()}
              onOpenChange={(open) => { if (!busyProjectId()) setNewProjectDialogOpen(open); }}
              onConfirm={(kind, name) => { void createProject(model.projectMenu, kind, name); }}
            />
          </>
        )}
      </Show>
    </DashboardScrollView>
  );
}
