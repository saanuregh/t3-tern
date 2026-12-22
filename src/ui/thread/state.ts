import type { ModelChoice } from "../../t3/backend.ts";
import type {
  ModelSelection,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadHistoryPage,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig,
  ThreadId,
} from "../../t3/contracts.ts";
import type { ThreadStreamState } from "../../t3/reducers.ts";
import type { DraftState } from "../composer/draft.ts";
import type { ThreadDraftStore } from "../composer/draftStore.ts";
import type { SubagentFilterTab } from "../composer/ompDock.tsx";
import type { TurnItemRenderCache } from "../turn/cache.ts";
import type { PlanDocComment } from "../turn/renderTurnItem.tsx";
import type { ComposerToastNotice } from "./composer.tsx";
import type { ThreadModalKind } from "./keys.ts";

export interface ThreadPickerUiState {
  prefsPage: "thread" | "connection";
  agentsFilter: SubagentFilterTab;
  agentsExpandedId: string | null;
  bgDetailsOpen: boolean;
  modelPickerQuery: string;
  modelPickerScope: string;
  modelPickerSelectedId: string | undefined;
  effortPickerSelectedId: string | undefined;
  runtimePickerSelected: RuntimeMode;
  projectPickerQuery: string;
  projectPickerSelectedId: ProjectId | undefined;
}

export interface ThreadPaneState {
  liveServerConfig: ServerConfig;
  availableModels: readonly ModelChoice[];
  shellSnapshot: OrchestrationV2ShellSnapshot | null;
  activeThreadId: ThreadId | null;
  threadState: ThreadStreamState | null;
  loadedHistoryPages: OrchestrationV2ThreadHistoryPage[];
  loadingEarlierHistory: boolean;
  reconnectingNotice: string | null;
  lastError: string | null;
  lastToast: ComposerToastNotice | null;
  activeModal: ThreadModalKind;
  resolvedGitBranch: string | null;
  resolvedGitBranchCwd: string | null;
  promptSuggestion: OrchestrationV2PromptSuggestion;
  manuallyMarkedUnread: boolean;
  assetsVersion: number;
  draftMode: boolean;
  draftProjectId: ProjectId | null;
  draftWorkspaceMode: "root" | "worktree";
  draftBranch: string | null;
  draftModelSelection: ModelSelection | null;
  draftRuntimeMode: RuntimeMode;
  draftInteractionMode: ProviderInteractionMode;
  draftLaunching: boolean;
  readonly ui: ThreadPickerUiState;
  readonly draft: DraftState;
  readonly savedDrafts: ThreadDraftStore;
  readonly collapsedOverrides: Map<string, boolean>;
  readonly questionDrafts: Map<string, Record<string, string | readonly string[]>>;
  readonly secretDrafts: Map<string, Record<string, string>>;
  readonly planComments: Map<string, PlanDocComment[]>;
  readonly turnItemCache: TurnItemRenderCache;
}

export function isDraftActive(state: ThreadPaneState): boolean {
  return state.draftMode && !state.activeThreadId;
}
