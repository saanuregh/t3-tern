import type { ModelChoice, PendingChatAttachment } from "../../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadHistoryPage,
  ProjectId,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
  RuntimeRequestId,
  ServerConfig,
  ThreadId,
  WorktreeSetupSnapshot,
} from "../../t3/contracts.ts";
import type { ThreadStreamState } from "../../t3/reducers.ts";
import type { DraftState } from "../composer/draft.ts";
import type { DraftEditorMode } from "../composer/draftEditor.ts";
import type { ThreadDraftStore } from "../composer/draftStore.ts";
import type { SubagentFilterTab } from "../composer/ompDock.tsx";
import type { TurnItemRenderCache } from "../turn/cache.ts";
import type { PlanDocComment } from "../turn/renderTurnItem.tsx";
import type { ComposerToastNotice } from "./composer.tsx";
import type { ThreadModalKind } from "./keys.ts";

export interface ThreadPickerUiState {
  paletteQuery: string;
  paletteSelectedId: string | undefined;
  prefsPage: "thread" | "tools" | "connection";
  prefsFocusRowId: string | undefined;
  agentsFilter: SubagentFilterTab;
  agentsSelectedId: string | undefined;
  agentsExpandedId: string | null;
  bgDetailsOpen: boolean;
  modelPickerQuery: string;
  modelPickerScope: string;
  modelPickerSelectedId: string | undefined;
  effortPickerSelectedId: string | undefined;
  runtimePickerSelected: RuntimeMode;
  projectPickerQuery: string;
  projectPickerSelectedId: ProjectId | undefined;
  secretItemId: string | null;
  secretFocusedFieldIdx: number;
}

export interface ThreadPaneState {
  liveServerConfig: ServerConfig;
  availableModels: readonly ModelChoice[];
  shellSnapshot: OrchestrationV2ShellSnapshot | null;
  activeThreadId: ThreadId | null;
  threadState: ThreadStreamState | null;
  loadedHistoryPages: OrchestrationV2ThreadHistoryPage[];
  loadingEarlierHistory: boolean;
  loadedDeferredPages: {
    readonly cursor: string;
    readonly page: OrchestrationV2ThreadHistoryPage;
  }[];
  readonly expandingDeferredCursors: Set<string>;
  worktreeSetup: WorktreeSetupSnapshot | null;
  cancellingWorktreeSetup: boolean;
  reconnectingNotice: string | null;
  lastError: string | null;
  lastToast: ComposerToastNotice | null;
  activeModal: ThreadModalKind;
  resolvedGitBranch: string | null;
  resolvedGitBranchCwd: string | null;
  lastProviderAccentCss?: string;
  promptSuggestion: OrchestrationV2PromptSuggestion;
  readonly dismissedPromptSuggestionRunIds: Set<string>;
  readonly dismissedPlanFollowUpIds: Set<string>;
  readonly dismissedBannerKeys: Set<string>;
  editingQueuedRun: {
    readonly runId: RunId;
    readonly originalText: string;
    readonly prevDraftText: string;
  } | null;
  manuallyMarkedUnread: boolean;
  assetsVersion: number;
  draftMode: boolean;
  draftProjectId: ProjectId | null;
  draftWorkspaceMode: "root" | "worktree";
  draftBranch: string | null;
  draftModelSelection: ModelSelection | null;
  draftRuntimeMode: RuntimeMode;
  draftInteractionMode: ProviderInteractionMode;
  draftEditorMode: DraftEditorMode;
  draftLaunching: boolean;
  readonly ui: ThreadPickerUiState;
  readonly draft: DraftState;
  readonly savedDrafts: ThreadDraftStore;
  readonly collapsedOverrides: Map<string, boolean>;
  readonly questionDrafts: Map<string, Record<string, string | readonly string[]>>;
  readonly questionSteps: Map<RuntimeRequestId, number>;
  readonly questionAttachments: Map<
    RuntimeRequestId,
    Record<string, readonly PendingChatAttachment[]>
  >;
  readonly secretDrafts: Map<string, Record<string, string>>;
  readonly planComments: Map<string, PlanDocComment[]>;
  readonly planEdits: Map<string, string>;
  editingPlanDocItemId: string | null;
  readonly turnItemCache: TurnItemRenderCache;
}

export function isDraftActive(state: ThreadPaneState): boolean {
  return state.draftMode && !state.activeThreadId;
}
