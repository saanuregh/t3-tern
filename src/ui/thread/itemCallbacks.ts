import type { CommentEvent, UncommentEvent } from "@stencil-hq/tern";
import type { PendingChatAttachment, T3Backend } from "../../t3/backend.ts";
import type {
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "../../t3/contracts.ts";
import type { DiffPanelState, DiffSourceTab } from "../overlays/diffSheet.tsx";
import { clearDraft, type DraftState } from "../composer/draft.ts";
import {
  formatImplementPlanPrompt,
  formatPlanCommentsPrompt,
  type PlanDocComment,
  type TurnItemRenderCallbacks,
} from "../turn/renderTurnItem.tsx";
import type { TurnItemDetail } from "../turn/itemDetail.tsx";
import { openPathInTern, openRemoteFileViaSsh, openUrlInTern } from "../tern/ternBlocks.ts";
import { writeOsc52Copy } from "./assets.ts";
import type { ThreadModalKind } from "./keys.ts";

export interface BuildTurnItemCallbacksInput {
  readonly client: T3Backend;
  readonly activeThreadId: ThreadId | null;
  readonly authorLabel: string;
  readonly currentCwd: string | null;
  readonly isRemoteEnv: boolean;
  readonly remoteSshHost?: string;
  readonly hour12?: boolean;
  readonly interactionMode: ProviderInteractionMode;
  readonly running: boolean;
  readonly supportsWebNode: boolean;
  readonly supportsDocNode: boolean;
  readonly supportsJsonNode: boolean;
  readonly attachmentBlobs: ReadonlyMap<string, string>;
  readonly assetUrls: ReadonlyMap<string, string>;
  readonly planComments: Map<string, PlanDocComment[]>;
  readonly planEdits: Map<string, string>;
  readonly liveCommandOutputs: ReadonlyMap<string, string>;
  readonly itemDetails: ReadonlyMap<string, TurnItemDetail>;
  readonly pendingRuntimeRequestIds: ReadonlySet<RuntimeRequestId>;
  readonly primaryPendingAskId?: string | null;
  readonly onOpenSecretSheet?: (turnItemId: import("../../t3/contracts.ts").TurnItemId) => void;
  readonly collapsedOverrides: Map<string, boolean>;
  readonly questionDrafts: Map<string, Record<string, string | readonly string[]>>;
  readonly questionAttachments?: Map<
    RuntimeRequestId,
    Record<string, readonly PendingChatAttachment[]>
  >;
  readonly questionSteps: Map<RuntimeRequestId, number>;
  readonly consumePendingAttachments?: () => readonly PendingChatAttachment[];
  readonly secretDrafts: Map<string, Record<string, string>>;
  readonly draft: DraftState;
  readonly diffState: DiffPanelState;
  readonly syncLiveCommandOutputSubs: () => void;
  readonly selectThread: (threadId: ThreadId) => Promise<void>;
  readonly openRemoteSubagent?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly openFileViewerSheet: (filePath: string, line?: number) => void;
  readonly onSavePlan?: (markdown: string) => void;
  readonly onPlanEdit?: (
    sourceItemId: string,
    nextMarkdown: string,
    originalMarkdown: string,
  ) => void;
  readonly onPlanResetEdit?: (sourceItemId: string) => void;
  readonly onPlanEditingChange?: (sourceItemId: string, editing: boolean) => void;
  readonly onPlanComment?: (sourceItemId: string, event: CommentEvent) => void;
  readonly onPlanUncomment?: (sourceItemId: string, event: UncommentEvent) => void;
  readonly loadDiffs: (tab?: DiffSourceTab) => Promise<void>;
  readonly forkCurrentThread: (runId?: RunId) => Promise<void>;
  readonly editAndRewindPrompt?: (text: string, prevRunId?: RunId) => Promise<void>;
  readonly openThreadShell: (cwd: string) => void;
  readonly queuePendingImage: (ev: {
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly name: string;
  }) => void;
  readonly setModal: (next: ThreadModalKind) => void;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly notify: (message: string) => void;
  readonly setError: (message: string) => void;
}

export function buildTurnItemCallbacks(
  input: BuildTurnItemCallbacksInput,
): TurnItemRenderCallbacks {
  const {
    client,
    activeThreadId,
    authorLabel,
    currentCwd,
    isRemoteEnv,
    remoteSshHost,
    interactionMode,
    running,
    planComments,
    planEdits,
    collapsedOverrides,
    questionDrafts,
    questionSteps,
    secretDrafts,
    draft,
    diffState,
  } = input;

  return {
    authorLabel,
    cwd: currentCwd,
    isRemote: isRemoteEnv,
    hour12: input.hour12,
    interactionMode,
    running,
    attachmentBlobs: input.attachmentBlobs,
    assetUrls: input.assetUrls,
    supportsWebNode: input.supportsWebNode,
    supportsDocNode: input.supportsDocNode,
    supportsJsonNode: input.supportsJsonNode,
    planComments,
    planEdits,
    liveCommandOutputs: input.liveCommandOutputs,
    itemDetails: input.itemDetails,
    pendingRuntimeRequestIds: input.pendingRuntimeRequestIds,
    primaryPendingAskId: input.primaryPendingAskId,
    onOpenSecretSheet: input.onOpenSecretSheet,
    collapsedOverrides,
    questionDrafts,
    questionSteps,
    composerDraftText: draft.text,
    onConsumeComposerDraft: () => {
      clearDraft(draft);
    },
    secretDrafts,
    onToggleCollapse: (itemId, collapsed) => {
      collapsedOverrides.set(itemId, collapsed);
      input.syncLiveCommandOutputSubs();
      input.render();
    },
    onApprovalDecision: (requestId: RuntimeRequestId, decision: ProviderApprovalDecision) => {
      if (!activeThreadId) return;
      void client.respondApproval(activeThreadId, requestId, decision).catch((err) => {
        input.setError(err instanceof Error ? err.message : String(err));
        input.render();
      });
    },
    onQuestionChange: (requestId, questionId, value) => {
      const existing = questionDrafts.get(requestId) ?? {};
      questionDrafts.set(requestId, { ...existing, [questionId]: value });
      input.render();
    },
    onQuestionStep: (requestId, nextStep) => {
      questionSteps.set(requestId, nextStep);
      input.render();
    },
    onQuestionSubmit: (requestId, answers: ProviderUserInputAnswers) => {
      if (!activeThreadId) return;
      const byQ = { ...(input.questionAttachments?.get(requestId) ?? {}) };
      const extraAtts = input.consumePendingAttachments?.() ?? [];
      if (extraAtts.length > 0) {
        const answerKeys = Object.keys(answers);
        const lastQId = answerKeys[answerKeys.length - 1];
        if (lastQId) {
          byQ[lastQId] = [...(byQ[lastQId] ?? []), ...extraAtts];
        }
      }
      const attachmentsByQuestionId = Object.keys(byQ).length > 0 ? byQ : undefined;
      void client
        .respondUserInput(activeThreadId, requestId, answers, attachmentsByQuestionId)
        .then(() => {
          questionDrafts.delete(requestId);
          input.questionAttachments?.delete(requestId);
          questionSteps.delete(requestId);
        })
        .catch((err) => {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        });
    },
    onQuestionDismiss: (requestId) => {
      if (!activeThreadId || !client.dismissUserInput) return;
      void client
        .dismissUserInput(activeThreadId, requestId)
        .then(() => {
          questionDrafts.delete(requestId);
          input.questionAttachments?.delete(requestId);
          questionSteps.delete(requestId);
        })
        .catch((err) => {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        });
    },
    onSecretDraftChange: (turnItemId, fieldKey, value) => {
      const existing = secretDrafts.get(turnItemId) ?? {};
      secretDrafts.set(turnItemId, { ...existing, [fieldKey]: value });
      input.render();
    },
    onAnswerSecretRequest: (turnItemId, answer) => {
      if (!activeThreadId) return;
      void client
        .answerSecretRequest(activeThreadId, turnItemId, answer)
        .then(() => {
          secretDrafts.delete(turnItemId);
        })
        .catch((err) => {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        });
    },
    onAnswerFeedbackRequest: (turnItemId, answer) => {
      if (!activeThreadId || !client.answerFeedbackRequest) return;
      void client.answerFeedbackRequest(activeThreadId, turnItemId, answer).catch((err) => {
        input.setError(err instanceof Error ? err.message : String(err));
        input.render();
      });
    },
    onHandoffDecision: (turnItemId, action, environmentId, projectId) => {
      if (!activeThreadId) return;
      if (action === "start" && environmentId && client.startThreadHandoff) {
        void client
          .startThreadHandoff(activeThreadId, environmentId, projectId ?? undefined, turnItemId)
          .catch((err) => {
            input.setError(err instanceof Error ? err.message : String(err));
            input.render();
          });
      } else if (action === "cancel" && client.cancelThreadHandoff) {
        void client.cancelThreadHandoff(activeThreadId, turnItemId).catch((err) => {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        });
      }
    },
    onLinkDecision: (turnItemId, action, environmentId) => {
      if (!activeThreadId || !client.answerLinkRequest) return;
      const answer =
        action === "use-existing" && environmentId
          ? ({ type: "use-existing", environmentId } as const)
          : ({ type: "decline" } as const);
      void client.answerLinkRequest(activeThreadId, turnItemId, answer).catch((err) => {
        input.setError(err instanceof Error ? err.message : String(err));
        input.render();
      });
    },
    onOpenSubagentThread: (childId) => {
      void input.selectThread(childId);
    },
    onOpenRemoteSubagent: input.openRemoteSubagent,
    onOpenFile: (filePath, opts) => {
      if (!isRemoteEnv) {
        openPathInTern(filePath, {
          cwd: currentCwd,
          line: opts?.line,
          placement: opts?.placement,
        });
        return;
      }
      if (client.readProjectFile && currentCwd) {
        input.openFileViewerSheet(filePath, opts?.line);
      } else if (remoteSshHost) {
        openRemoteFileViaSsh(remoteSshHost, filePath, {
          cwd: currentCwd,
          line: opts?.line,
          placement: opts?.placement ?? "beside",
        });
      } else {
        diffState.selectedFile = filePath;
        input.setModal("diffs");
        void input.loadDiffs("working-tree");
      }
    },
    onOpenUrl: (url, how) => {
      openUrlInTern(url, how);
    },
    onImplementPlan: (markdown, edited) => {
      if (!activeThreadId) return;
      const tid = activeThreadId;
      const prompt = formatImplementPlanPrompt(edited ? markdown : undefined);
      void (async () => {
        try {
          if (interactionMode === "plan") {
            await client.setInteractionMode(tid, "default");
          }
          await client.sendMessage(tid, prompt, {
            dispatchMode: "auto",
          });
        } catch (err) {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        }
      })();
    },
    onSavePlan: input.onSavePlan,
    onPlanEdit: input.onPlanEdit,
    onPlanResetEdit: input.onPlanResetEdit,
    onPlanEditingChange: input.onPlanEditingChange,
    onPlanComment: input.onPlanComment,
    onPlanUncomment: input.onPlanUncomment,
    onSendPlanComments: (sourceItemId, markdown, comments, edited) => {
      if (!activeThreadId || comments.length === 0) return;
      const tid = activeThreadId;
      const prompt = formatPlanCommentsPrompt(comments, edited ? markdown : undefined);
      void client
        .sendMessage(tid, prompt, { dispatchMode: running ? "steer" : "auto" })
        .then(() => {
          planComments.delete(sourceItemId);
          input.render();
        })
        .catch((err) => {
          input.setError(err instanceof Error ? err.message : String(err));
          input.render();
        });
    },
    onOpenCheckpointDiffs: (tab) => {
      input.setModal("diffs");
      void input.loadDiffs(tab);
    },
    onCopyText: (text) => {
      writeOsc52Copy(text);
      input.notify("Copied to clipboard");
    },
    onQuoteText: (text) => {
      const quoted = text
        .trim()
        .split(/\r?\n/)
        .slice(0, 6)
        .map((l) => `> ${l}`)
        .join("\n");
      const prefix = draft.text.trim().length > 0 ? `${draft.text.trimEnd()}\n\n` : "";
      draft.text = `${prefix}${quoted}\n\n`;
      draft.cursor = draft.text.length;
      input.render();
      input.focusEditor();
    },
    onAskAbout: (promptText) => {
      const prefix = draft.text.trim().length > 0 ? `${draft.text.trimEnd()}\n\n` : "";
      draft.text = `${prefix}${promptText}`;
      draft.cursor = draft.text.length;
      input.render();
      input.focusEditor();
    },
    onForkFromRun: (runId) => {
      void input.forkCurrentThread(runId);
    },
    onEditUserPrompt: input.editAndRewindPrompt
      ? (text, prevRunId) => {
          void input.editAndRewindPrompt?.(text, prevRunId);
        }
      : undefined,
    onOpenShell: currentCwd
      ? () => {
          input.openThreadShell(currentCwd);
        }
      : undefined,
    onOpenThreadLink: (tid) => {
      void input.selectThread(tid);
    },
    onAnnotatedImage: (ev) => {
      input.queuePendingImage(ev);
    },
  };
}
