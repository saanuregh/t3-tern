import type { T3Backend } from "../../t3/backend.ts";
import type { ModelSelection, ProjectEntry } from "../../t3/contracts.ts";
import {
  applyMentionInsertion,
  buildMentionCandidates,
  findActiveMention,
  type ActiveMention,
  type MentionCandidate,
} from "../composer/mentions.ts";
import { resolveProviderCommandsAndSkills } from "./helpers.tsx";
import type { ThreadPaneState } from "./state.ts";

export interface ThreadSearchDeps {
  readonly client: T3Backend;
  readonly state: ThreadPaneState;
  readonly getCurrentCwd: () => string | null;
  readonly getCurrentModelSelection: () => ModelSelection | undefined;
  readonly focusEditor: () => void;
  readonly render: () => void;
  readonly onBuiltInAction: (action: NonNullable<MentionCandidate["builtInAction"]>) => void;
}

export interface ThreadSearchController {
  // @ / $ / / composer mentions
  mentionSelectedIdx: number;
  readonly getActiveMention: () => ActiveMention | null;
  clearMentions(): void;
  dismissMention(): void;
  refreshMentions(): void;
  getMentionCandidates(): MentionCandidate[];
  pickMentionCandidate(candidate: MentionCandidate): void;
  dispose(): void;
}

export function createThreadSearchController(deps: ThreadSearchDeps): ThreadSearchController {
  let activeMention: ActiveMention | null = null;
  let dismissedTokenKey: string | null = null;
  let mentionFiles: readonly ProjectEntry[] = [];
  let mentionRequestSeq = 0;

  const mentionTokenKey = (m: ActiveMention): string => `${m.trigger}:${m.start}`;

  const ctrl: ThreadSearchController = {
    mentionSelectedIdx: 0,
    getActiveMention: () => activeMention,
    clearMentions() {
      mentionRequestSeq += 1;
      activeMention = null;
      dismissedTokenKey = null;
      mentionFiles = [];
      ctrl.mentionSelectedIdx = 0;
    },
    dismissMention() {
      mentionRequestSeq += 1;
      dismissedTokenKey = activeMention ? mentionTokenKey(activeMention) : null;
      activeMention = null;
      mentionFiles = [];
      ctrl.mentionSelectedIdx = 0;
    },

    refreshMentions() {
      const next = findActiveMention(deps.state.draft.text, deps.state.draft.cursor);
      if (!next) {
        dismissedTokenKey = null;
        activeMention = null;
        mentionFiles = [];
        ctrl.mentionSelectedIdx = 0;
        mentionRequestSeq += 1;
        return;
      }
      const nextKey = mentionTokenKey(next);
      if (dismissedTokenKey === nextKey) {
        activeMention = null;
        mentionFiles = [];
        return;
      }
      dismissedTokenKey = null;
      activeMention = next;
      ctrl.mentionSelectedIdx = 0;
      if (next.trigger !== "@") {
        mentionFiles = [];
        return;
      }
      const cwd = deps.getCurrentCwd();
      if (!cwd) {
        mentionFiles = [];
        return;
      }
      const seq = ++mentionRequestSeq;
      void deps.client
        .searchWorkspaceEntries(cwd, next.query, 12)
        .then((entries) => {
          if (seq !== mentionRequestSeq) return;
          mentionFiles = entries;
          deps.render();
        })
        .catch(() => {});
    },

    getMentionCandidates(): MentionCandidate[] {
      if (!activeMention) return [];
      const { slashCommands, skills } = resolveProviderCommandsAndSkills(
        deps.state.liveServerConfig,
        deps.getCurrentModelSelection(),
        deps.getCurrentCwd(),
      );
      return buildMentionCandidates({
        trigger: activeMention.trigger,
        query: activeMention.query,
        files: mentionFiles,
        models: deps.state.availableModels,
        slashCommands,
        skills,
        limit: activeMention.trigger === "/" ? 20 : 12,
      });
    },

    pickMentionCandidate(candidate: MentionCandidate) {
      if (!activeMention) return;
      mentionRequestSeq += 1;
      dismissedTokenKey = null;
      if (candidate.builtInAction) {
        const before = deps.state.draft.text.slice(0, activeMention.start);
        const after = deps.state.draft.text.slice(activeMention.end);
        deps.state.draft.text = (before + after).trimStart();
        deps.state.draft.cursor = Math.min(before.length, deps.state.draft.text.length);
        activeMention = null;
        mentionFiles = [];
        deps.render();
        deps.onBuiltInAction(candidate.builtInAction);
        return;
      }
      applyMentionInsertion(deps.state.draft, activeMention, candidate);
      activeMention = null;
      mentionFiles = [];
      deps.render();
      deps.focusEditor();
    },

    dispose() {
      mentionRequestSeq += 1;
      activeMention = null;
      dismissedTokenKey = null;
      mentionFiles = [];
    },
  };

  return ctrl;
}
