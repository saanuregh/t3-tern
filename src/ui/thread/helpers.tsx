/** @jsxImportSource @stencil-hq/tern */
import { basename } from "node:path";
import { span, type JSX } from "@stencil-hq/tern";
import type {
  ModelSelection,
  OrchestrationProjectShell,
  OrchestrationV2ThreadProjection,
  ServerConfig,
  ThreadId,
  WorktreeSetupSnapshot,
} from "../../t3/contracts.ts";
import { extractPlanDocItemId, type PlanDocComment } from "../turn/renderTurnItem.tsx";
import { openRemoteShellInTern, openShellInTern } from "../tern/ternBlocks.ts";
import { withTspProps } from "../tern/tspProps.ts";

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
    const ok = openShellInTern(cwd);
    opts.onNotify(ok ? "Opened worktree shell in Tern" : `Failed to open shell in ${cwd}`);
    return;
  }
  if (!opts.remoteSshHost) {
    opts.onNotify(`Remote checkout: ${cwd} (configure --ssh <host> for remote shell)`);
    return;
  }
  const ok = openRemoteShellInTern(opts.remoteSshHost, cwd, "down");
  opts.onNotify(ok ? `Opened SSH shell on ${opts.remoteSshHost}` : `Remote checkout: ${cwd}`);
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

const WORKTREE_STAGE_LABELS: Readonly<Record<string, string>> = {
  prepare: "Prepare repository",
  worktree: "Create worktree",
  fetch: "Fetch remote refs",
  checkout: "Checkout branch",
  bootstrap: "Bootstrap workspace",
  setup: "Run setup script",
  script: "Run setup script",
};

function formatWorktreeStageLabel(id: string): string {
  return (
    WORKTREE_STAGE_LABELS[id] ??
    id.replace(/[_-]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase())
  );
}

export function renderWorktreeSetupCard(input: {
  readonly snapshot: WorktreeSetupSnapshot;
  readonly cancelling: boolean;
  readonly onCancel?: () => void;
  readonly onRetry?: () => void;
}): JSX.Element {
  const { snapshot, cancelling, onCancel, onRetry } = input;
  const isRunning = snapshot.phase === "running";
  const isFailed = snapshot.phase === "failed";
  const isCancelled = snapshot.phase === "cancelled";
  const head = isRunning
    ? "Setting up worktree…"
    : isFailed
      ? "Worktree setup failed"
      : isCancelled
        ? "Worktree setup cancelled"
        : "Worktree ready";
  const tone = isFailed ? "error" : isRunning ? "accent" : isCancelled ? "warning" : "success";
  const branchMeta = snapshot.branch
    ? snapshot.baseRef
      ? `${snapshot.branch} ← ${snapshot.baseRef}`
      : snapshot.branch
    : snapshot.worktreePath
      ? basename(snapshot.worktreePath)
      : undefined;

  return (
    <card key="wt_setup" head={head} meta={branchMeta} icon="git-branch" tone={tone}>
      <col key="wt_col" gap="xs">
        {(Array.isArray(snapshot.stages) ? snapshot.stages : []).map((st) => {
          const stIcon =
            st.status === "done"
              ? "check"
              : st.status === "running"
                ? "activity"
                : st.status === "failed"
                  ? "x"
                  : st.status === "warning"
                    ? "warn"
                    : "clock";
          const stTone =
            st.status === "done"
              ? "ok"
              : st.status === "running"
                ? "accent"
                : st.status === "failed"
                  ? "error"
                  : st.status === "warning"
                    ? "warn"
                    : "muted";
          const detailParts = [
            st.detail?.trim() || null,
            typeof st.percent === "number" ? `${Math.round(st.percent)}%` : null,
          ].filter((p): p is string => Boolean(p));
          const tailText =
            Array.isArray(st.tail) && st.tail.length > 0 ? st.tail.slice(-8).join("\n") : "";
          return (
            <col key={`wts_${st.id}`} gap="xs">
              <row key="hd" gap="xs" align="center">
                <icon key="ic" name={stIcon} tone={stTone} />
                <text key="lb">{formatWorktreeStageLabel(st.id)}</text>
                {detailParts.length > 0 ? (
                  <text key="dt" tone="muted" truncate="end">
                    {detailParts.join(" · ")}
                  </text>
                ) : null}
              </row>
              {tailText.length > 0 ? <ansi key="tl">{tailText}</ansi> : null}
            </col>
          );
        })}
        {snapshot.setupScript ? (
          <code key="wt_cmd" lang="bash">
            {snapshot.setupScript.command}
          </code>
        ) : null}
        {snapshot.error ? (
          <text key="wt_err" tone="error">
            {snapshot.error}
          </text>
        ) : null}
        {isRunning && onCancel ? (
          <row key="wt_bar" gap="xs" align="center">
            <spacer key="sp" grow={1} />
            <button
              key="wt_cancel"
              size="sm"
              variant="quiet"
              icon="stop"
              disabled={cancelling ? "Cancelling…" : undefined}
              onClick={onCancel}
            >
              {cancelling ? "Cancelling…" : "Cancel setup"}
            </button>
          </row>
        ) : (isFailed || isCancelled) && onRetry ? (
          <row key="wt_bar" gap="xs" align="center">
            <spacer key="sp" grow={1} />
            <button key="wt_retry" size="sm" variant="primary" icon="repeat" onClick={onRetry}>
              Retry setup
            </button>
          </row>
        ) : null}
      </col>
    </card>
  );
}

function renderWelcomeCard(input: {
  readonly title: string;
  readonly subtitle: string;
  readonly tip: string;
  readonly actions?: JSX.Element;
}): JSX.Element {
  return withTspProps(
    <card key="welcome" role="omp.welcome">
      <row key="brand" role="t3.welcome.brand" gap="md" align="center">
        <col key="title_col" role="t3.welcome.col" gap="none">
          <text key="name" role="t3.welcome.name" wrap="none">
            {span(input.title, "strong")}
          </text>
          <text key="sub" role="t3.welcome.sub" wrap="none">
            {span(input.subtitle, "dim")}
          </text>
        </col>
      </row>
      <row key="tip" role="t3.welcome.tip" gap="sm" align="start">
        <icon key="ic" name="lightbulb" />
        <text key="tx" tone="muted">
          {input.tip}
        </text>
      </row>
      {input.actions ?? null}
    </card>,
    { chatPart: "welcome" },
  );
}

const DEFAULT_WELCOME_TIP =
  "Esc stops a turn · Ctrl+M model & effort · / commands · @ files · Ctrl+P palette";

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
  readonly worktreeSetup?: WorktreeSetupSnapshot | null;
  readonly cancellingWorktreeSetup?: boolean;
  readonly onCancelWorktreeSetup?: () => void;
  readonly onRetryWorktreeSetup?: () => void;
  readonly hasEarlierHistory: boolean;
  readonly loadingEarlierHistory: boolean;
  readonly onOpenThreadPicker: () => void;
  readonly onOpenNewThread: () => void;
  readonly onSubmitSuggestion: (text: string) => void;
  readonly onLoadEarlierTurns: () => void;
}): JSX.Element[] {
  if (!input.activeThreadId) {
    if (input.draftMode) {
      const wsLabel = input.draftWorkspaceMode === "worktree" ? "New worktree" : "Local checkout";
      const subParts = [
        input.draftProject?.title ?? null,
        wsLabel,
        input.branchLabel ?? null,
      ].filter((p): p is string => Boolean(p));
      return [
        renderWelcomeCard({
          title: "T3 Code",
          subtitle: subParts.length > 0 ? subParts.join(" · ") : input.environmentLabel,
          tip: DEFAULT_WELCOME_TIP,
        }),
      ];
    }
    return [
      renderWelcomeCard({
        title: "T3 Code",
        subtitle: input.environmentLabel,
        tip: "Pick a thread to resume or start a new one.",
        actions: (
          <row key="empty_btns_row" gap="sm" align="center">
            <spacer key="eb_l" grow={1} />
            <buttons key="empty_btns">
              <button
                key="pick"
                variant="primary"
                keys={["ctrl", "k"]}
                onClick={input.onOpenThreadPicker}
              >
                Browse threads
              </button>
              <button
                key="new"
                variant="default"
                keys={["ctrl", "n"]}
                onClick={input.onOpenNewThread}
              >
                New thread
              </button>
            </buttons>
            <spacer key="eb_r" grow={1} />
          </row>
        ),
      }),
    ];
  }

  if (input.projection === null) {
    return [<skeleton key="loading" shape="rows" rows={5} />];
  }

  const wtStages = Array.isArray(input.worktreeSetup?.stages) ? input.worktreeSetup.stages : [];
  const wtNode =
    input.worktreeSetup &&
    (input.worktreeSetup.phase === "running" ||
      input.worktreeSetup.phase === "failed" ||
      input.worktreeSetup.phase === "cancelled" ||
      wtStages.length > 0 ||
      Boolean(input.worktreeSetup.setupScript))
      ? renderWorktreeSetupCard({
          snapshot: input.worktreeSetup,
          cancelling: Boolean(input.cancellingWorktreeSetup),
          onCancel: input.onCancelWorktreeSetup,
          onRetry: input.onRetryWorktreeSetup,
        })
      : null;

  const projectSub = [
    input.projectTitle !== "No project" ? input.projectTitle : null,
    input.branchLabel ?? null,
  ]
    .filter((p): p is string => Boolean(p))
    .join(" · ");

  if (input.renderedItems.length === 0 && !wtNode) {
    return [
      renderWelcomeCard({
        title: "T3 Code",
        subtitle: projectSub || input.environmentLabel,
        tip: DEFAULT_WELCOME_TIP,
      }),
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
      : [
          renderWelcomeCard({
            title: "T3 Code",
            subtitle: projectSub || input.environmentLabel,
            tip: DEFAULT_WELCOME_TIP,
          }),
        ]),
    ...(wtNode ? [wtNode] : []),
    ...input.renderedItems,
  ];
}
