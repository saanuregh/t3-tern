import type { JSX } from "@stencil-hq/tern";
import type {
  CheckpointId,
  CheckpointScopeId,
  OrchestrationProjectShell,
  OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "../../t3/contracts.ts";
import {
  providerSupportsManualCompaction,
  renderContextBreakdownModal,
} from "../composer/contextSheet.tsx";
import { deriveContextUsageSnapshot } from "../composer/modelOptions.ts";
import type { MentionCandidate } from "../composer/mentions.ts";
import {
  renderOmpWorkTapeOverlay,
  renderSubagentsSheet,
  type ResolvedEffortControl,
  type ResolvedExtraModelOption,
  type ResolvedFastModeControl,
} from "../composer/ompDock.tsx";
import { renderDiffOverlaySheet } from "../overlays/diffSheet.tsx";
import {
  renderActionPalette,
  renderAttachFilePicker,
  renderBranchAndPrSheet,
  renderMentionPopup,
  renderProjectPicker,
  renderRemoteFileSheet,
  renderRuntimeModePicker,
  renderSecretSheet,
  renderUnifiedModelOverlay,
} from "../overlays/modals.tsx";
import { renderThreadPrefs } from "../overlays/prefsModal.tsx";
import {
  renderArchivedThreadsModal,
  renderConfirmActionModal,
  renderRenameThreadModal,
  renderSavePlanModal,
  renderThreadSearchSheet,
} from "../overlays/quickModals.tsx";
import { openPathInTern, openRemoteFileViaSsh } from "../tern/ternBlocks.ts";
import { writeOsc52Copy } from "./assets.ts";
import type { RenderThreadSurfaceInput } from "./render.tsx";

export interface ThreadOverlayDerived {
  readonly projects: readonly OrchestrationProjectShell[];
  readonly projectsById: ReadonlyMap<ProjectId, string>;
  readonly childShellsById: ReadonlyMap<ThreadId, { readonly title: string }>;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly draftProject: OrchestrationProjectShell | undefined;
  readonly threadTitle: string;
  readonly modelLabel: string;
  readonly branchLabel: string | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly isSettled: boolean;
  readonly isPinned: boolean;
  readonly autoSettleEnabled: boolean;
  readonly linkedPullRequests?: readonly import("../../t3/contracts.ts").ThreadPullRequestLink[];
  readonly linkedIssues?: readonly import("../../t3/contracts.ts").ThreadIssueLink[];
  readonly currentCwd: string | null;
  readonly effortControl: ResolvedEffortControl | null;
  readonly fastModeControl: ResolvedFastModeControl | null;
  readonly extraModelOptions: readonly ResolvedExtraModelOption[];
  readonly supportedRuntimeModes: readonly RuntimeMode[];
  readonly supportsPlanMode: boolean;
  readonly mentionCandidates: readonly MentionCandidate[];
}

export function renderThreadOverlayLayer(
  ctx: RenderThreadSurfaceInput,
  d: ThreadOverlayDerived,
): JSX.Element | undefined {
  const { client, state, workspaceSheets, search, actions, isRemoteEnv, remoteSshHost } = ctx;
  const { activeModal, activeThreadId, ui } = state;
  const onClose = () => ctx.setModal("none");
  const setError = (err: unknown) => {
    state.lastError = err instanceof Error ? err.message : String(err);
  };
  const wrap = (node: JSX.Element | null | undefined) =>
    node ? <col key="layer_root">{node}</col> : undefined;

  switch (activeModal) {
    case "palette":
      return wrap(
        renderActionPalette({
          title: ctx.getPaletteTitle?.(),
          items: ctx.getPaletteItems(),
          query: ui.paletteQuery,
          selectedId: ui.paletteSelectedId,
          onSelect: (id) => {
            ui.paletteSelectedId = id;
            ctx.render();
          },
          onPick: (item) => {
            onClose();
            item.run();
          },
          onClear: () => {
            ui.paletteQuery = "";
            ui.paletteSelectedId = undefined;
            ctx.render();
          },
          onClose,
        }),
      );

    case "secret": {
      const sec = ctx.getSecretSheetView();
      if (!sec) return undefined;
      return wrap(
        renderSecretSheet({
          label: sec.label,
          reason: sec.reason,
          fields: sec.fields,
          focusedFieldIdx: ui.secretFocusedFieldIdx,
          values: sec.values,
          canSubmit: sec.canSubmit,
          onFocusField: (idx) => {
            ui.secretFocusedFieldIdx = idx;
            ctx.render();
          },
          onChangeField: (fieldKey, next) => sec.setFieldValue(fieldKey, next),
          onSubmit: () => sec.submit(),
          onDecline: () => sec.decline(),
          onClose,
        }),
      );
    }

    case "projects":
      return wrap(
        renderProjectPicker({
          projects: d.projects,
          currentProjectId: d.draftProject?.id ?? null,
          query: ui.projectPickerQuery,
          selectedId: ui.projectPickerSelectedId,
          onSelect: (id) => {
            ui.projectPickerSelectedId = id;
            ctx.render();
          },
          onPick: ctx.pickDraftProject,
          onChangeQuery: (next) => {
            ui.projectPickerQuery = next;
            ctx.render();
          },
          onClear: () => {
            ui.projectPickerQuery = "";
            ctx.render();
          },
          onClose,
        }),
      );

    case "models":
      return wrap(
        renderUnifiedModelOverlay({
          serverConfig: state.liveServerConfig,
          currentModelSelection: ctx.getCurrentModelSelection(),
          models: state.availableModels,
          currentModelId: ctx.getCurrentModelId(),
          query: ui.modelPickerQuery,
          scope: ui.modelPickerScope,
          selectedModelId: ui.modelPickerSelectedId,
          effortControl: d.effortControl,
          selectedEffortId: ui.effortPickerSelectedId,
          fastModeControl: d.fastModeControl,
          extraOptions: d.extraModelOptions,
          supportedRuntimeModes: d.supportedRuntimeModes,
          supportsPlanMode: d.supportsPlanMode,
          supportsPickerTap: ctx.supportsPickerTap,
          runtimeMode: d.runtimeMode,
          interactionMode: d.interactionMode,
          onScope: (scope) => {
            ui.modelPickerScope = scope;
            ctx.render();
          },
          onSelectModel: (id) => {
            ui.modelPickerSelectedId = id;
            ctx.render();
          },
          onPickModel: (choice) => void actions.pickModelChoice(choice, false),
          onPickEffort: (id, forChoice) => void actions.pickEffortChoice(id, false, forChoice),
          onToggleFast: (_fast, forChoice) => void actions.toggleFastMode(forChoice),
          onChangeExtraOption: (optId, val, forChoice) =>
            void actions.changeExtraModelOption(optId, val, forChoice),
          onPickRuntimeMode: (mode) => void actions.pickRuntimeMode(mode),
          onTogglePlan: (forChoice) => void actions.togglePlanMode(forChoice),
          onClearQuery: () => {
            ui.modelPickerQuery = "";
            ctx.render();
          },
          onClose,
        }),
      );

    case "runtime":
      return wrap(
        renderRuntimeModePicker({
          currentMode: d.runtimeMode,
          selectedId: ui.runtimePickerSelected,
          supportedModes: d.supportedRuntimeModes,
          supportsPickerTap: ctx.supportsPickerTap,
          onSelect: (mode) => {
            ui.runtimePickerSelected = mode;
            ctx.render();
          },
          onPick: (mode) => void actions.pickRuntimeMode(mode),
          onClose,
        }),
      );

    case "diffs": {
      const { diffState } = workspaceSheets;
      return wrap(
        renderDiffOverlaySheet({
          state: diffState,
          projection: d.projection,
          selectedCheckpointId: workspaceSheets.diffSelectedCheckpointId,
          title: d.threadTitle,
          callbacks: {
            onSelectTab: (tab) => void workspaceSheets.loadDiffs(tab),
            onRefresh: () => void workspaceSheets.loadDiffs(diffState.tab),
            onSelectFile: (path) => {
              diffState.selectedFile = path;
              ctx.render();
            },
            onRequestRevert: (cpId) => {
              diffState.confirmRevertId = cpId;
              ctx.render();
            },
            onConfirmRevert: (
              scopeId: CheckpointScopeId,
              checkpointId: CheckpointId,
              restoreFiles = true,
            ) => {
              if (!activeThreadId) return;
              void client
                .revertCheckpoint(activeThreadId, scopeId, checkpointId, restoreFiles)
                .then(() => {
                  diffState.confirmRevertId = null;
                  ctx.notify(
                    restoreFiles ? "Reverted files & conversation" : "Rewound conversation only",
                  );
                  void workspaceSheets.loadDiffs(diffState.tab);
                })
                .catch((err) => {
                  diffState.error = err instanceof Error ? err.message : String(err);
                  diffState.confirmRevertId = null;
                  ctx.render();
                });
            },
            onOpenInEditor: ctx.openDiffFileInEditor,
            onAskAboutFile: ctx.askAboutDiffFile,
            onOpenTernReview: !ctx.isRemoteEnv ? ctx.openTernReview : undefined,
            onOpenTernGit: !ctx.isRemoteEnv ? ctx.openTernGit : undefined,
            onClose,
          },
        }),
      );
    }

    case "prefs": {
      const runPref = (work: Promise<unknown>) => {
        void work
          .then(() => {
            onClose();
          })
          .catch((err) => {
            setError(err);
            onClose();
          });
      };
      return wrap(
        renderThreadPrefs({
          environmentLabel: client.descriptor.label,
          serverUrl: client.endpoint.httpBaseUrl,
          viaMux: client.viaMux,
          modelLabel: d.modelLabel,
          runtimeMode: d.runtimeMode,
          supportedRuntimeModes: d.supportedRuntimeModes,
          interactionMode: d.interactionMode,
          supportsPlanMode: d.supportsPlanMode,
          draftEditorMode: state.draftEditorMode,
          isSettled: d.isSettled,
          isPinned: d.isPinned,
          autoSettleEnabled: d.autoSettleEnabled,
          agentTools: ctx.quickFlows?.getAgentTools() ?? null,
          hasWorktree: d.currentCwd !== null,
          page: ui.prefsPage,
          focusRowId: ui.prefsFocusRowId,
          onPage: (page) => {
            ui.prefsPage = page;
            ui.prefsFocusRowId = undefined;
            if (page === "tools") ctx.quickFlows?.loadAgentTools();
            ctx.render();
          },
          callbacks: {
            onChangeRuntimeMode: (mode) => void actions.pickRuntimeMode(mode),
            onTogglePlanMode: (enabled) => {
              if (enabled !== (d.interactionMode === "plan")) {
                void actions.togglePlanMode();
              }
            },
            onChangeDraftEditorMode: ctx.setDraftEditorMode,
            onOpenModelPicker: ctx.openModelPicker,
            onToggleSettle: () => void actions.toggleSettleThread(),
            onToggleAutoSettle: ctx.quickFlows
              ? (enabled) => void ctx.quickFlows?.toggleAutoSettle(enabled)
              : undefined,
            onToggleMcpServer: ctx.quickFlows
              ? (name, enabled) => void ctx.quickFlows?.toggleMcpServer(name, enabled)
              : undefined,
            onToggleSkill: ctx.quickFlows
              ? (name, enabled) => void ctx.quickFlows?.toggleSkill(name, enabled)
              : undefined,
            onTogglePin: () => void actions.togglePinThread(),
            onRenameThread:
              activeThreadId && ctx.quickFlows
                ? () => ctx.quickFlows?.openRenameModal()
                : undefined,
            onFindInThread:
              activeThreadId && ctx.quickFlows
                ? () => ctx.quickFlows?.openFindInThread()
                : undefined,
            onForkThread: () => {
              onClose();
              void actions.forkCurrentThread();
            },
            onMarkUnread: () => {
              if (!activeThreadId) return;
              state.manuallyMarkedUnread = true;
              runPref(client.markThreadUnread(activeThreadId));
            },
            onSnooze1h: () => {
              if (!activeThreadId) return;
              ctx.openSnoozePicker();
            },
            onArchive: () => {
              if (!activeThreadId) return;
              runPref(client.archiveThread(activeThreadId));
            },
            onOpenArchived: ctx.quickFlows
              ? () => ctx.quickFlows?.openArchivedThreads()
              : undefined,
            onDeleteThread:
              activeThreadId && ctx.quickFlows
                ? () => ctx.quickFlows?.requestDeleteThread()
                : undefined,
            onNewThread: ctx.openNewThreadDialog,
            onOpenShell: () => {
              if (d.currentCwd) {
                onClose();
                ctx.openThreadShell(d.currentCwd);
              }
            },
            onClose,
          },
        }),
      );
    }

    case "agents":
      return wrap(
        renderSubagentsSheet({
          projection: d.projection,
          childShellsById: d.childShellsById,
          filter: ui.agentsFilter,
          expandedId: ui.agentsExpandedId,
          onFilter: (tab) => {
            ui.agentsFilter = tab;
            ctx.render();
          },
          onToggleExpand: (id) => {
            ui.agentsExpandedId = ui.agentsExpandedId === id ? null : id;
            ctx.render();
          },
          onOpenChildThread: (childId) => void ctx.selectThread(childId),
          onOpenRemoteChild: ctx.openRemoteSubagent,
          onStopChildThread: (childId) => {
            void client.stopThread(childId).catch((err) => {
              setError(err);
              ctx.render();
            });
          },
          onOpenTimeline: () => ctx.setModal("tape"),
          onClose,
        }),
      );

    case "tape":
      return wrap(
        renderOmpWorkTapeOverlay({
          projection: d.projection,
          onOpenChildThread: (childId) => void ctx.selectThread(childId),
          onOpenRemoteChild: ctx.openRemoteSubagent,
          onClose,
        }),
      );

    case "attach-file":
      return wrap(
        renderAttachFilePicker({
          cwd: d.currentCwd ?? process.cwd(),
          entries: workspaceSheets.getAttachPickerEntries(),
          query: workspaceSheets.attachPickerQuery,
          selectedPath: workspaceSheets.attachPickerSelectedPath,
          loading: workspaceSheets.isAttachPickerLoading(),
          supportsWindow: ctx.supportsWindow,
          supportsPickerTap: ctx.supportsPickerTap,
          windowRange: workspaceSheets.getAttachPickerWindowRange(),
          onRange: (from, to) => workspaceSheets.setAttachPickerWindowRange(from, to),
          onSelect: (relPath) => {
            workspaceSheets.attachPickerSelectedPath = relPath;
            workspaceSheets.ensureAttachSelectionInWindow(relPath);
            ctx.render();
          },
          onPick: (relPath) => {
            onClose();
            void workspaceSheets.attachPickedPath(relPath);
          },
          onClear: () => {
            workspaceSheets.attachPickerQuery = "";
            workspaceSheets.refreshAttachFilePicker();
          },
          onClose,
        }),
      );

    case "file-view":
      return wrap(
        renderRemoteFileSheet({
          filePath: workspaceSheets.getFileViewPath(),
          line: workspaceSheets.getFileViewLine(),
          hostLabel: client.descriptor.label,
          isRemote: isRemoteEnv,
          sshHost: remoteSshHost,
          loading: workspaceSheets.isFileViewLoading(),
          error: workspaceSheets.getFileViewError(),
          file: workspaceSheets.getFileViewResult(),
          onOpenExternal:
            !isRemoteEnv || remoteSshHost
              ? () => {
                  const viewPath = workspaceSheets.getFileViewPath();
                  const viewLine = workspaceSheets.getFileViewLine();
                  if (!isRemoteEnv) {
                    openPathInTern(viewPath, { cwd: d.currentCwd, line: viewLine });
                    onClose();
                  } else if (remoteSshHost) {
                    openRemoteFileViaSsh(remoteSshHost, viewPath, {
                      cwd: d.currentCwd,
                      line: viewLine,
                      placement: "beside",
                    });
                    onClose();
                  }
                }
              : undefined,
          onCopyPath: () => {
            const viewPath = workspaceSheets.getFileViewPath();
            writeOsc52Copy(d.currentCwd ? `${d.currentCwd}/${viewPath}` : viewPath);
            ctx.notify("Copied file path");
          },
          onCopyContents: () => {
            const result = workspaceSheets.getFileViewResult();
            if (result) {
              writeOsc52Copy(result.contents);
              ctx.notify("Copied file contents");
            }
          },
          onClose,
        }),
      );

    case "branch":
      return wrap(
        renderBranchAndPrSheet({
          tab: workspaceSheets.branchSheetTab,
          currentBranch: d.branchLabel,
          cwd: d.currentCwd ?? "",
          query: workspaceSheets.branchQuery,
          refs: workspaceSheets.getBranchRefs(),
          selectedRef: workspaceSheets.branchSelectedRef,
          loading: workspaceSheets.isBranchLoading(),
          switching: workspaceSheets.isBranchSwitching(),
          prReference: workspaceSheets.prReference,
          prMode: workspaceSheets.prMode,
          prPreparing: workspaceSheets.isPrPreparing(),
          linkedPullRequests: d.linkedPullRequests,
          linkedIssues: d.linkedIssues,
          onToggleWatchPr: ctx.quickFlows
            ? (pr, watching) => void ctx.quickFlows?.toggleWatchPr(pr, watching)
            : undefined,
          onUnlinkPr: ctx.quickFlows ? (pr) => void ctx.quickFlows?.unlinkPr(pr) : undefined,
          onUnlinkIssue: ctx.quickFlows
            ? (iss) => void ctx.quickFlows?.unlinkIssue(iss)
            : undefined,
          error: workspaceSheets.getBranchError(),
          onTab: (tab) => {
            workspaceSheets.branchSheetTab = tab;
            workspaceSheets.clearBranchError();
            ctx.render();
            if (tab === "branches" && workspaceSheets.getBranchRefs().length === 0) {
              workspaceSheets.refreshBranchRefs(workspaceSheets.branchQuery);
            }
          },
          onSelectRef: (name) => {
            workspaceSheets.branchSelectedRef = name;
            ctx.render();
          },
          onSwitchRef: (name) => void workspaceSheets.switchToBranch(name),
          onChangeQuery: (next) => {
            workspaceSheets.branchQuery = next;
            workspaceSheets.refreshBranchRefs(next);
          },
          onChangePrReference: (next) => {
            workspaceSheets.prReference = next;
            workspaceSheets.clearBranchError();
            ctx.render();
          },
          onClearQuery: () => {
            workspaceSheets.branchQuery = "";
            workspaceSheets.refreshBranchRefs("");
          },
          onTogglePrMode: (mode) => {
            workspaceSheets.prMode = mode;
            ctx.render();
          },
          onPreparePr: () => void workspaceSheets.launchPrThread(),
          onOpenDiffs: () => workspaceSheets.openDiffSheet(),
          onClose,
        }),
      );

    case "context": {
      return wrap(
        renderContextBreakdownModal({
          modelLabel: d.modelLabel,
          usage: deriveContextUsageSnapshot(d.projection),
          supportsManualCompaction: providerSupportsManualCompaction(
            state.liveServerConfig,
            ctx.getCurrentModelSelection(),
          ),
          running: ctx.isCurrentThreadRunning(),
          onCompactNow: () => void ctx.quickFlows?.compactCurrentThread(),
          onClose,
        }),
      );
    }

    case "rename":
      return ctx.quickFlows
        ? wrap(
            renderRenameThreadModal({
              currentTitle: d.threadTitle,
              draftTitle: ctx.quickFlows.renameDraft,
              saving: ctx.quickFlows.renameSaving,
              error: ctx.quickFlows.renameError,
              onChange: (next) => {
                ctx.quickFlows!.renameDraft = next;
                ctx.quickFlows!.renameError = null;
                ctx.render();
              },
              onSubmit: () => void ctx.quickFlows?.submitRename(),
              onClose,
            }),
          )
        : undefined;

    case "save-plan":
      return ctx.quickFlows
        ? wrap(
            renderSavePlanModal({
              pathText: ctx.quickFlows.savePlanPath,
              cwd: d.currentCwd ?? process.cwd(),
              saving: ctx.quickFlows.savePlanSaving,
              error: ctx.quickFlows.savePlanError,
              onChange: (next) => {
                ctx.quickFlows!.savePlanPath = next;
                ctx.quickFlows!.savePlanError = null;
                ctx.render();
              },
              onSubmit: () => void ctx.quickFlows?.submitSavePlan(),
              onClose,
            }),
          )
        : undefined;

    case "confirm": {
      const pending = ctx.quickFlows?.getConfirmAction();
      if (!pending) return undefined;
      return wrap(
        renderConfirmActionModal({
          title: pending.title,
          body: pending.body,
          confirmLabel: pending.confirmLabel,
          danger: pending.danger,
          busy: ctx.quickFlows?.confirmBusy,
          onConfirm: () => void ctx.quickFlows?.runConfirmAction(),
          onCancel: () => ctx.quickFlows?.cancelConfirmAction(),
        }),
      );
    }

    case "find":
      return ctx.quickFlows
        ? wrap(
            renderThreadSearchSheet({
              query: ctx.quickFlows.searchQuery,
              loading: ctx.quickFlows.searchLoading,
              error: ctx.quickFlows.searchError,
              result: ctx.quickFlows.searchResult,
              selectedIndex: ctx.quickFlows.searchSelectedIndex,
              onChangeQuery: (next) => ctx.quickFlows?.setFindQuery(next),
              onStep: (delta) => ctx.quickFlows?.stepFindMatch(delta),
              onSelectIndex: (idx) => ctx.quickFlows?.selectFindIndex(idx),
              onCopySnippet: (snippet) => {
                writeOsc52Copy(snippet);
                ctx.notify("Copied matching snippet");
              },
              onClose,
            }),
          )
        : undefined;

    case "archived":
      return ctx.quickFlows
        ? wrap(
            renderArchivedThreadsModal({
              threads: ctx.quickFlows.getArchivedSnapshot()?.threads ?? [],
              projects: ctx.quickFlows.getArchivedSnapshot()?.projects ?? d.projects,
              query: ctx.quickFlows.archivedQuery,
              selectedId: ctx.quickFlows.archivedSelectedId,
              loading: ctx.quickFlows.archivedLoading,
              error: ctx.quickFlows.archivedError,
              onChangeQuery: (next) => {
                ctx.quickFlows!.archivedQuery = next;
                ctx.render();
              },
              onSelect: (id) => {
                ctx.quickFlows!.archivedSelectedId = id;
                ctx.render();
              },
              onUnarchive: (thread) => void ctx.quickFlows?.unarchiveAndOpen(thread),
              onRequestDelete: (thread) => ctx.quickFlows?.requestDeleteThread(thread),
              onClose,
            }),
          )
        : undefined;

    case "none": {
      const activeMention = search.getActiveMention();
      if (activeMention && d.mentionCandidates.length > 0) {
        return wrap(
          renderMentionPopup({
            anchorEditorId: ctx.editorNodeId,
            trigger: activeMention.trigger,
            query: activeMention.query,
            candidates: d.mentionCandidates,
            selectedIndex: search.mentionSelectedIdx,
            onPick: (candidate) => search.pickMentionCandidate(candidate),
            onClose: () => {
              search.dismissMention();
              ctx.render();
            },
          }),
        );
      }
      return undefined;
    }

    default:
      return undefined;
  }
}
