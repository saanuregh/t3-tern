/** @jsxImportSource @stencil-hq/tern */
import type { JSX } from "@stencil-hq/tern";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ThreadProjection,
  ServerConfig,
  ThreadId,
} from "../../t3/contracts.ts";
import { extractPlanDocItemId, type PlanDocComment } from "../turn/renderTurnItem.tsx";
import { openShellInTern } from "../tern/ternBlocks.ts";

export function resolveRemoteSshHost(
  httpBaseUrl: string,
  isRemoteEnv: boolean,
  explicitSshHost?: string,
): string | undefined {
  const trimmed = explicitSshHost?.trim();
  if (trimmed) return trimmed;
  if (!isRemoteEnv) return undefined;
  try {
    return new URL(httpBaseUrl).hostname;
  } catch {
    return undefined;
  }
}

export function openThreadShellForEnv(
  cwd: string,
  opts: {
    readonly isRemoteEnv: boolean;
    readonly remoteSshHost?: string;
    readonly onNotify: (msg: string) => void;
  },
): void {
  if (!opts.isRemoteEnv) {
    openShellInTern(cwd);
    opts.onNotify("Opened worktree shell in Tern");
    return;
  }
  if (!opts.remoteSshHost) {
    opts.onNotify(`Remote checkout: ${cwd} (configure --ssh <host> for remote shell)`);
    return;
  }
  try {
    const escaped = cwd.replace(/'/g, "'\\''");
    const proc = Bun.spawn(
      [
        "tern",
        "split",
        "down",
        "--",
        "ssh",
        "-t",
        opts.remoteSshHost,
        `cd '${escaped}' && exec $SHELL -l`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    proc.unref();
    opts.onNotify(`Opened SSH shell on ${opts.remoteSshHost}`);
  } catch {
    opts.onNotify(`Remote checkout: ${cwd}`);
  }
}

export async function readGitBranchForCwd(cwd: string): Promise<string | null> {
  try {
    // `symbolic-ref --short HEAD` works even on fresh repos with no commits yet
    const sym = Bun.spawn(["git", "-C", cwd, "symbolic-ref", "--short", "HEAD"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const symOut = (await new Response(sym.stdout).text()).trim();
    if ((await sym.exited) === 0 && symOut.length > 0) {
      return symOut;
    }
    const rev = Bun.spawn(["git", "-C", cwd, "rev-parse", "--short", "HEAD"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    const revOut = (await new Response(rev.stdout).text()).trim();
    if ((await rev.exited) === 0 && revOut.length > 0) {
      return revOut;
    }
  } catch {
    // ignore if git is unavailable
  }
  return null;
}

export function resolveProviderCommandsAndSkills(
  serverConfig: ServerConfig,
  modelSelection: ModelSelection | undefined,
  cwd: string | null,
) {
  const providers = serverConfig.providers;
  const provider = modelSelection
    ? providers.find((p) => p.instanceId === modelSelection.instanceId)
    : (providers.find((p) => p.enabled && p.status === "ready") ?? providers[0]);
  if (!provider) {
    return { slashCommands: [], skills: [] };
  }
  const wsSnap =
    cwd && provider.workspaceSnapshots
      ? provider.workspaceSnapshots.find((s) => s.cwd === cwd)
      : undefined;
  const slashCommands =
    wsSnap && wsSnap.slashCommands.length > 0
      ? [...wsSnap.slashCommands, ...provider.slashCommands]
      : provider.slashCommands;
  const skills =
    wsSnap && wsSnap.skills.length > 0 ? [...wsSnap.skills, ...provider.skills] : provider.skills;
  return { slashCommands, skills };
}

export function applyPlanCommentRawEvent(
  raw: Record<string, unknown> | undefined,
  planComments: Map<string, PlanDocComment[]>,
  nextCommentId: () => string,
): boolean {
  const rawEv = typeof raw?.ev === "string" ? raw.ev : "";
  const rawId = typeof raw?.id === "string" ? raw.id : "";
  if (!raw || (rawEv !== "comment" && rawEv !== "uncomment") || !rawId) {
    return false;
  }
  const itemId = extractPlanDocItemId(rawId);
  if (!itemId) return false;
  const existing = [...(planComments.get(itemId) ?? [])];
  if (rawEv === "comment") {
    const note = typeof raw.note === "string" ? raw.note : "";
    if (typeof raw.comment === "string") {
      const idx = existing.findIndex((c) => c.id === raw.comment);
      if (idx >= 0) {
        existing[idx] = { ...existing[idx]!, note };
        planComments.set(itemId, existing);
        return true;
      }
    } else if (typeof raw.quote === "string" && note.trim().length > 0) {
      existing.push({
        id: nextCommentId(),
        quote: raw.quote,
        ...(typeof raw.at === "number" ? { at: raw.at } : {}),
        note,
      });
      planComments.set(itemId, existing);
      return true;
    }
  } else if (rawEv === "uncomment" && typeof raw.comment === "string") {
    const next = existing.filter((c) => c.id !== raw.comment);
    if (next.length > 0) planComments.set(itemId, next);
    else planComments.delete(itemId);
    return true;
  }
  return false;
}

export function renderThreadMainBlocks(input: {
  readonly activeThreadId: ThreadId | null;
  readonly draftMode: boolean;
  readonly draftProject: OrchestrationProjectShell | undefined;
  readonly draftWorkspaceMode: "root" | "worktree";
  readonly environmentLabel: string;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly threadTitle: string;
  readonly projectTitle: string;
  readonly branchLabel: string | undefined;
  readonly renderedItems: readonly JSX.Element[];
  readonly hasEarlierHistory: boolean;
  readonly loadingEarlierHistory: boolean;
  readonly onOpenThreadPicker: () => void;
  readonly onOpenNewThread: () => void;
  readonly onSubmitSuggestion: (text: string) => void;
  readonly onLoadEarlierTurns: () => void;
}): JSX.Element[] {
  if (!input.activeThreadId) {
    if (input.draftMode) {
      return [
        <empty
          key="draft_stage"
          variant="center"
          icon="sparkles"
          title={input.draftProject ? input.draftProject.title : "New thread"}
          text={
            input.draftProject
              ? `${input.draftWorkspaceMode === "worktree" ? "New worktree" : "Local checkout"}${input.branchLabel ? ` · ${input.branchLabel}` : ""} · ${input.draftProject.workspaceRoot}`
              : "Pick a project below and start typing."
          }
        />,
      ];
    }
    return [
      <empty
        key="welcome"
        variant="center"
        icon="message"
        title={`T3 Code · ${input.environmentLabel}`}
        text="Pick a thread to resume or start a new thread."
      >
        <buttons key="empty_btns">
          <button
            key="pick"
            variant="primary"
            keys={["ctrl", "k"]}
            onClick={input.onOpenThreadPicker}
          >
            Browse threads
          </button>
          <button key="new" variant="default" keys={["ctrl", "n"]} onClick={input.onOpenNewThread}>
            New thread
          </button>
        </buttons>
      </empty>,
    ];
  }

  if (input.projection === null) {
    return [<skeleton key="loading" shape="rows" rows={5} />];
  }

  if (input.renderedItems.length === 0) {
    return [
      <col key="welcome_thread" gap="md" align="center">
        <empty
          key="wt_empty"
          variant="center"
          icon="sparkles"
          title={input.threadTitle}
          text={`${input.projectTitle}${input.branchLabel ? ` · ${input.branchLabel}` : ""} — type below to start a turn, or pick a prompt.`}
        />
        <suggestions
          key="wt_sug"
          variant="chips"
          items={[
            { text: "Summarize the current architecture of this repo" },
            { text: "Check git status and recent commits" },
            { text: "Run the test suite and report any failures" },
          ]}
          onActivate={(ev) => {
            input.onSubmitSuggestion(ev.item);
          }}
        />
      </col>,
    ];
  }

  return [
    ...(input.hasEarlierHistory
      ? [
          <row key="load_earlier_row" gap="sm" align="center">
            <spacer key="le_sp1" grow={1} />
            <button
              key="load_earlier_btn"
              size="sm"
              variant="quiet"
              icon="clock"
              disabled={input.loadingEarlierHistory ? "Loading earlier turns…" : undefined}
              onClick={input.onLoadEarlierTurns}
            >
              {input.loadingEarlierHistory ? "Loading earlier turns…" : "Load earlier turns"}
            </button>
            <spacer key="le_sp2" grow={1} />
          </row>,
        ]
      : []),
    ...input.renderedItems,
  ];
}
