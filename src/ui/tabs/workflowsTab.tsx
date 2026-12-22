/** @jsxImportSource @stencil-hq/tern */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  ThreadId,
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunsSnapshot,
  WorkflowSummary,
} from "../../t3/contracts.ts";
import type { T3Backend } from "../../t3/backend.ts";
import { applyDraftKey, applyNativeEdit, createDraft, type DraftState } from "../composer/draft.ts";
import { openUrlInTern } from "../tern/ternBlocks.ts";
import {
  cycleTabHostId,
  formatTabHostLabel,
  openScreenTab,
  renderHostFilterTabs,
  renderTabDock,
  resolveTabEnvClients,
  runTabEventLoop,
  type TabEnvClient,
} from "./tabHarness.tsx";

export type WorkflowEnvClient = TabEnvClient;

export interface WorkflowsTabOptions {
  readonly client: T3Backend;
  readonly clients?: readonly WorkflowEnvClient[];
  readonly repoDir?: string;
}

export type WorkflowFilterTab = "needs-you" | "all" | "definitions";

export interface ParsedWorkflowQuestion {
  readonly title: string;
  readonly description: string;
  readonly choices: readonly { readonly value: string; readonly label: string }[];
}

export function extractWorkflowQuestion(question: WorkflowQuestion): ParsedWorkflowQuestion {
  const req =
    question.request && typeof question.request === "object" && !Array.isArray(question.request)
      ? (question.request as Record<string, unknown>)
      : {};
  const title =
    typeof req.title === "string"
      ? req.title
      : typeof req.question === "string"
        ? req.question
        : question.name;
  const description =
    typeof req.description === "string"
      ? req.description
      : typeof req.body === "string"
        ? req.body
        : "";
  const rawChoices = Array.isArray(req.choices) ? req.choices : [];
  const choices = rawChoices
    .map((entry) => {
      if (typeof entry === "string") return { value: entry, label: entry };
      if (entry && typeof entry === "object" && "value" in entry) {
        const obj = entry as Record<string, unknown>;
        const value = String(obj.value);
        const label = typeof obj.label === "string" ? obj.label : value;
        return { value, label };
      }
      return null;
    })
    .filter((item): item is { readonly value: string; readonly label: string } => item !== null);
  return { title, description, choices };
}

function formatRelTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diff = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function openThreadTab(threadId: string, repoDir: string, envId?: string): void {
  try {
    const distDir = join(repoDir, "dist");
    const bunBin = process.execPath || "bun";
    const tail = ["thread", threadId, "--pinned", ...(envId ? ["--env", envId] : [])];
    const launcher = !basename(bunBin).toLowerCase().startsWith("bun")
      ? [bunBin]
      : existsSync(join(distDir, "t3-tern"))
        ? [join(distDir, "t3-tern")]
        : existsSync(join(distDir, "t3-tern.aot"))
          ? [bunBin, "--aot-program-file", join(distDir, "t3-tern.aot")]
          : existsSync(join(distDir, "t3-tern.js"))
            ? [bunBin, join(distDir, "t3-tern.js")]
            : [bunBin, "--cwd", repoDir, "run", join(repoDir, "src", "cli.tsx")];
    Bun.spawn(["tern", "new", "tab", "--", ...launcher, ...tail], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }).unref();
  } catch {
    // Ignore when tern CLI is unavailable
  }
}

export async function runWorkflowsTab(options: WorkflowsTabOptions): Promise<void> {
  const envClients = resolveTabEnvClients(options);
  const multiHost = envClients.length > 1;
  const repoDir = options.repoDir ?? process.cwd();
  const opened = await openScreenTab({
    title: "T3 Code · Workflows",
    commandName: "workflows",
    features: ["edit", "send"],
  });
  if (!opened) return;
  const { session, surface } = opened;

  const snapshotsByEnv = new Map<string, WorkflowRunsSnapshot>();
  const freeTextDrafts = new Map<string, DraftState>();
  let selectedEnvId: string = "all";
  let filterTab: WorkflowFilterTab = "needs-you";
  let selectedKey: string | undefined;
  let confirmCancelKey: string | null = null;
  let customInputFocused = false;
  let lastError: string | null = null;
  let lastToast: { readonly id: number; readonly text: string } | null = null;
  let toastSeq = 0;
  let autoSwitchedFromNeeds = false;

  const notify = (text: string): void => {
    lastToast = { id: ++toastSeq, text };
    render();
  };

  interface TaggedQuestion {
    readonly key: string;
    readonly env: WorkflowEnvClient;
    readonly question: WorkflowQuestion;
  }
  interface TaggedRun {
    readonly key: string;
    readonly env: WorkflowEnvClient;
    readonly run: WorkflowRun;
  }
  interface TaggedWorkflow {
    readonly key: string;
    readonly env: WorkflowEnvClient;
    readonly workflow: WorkflowSummary;
  }

  const getFilteredEnvs = (): readonly WorkflowEnvClient[] =>
    selectedEnvId === "all" ? envClients : envClients.filter((e) => e.id === selectedEnvId);

  const collectAllTagged = (): {
    readonly questions: readonly TaggedQuestion[];
    readonly runs: readonly TaggedRun[];
    readonly workflows: readonly TaggedWorkflow[];
  } => {
    const questions: TaggedQuestion[] = [];
    const runs: TaggedRun[] = [];
    const workflows: TaggedWorkflow[] = [];
    for (const env of getFilteredEnvs()) {
      const snap = snapshotsByEnv.get(env.id);
      if (!snap) continue;
      for (const q of snap.questions) {
        questions.push({ key: `q:${env.id}:${q.runId}:${q.name}`, env, question: q });
      }
      for (const r of snap.runs) {
        runs.push({ key: `r:${env.id}:${r.runId}`, env, run: r });
      }
      for (const w of snap.workflows) {
        workflows.push({ key: `w:${env.id}:${w.name}@${w.version}`, env, workflow: w });
      }
    }
    questions.sort((a, b) => String(b.question.askedAt).localeCompare(String(a.question.askedAt)));
    runs.sort((a, b) => String(b.run.updatedAt).localeCompare(String(a.run.updatedAt)));
    return { questions, runs, workflows };
  };

  const getVisibleRows = (): {
    readonly questions: readonly TaggedQuestion[];
    readonly runs: readonly TaggedRun[];
    readonly workflows: readonly TaggedWorkflow[];
    readonly keys: readonly string[];
  } => {
    const all = collectAllTagged();
    if (filterTab === "definitions") {
      return {
        questions: [],
        runs: [],
        workflows: all.workflows,
        keys: all.workflows.map((w) => w.key),
      };
    }

    const runs =
      filterTab === "needs-you"
        ? all.runs.filter(
            (r) =>
              r.run.status === "paused" ||
              all.questions.some((q) => q.env.id === r.env.id && q.question.runId === r.run.runId),
          )
        : all.runs;

    const shownQuestions = all.questions;
    const keys = [...shownQuestions.map((q) => q.key), ...runs.map((r) => r.key)];
    return { questions: shownQuestions, runs, workflows: all.workflows, keys };
  };

  const render = (): void => {
    const now = Date.now();
    const all = collectAllTagged();
    const needsCount =
      all.questions.length + all.runs.filter((r) => r.run.status === "paused").length;
    const runningCount = all.runs.filter(
      (r) => r.run.status === "running" || r.run.status === "waiting",
    ).length;
    const pausedCount = all.runs.filter((r) => r.run.status === "paused").length;

    const { questions, runs, workflows, keys } = getVisibleRows();
    const activeKey = selectedKey && keys.includes(selectedKey) ? selectedKey : keys[0];
    selectedKey = activeKey;

    const activeQuestionEntry = questions.find((q) => q.key === activeKey);
    const activeRunEntry =
      runs.find((r) => r.key === activeKey) ??
      (activeQuestionEntry
        ? all.runs.find(
            (r) =>
              r.env.id === activeQuestionEntry.env.id &&
              r.run.runId === activeQuestionEntry.question.runId,
          )
        : undefined);
    const activeWorkflowEntry = workflows.find((w) => w.key === activeKey);

    const statusDot = (
      status: WorkflowRun["status"],
    ): "warn" | "accent" | "ok" | "bad" | "muted" => {
      switch (status) {
        case "paused":
          return "warn";
        case "running":
        case "waiting":
          return "accent";
        case "completed":
          return "ok";
        case "stopped":
        case "cancelled":
          return "muted";
        default:
          return "muted";
      }
    };

    const headerEnvLabel = formatTabHostLabel(envClients, selectedEnvId);

    surface.render({
      main: (
        <col key="wf_root" gap="sm">
          <row key="wf_head" gap="sm" align="center">
            <text key="wf_title" spans={[{ t: "Workflows", s: "title" }]} />
            <badge key="wf_env" tone="muted">
              {headerEnvLabel}
            </badge>
            <tabs
              key="wf_tabs"
              variant="segmented"
              active={filterTab}
              items={[
                {
                  id: "needs-you",
                  label: needsCount > 0 ? `Needs you (${needsCount})` : "Needs you",
                },
                { id: "all", label: `All runs (${all.runs.length})` },
                { id: "definitions", label: `Definitions (${all.workflows.length})` },
              ]}
              onSelect={(ev) => {
                if (ev.item === "needs-you" || ev.item === "all" || ev.item === "definitions") {
                  filterTab = ev.item;
                  selectedKey = undefined;
                  confirmCancelKey = null;
                  render();
                }
              }}
            />
            {renderHostFilterTabs({
              key: "wf_hosts",
              envClients,
              selectedEnvId,
              onSelect: (id) => {
                selectedEnvId = id;
                selectedKey = undefined;
                confirmCancelKey = null;
                render();
              },
            })}
            <spacer key="sp" grow={1} />
          </row>

          {lastError ? (
            <card key="wf_err" head="Error" tone="error">
              <text key="em">{lastError}</text>
            </card>
          ) : null}

          <stats
            key="wf_stats"
            items={[
              {
                label: "Needs you",
                value: String(needsCount),
                tone: needsCount > 0 ? "warn" : "muted",
              },
              {
                label: "Running",
                value: String(runningCount),
                tone: runningCount > 0 ? "accent" : "muted",
              },
              {
                label: "Paused",
                value: String(pausedCount),
                tone: pausedCount > 0 ? "warn" : "muted",
              },
              {
                label: "Definitions",
                value: String(all.workflows.length),
              },
            ]}
          />

          {snapshotsByEnv.size === 0 ? (
            <skeleton key="wf_skel" shape="rows" rows={6} />
          ) : (
            <split key="wf_split" dir="row" sizes={[0.56, 0.44]} variant="hairline">
              <scroll key="wf_left" grow={1}>
                {filterTab === "definitions" ? (
                  <table
                    key="wf_def_tbl"
                    selectable
                    selected={activeKey}
                    empty="No workflow definitions registered on this T3 Code server."
                    cols={[
                      ...(multiHost ? [{ id: "host", head: "Host" }] : []),
                      { id: "name", head: "Workflow", mono: true },
                      { id: "version", head: "Ver" },
                      { id: "triggers", head: "Triggers", grow: 1 },
                    ]}
                    rows={workflows.map((entry) => ({
                      id: entry.key,
                      cells: {
                        ...(multiHost ? { host: entry.env.label } : {}),
                        name: entry.workflow.name,
                        version: `v${entry.workflow.version}`,
                        triggers:
                          entry.workflow.triggers.length > 0
                            ? entry.workflow.triggers.join(", ")
                            : "Manual",
                      },
                    }))}
                    onSelect={(ev) => {
                      selectedKey = ev.item;
                      render();
                    }}
                  />
                ) : (
                  <table
                    key="wf_runs_tbl"
                    selectable
                    selected={activeKey}
                    empty={
                      filterTab === "needs-you"
                        ? "Nothing waiting on you. All clear."
                        : "No workflow runs recorded yet."
                    }
                    cols={[
                      { id: "status", head: "Status" },
                      ...(multiHost ? [{ id: "host", head: "Host" }] : []),
                      { id: "workflow", head: "Workflow", mono: true },
                      { id: "title", head: "Title / Question", grow: 1 },
                      { id: "when", head: "Updated" },
                    ]}
                    rows={[
                      ...questions.map((entry) => {
                        const q = entry.question;
                        const parsed = extractWorkflowQuestion(q);
                        return {
                          id: entry.key,
                          cells: {
                            status: { text: "question", dot: "warn", tone: "warn" },
                            ...(multiHost ? { host: entry.env.label } : {}),
                            workflow: q.name,
                            title: parsed.title,
                            when: formatRelTime(q.askedAt, now),
                          },
                        };
                      }),
                      ...runs.map((entry) => {
                        const run = entry.run;
                        return {
                          id: entry.key,
                          cells: {
                            status: {
                              text: run.status,
                              dot: statusDot(run.status),
                              ...(run.status === "paused" ? { tone: "warn" as const } : {}),
                            },
                            ...(multiHost ? { host: entry.env.label } : {}),
                            workflow: run.workflow,
                            title: run.title,
                            when: formatRelTime(run.updatedAt, now),
                          },
                        };
                      }),
                    ]}
                    onSelect={(ev) => {
                      selectedKey = ev.item;
                      confirmCancelKey = null;
                      render();
                    }}
                  />
                )}
              </scroll>

              <scroll key="wf_right" grow={1}>
                {activeQuestionEntry ? (
                  (() => {
                    const activeQuestion = activeQuestionEntry.question;
                    const qEnv = activeQuestionEntry.env;
                    const parsed = extractWorkflowQuestion(activeQuestion);
                    return (
                      <card key="wf_q_card" head={parsed.title} tone="warn">
                        <col key="qc" gap="sm">
                          <kv
                            key="qkv"
                            items={[
                              ...(multiHost ? [{ k: "Host", v: qEnv.label }] : []),
                              { k: "Question", v: activeQuestion.name },
                              { k: "Asked", v: formatRelTime(activeQuestion.askedAt, now) },
                              ...(activeRunEntry
                                ? [
                                    {
                                      k: "Workflow",
                                      v: `${activeRunEntry.run.workflow} v${activeRunEntry.run.version}`,
                                    },
                                  ]
                                : []),
                            ]}
                          />
                          {parsed.description ? <md key="qd">{parsed.description}</md> : null}
                          <buttons key="qbtns">
                            {parsed.choices.map((ch, idx) => (
                              <button
                                key={`ch_${idx}`}
                                size="sm"
                                variant={idx === 0 ? "primary" : "default"}
                                onClick={() => {
                                  void qEnv.client
                                    .answerWorkflow(
                                      activeQuestion.runId,
                                      activeQuestion.name,
                                      ch.value,
                                    )
                                    .then(() => {
                                      freeTextDrafts.delete(activeQuestionEntry.key);
                                      notify(`Answered: ${ch.label}`);
                                    })
                                    .catch((err) => {
                                      lastError = err instanceof Error ? err.message : String(err);
                                      render();
                                    });
                                }}
                              >
                                {`${idx + 1}. ${ch.label}`}
                              </button>
                            ))}
                          </buttons>
                          {(() => {
                            const draftState = freeTextDrafts.get(activeQuestionEntry.key);
                            const draftVal = draftState?.text ?? "";
                            const draftCursor = draftState?.cursor ?? 0;
                            const submitCustom = () => {
                              const trimmed = (
                                freeTextDrafts.get(activeQuestionEntry.key)?.text ?? ""
                              ).trim();
                              if (trimmed.length === 0) return;
                              void qEnv.client
                                .answerWorkflow(activeQuestion.runId, activeQuestion.name, trimmed)
                                .then(() => {
                                  freeTextDrafts.delete(activeQuestionEntry.key);
                                  notify("Sent custom workflow answer");
                                })
                                .catch((err) => {
                                  lastError = err instanceof Error ? err.message : String(err);
                                  render();
                                });
                            };
                            return (
                              <row key="qfree_row" gap="xs" align="center">
                                <input
                                  key={`qfree_${activeQuestionEntry.key}`}
                                  placeholder={
                                    customInputFocused
                                      ? "Typing custom answer… (Enter send, Esc leave)"
                                      : "Press / to type a custom answer…"
                                  }
                                  text={draftVal}
                                  cursor={draftCursor}
                                  onEdit={(ev) => {
                                    customInputFocused = true;
                                    const cur =
                                      freeTextDrafts.get(activeQuestionEntry.key) ?? createDraft();
                                    applyNativeEdit(cur, ev);
                                    freeTextDrafts.set(activeQuestionEntry.key, cur);
                                    render();
                                  }}
                                  onSend={() => submitCustom()}
                                />
                                <button
                                  key="qfree_send"
                                  size="sm"
                                  variant={draftVal.trim().length > 0 ? "primary" : "quiet"}
                                  disabled={
                                    draftVal.trim().length === 0
                                      ? "Type a custom answer"
                                      : undefined
                                  }
                                  onClick={() => submitCustom()}
                                >
                                  Send
                                </button>
                              </row>
                            );
                          })()}
                          {activeQuestion.thread ? (
                            <button
                              key="qthread"
                              size="sm"
                              variant="quiet"
                              icon="message"
                              onClick={() => {
                                const targetTid = activeQuestion.thread!.threadId as ThreadId;
                                if (qEnv.client.viaMux && qEnv.client.notifyActiveThread) {
                                  void qEnv.client
                                    .notifyActiveThread(targetTid, "triage:open")
                                    .catch(() => {
                                      openThreadTab(
                                        targetTid,
                                        repoDir,
                                        multiHost ? qEnv.id : undefined,
                                      );
                                    });
                                } else {
                                  openThreadTab(
                                    targetTid,
                                    repoDir,
                                    multiHost ? qEnv.id : undefined,
                                  );
                                }
                                notify("Focused agent thread tab");
                              }}
                            >
                              Open agent thread
                            </button>
                          ) : null}
                        </col>
                      </card>
                    );
                  })()
                ) : activeRunEntry ? (
                  (() => {
                    const activeRun = activeRunEntry.run;
                    const rEnv = activeRunEntry.env;
                    return (
                      <card key="wf_r_card" head={activeRun.title}>
                        <col key="rc" gap="sm">
                          <kv
                            key="rkv"
                            items={[
                              ...(multiHost ? [{ k: "Host", v: rEnv.label }] : []),
                              { k: "Workflow", v: `${activeRun.workflow} v${activeRun.version}` },
                              { k: "Status", v: activeRun.status },
                              { k: "Started", v: formatRelTime(activeRun.startedAt, now) },
                              { k: "Updated", v: formatRelTime(activeRun.updatedAt, now) },
                              ...(activeRun.progress?.step
                                ? [
                                    {
                                      k: "Current step",
                                      v: `${activeRun.progress.step.name} (${activeRun.progress.done} done${activeRun.progress.failed > 0 ? `, ${activeRun.progress.failed} failed` : ""})`,
                                    },
                                  ]
                                : []),
                              ...(activeRun.subject
                                ? [
                                    {
                                      k: "Subject",
                                      v: `${activeRun.subject.kind}: ${activeRun.subject.title || activeRun.subject.key}`,
                                    },
                                  ]
                                : []),
                              ...(activeRun.detail ? [{ k: "Detail", v: activeRun.detail }] : []),
                              { k: "Run ID", v: activeRun.runId },
                            ]}
                          />
                          {confirmCancelKey === activeRunEntry.key ? (
                            <card
                              key="cancel_confirm"
                              head="Cancel this workflow run?"
                              tone="error"
                            >
                              <col key="cc" gap="xs">
                                <text key="ct" tone="muted">
                                  This stops the run permanently and cannot be undone.
                                </text>
                                <buttons key="cbtns">
                                  <button
                                    key="cc_yes"
                                    size="sm"
                                    variant="danger"
                                    onClick={() => {
                                      const rid = activeRun.runId;
                                      confirmCancelKey = null;
                                      void rEnv.client
                                        .cancelWorkflow(rid)
                                        .then(() => notify("Cancelled workflow run"))
                                        .catch((err) => {
                                          lastError =
                                            err instanceof Error ? err.message : String(err);
                                          render();
                                        });
                                    }}
                                  >
                                    Cancel run
                                  </button>
                                  <button
                                    key="cc_no"
                                    size="sm"
                                    variant="default"
                                    onClick={() => {
                                      confirmCancelKey = null;
                                      render();
                                    }}
                                  >
                                    Keep running
                                  </button>
                                </buttons>
                              </col>
                            </card>
                          ) : (
                            <buttons key="rbtns">
                              {activeRun.status === "paused" ? (
                                <button
                                  key="resume"
                                  size="sm"
                                  variant="primary"
                                  onClick={() => {
                                    void rEnv.client
                                      .resumeWorkflow(activeRun.runId)
                                      .then(() => notify("Resumed workflow"))
                                      .catch((err) => {
                                        lastError =
                                          err instanceof Error ? err.message : String(err);
                                        render();
                                      });
                                  }}
                                >
                                  Resume
                                </button>
                              ) : null}
                              {activeRun.status === "running" ||
                              activeRun.status === "waiting" ||
                              activeRun.status === "paused" ? (
                                <button
                                  key="cancel"
                                  size="sm"
                                  variant="danger"
                                  onClick={() => {
                                    confirmCancelKey = activeRunEntry.key;
                                    render();
                                  }}
                                >
                                  Cancel…
                                </button>
                              ) : null}
                              {activeRun.subject?.url ? (
                                <button
                                  key="open_subj"
                                  size="sm"
                                  variant="quiet"
                                  onClick={() => {
                                    openUrlInTern(activeRun.subject!.url!);
                                    notify("Opened in Tern browser");
                                  }}
                                >
                                  Open subject
                                </button>
                              ) : null}
                            </buttons>
                          )}
                        </col>
                      </card>
                    );
                  })()
                ) : activeWorkflowEntry ? (
                  <card
                    key="wf_def_card"
                    head={`${activeWorkflowEntry.workflow.name} v${activeWorkflowEntry.workflow.version}`}
                  >
                    <kv
                      key="dkv"
                      items={[
                        ...(multiHost ? [{ k: "Host", v: activeWorkflowEntry.env.label }] : []),
                        { k: "Workflow", v: activeWorkflowEntry.workflow.name },
                        { k: "Version", v: `v${activeWorkflowEntry.workflow.version}` },
                        {
                          k: "Triggers",
                          v:
                            activeWorkflowEntry.workflow.triggers.length > 0
                              ? activeWorkflowEntry.workflow.triggers.join(", ")
                              : "Manual",
                        },
                        ...(activeWorkflowEntry.workflow.asks &&
                        activeWorkflowEntry.workflow.asks.length > 0
                          ? [
                              {
                                k: "Questions",
                                v: activeWorkflowEntry.workflow.asks.map((a) => a.label).join(", "),
                              },
                            ]
                          : []),
                      ]}
                    />
                  </card>
                ) : (
                  <empty
                    key="wf_empty_detail"
                    title="Select a workflow"
                    text="Choose a pending question, run, or definition on the left."
                  />
                )}
              </scroll>
            </split>
          )}
        </col>
      ),
      dock: renderTabDock({
        prefix: "wf",
        icon: "list",
        statusLabel: `T3 Code Workflows · ${headerEnvLabel}`,
        hint: customInputFocused
          ? "Typing custom answer · Enter send · Esc leave field"
          : multiHost
            ? "↑↓/jk select · Tab filter · h host · 1-9 answer · / custom · p resume · x cancel · q close"
            : "↑↓/jk select · Tab filter · 1-9 answer · / custom · p resume · x cancel · q close",
        toast: lastToast,
      }),
    });
  };

  const wfSubs = envClients.map((env) =>
    env.client.subscribeWorkflows({
      onSnapshot: (snap) => {
        snapshotsByEnv.set(env.id, snap);
        if (!autoSwitchedFromNeeds && snapshotsByEnv.size >= envClients.length) {
          autoSwitchedFromNeeds = true;
          const all = collectAllTagged();
          if (
            filterTab === "needs-you" &&
            all.questions.length === 0 &&
            !all.runs.some((r) => r.run.status === "paused") &&
            all.runs.length > 0 &&
            selectedKey === undefined
          ) {
            filterTab = "all";
          }
        }
        render();
      },
      onError: (err) => {
        lastError = `${env.label}: ${err instanceof Error ? err.message : String(err)}`;
        render();
      },
    }),
  );

  render();

  try {
    const openLinkedThread = (env: WorkflowEnvClient, targetTid: ThreadId): void => {
      if (env.client.viaMux && env.client.notifyActiveThread) {
        void env.client.notifyActiveThread(targetTid, "triage:open").catch(() => {
          openThreadTab(targetTid, repoDir, multiHost ? env.id : undefined);
        });
      } else {
        openThreadTab(targetTid, repoDir, multiHost ? env.id : undefined);
      }
      notify("Focused agent thread tab");
    };

    const submitCustomForQuestion = (activeQ: TaggedQuestion): boolean => {
      const custom = (freeTextDrafts.get(activeQ.key)?.text ?? "").trim();
      if (custom.length === 0) return false;
      void activeQ.env.client
        .answerWorkflow(activeQ.question.runId, activeQ.question.name, custom)
        .then(() => {
          freeTextDrafts.delete(activeQ.key);
          customInputFocused = false;
          surface.focus(null);
          notify("Sent custom workflow answer");
        })
        .catch((err) => {
          lastError = err instanceof Error ? err.message : String(err);
          render();
        });
      return true;
    };

    await runTabEventLoop(session, {
      isTextInputFocused: () => customInputFocused,
      onFocus: (id) => {
        if (id.includes("qfree_")) {
          customInputFocused = true;
          render();
        }
      },
      onError: (msg) => {
        lastError = msg;
        render();
      },
      onKey: (key) => {
        const { questions, runs, keys } = getVisibleRows();
        const activeQ = questions.find((q) => q.key === selectedKey);
        const activeRun =
          runs.find((r) => r.key === selectedKey) ??
          (activeQ
            ? runs.find(
                (r) => r.env.id === activeQ.env.id && r.run.runId === activeQ.question.runId,
              )
            : undefined);

        if (customInputFocused) {
          if (!activeQ) {
            customInputFocused = false;
            surface.focus(null);
            render();
            return;
          }
          if (key.name === "escape") {
            customInputFocused = false;
            surface.focus(null);
            render();
            return;
          }
          if (key.name === "enter" && !key.shift && !key.ctrl && !key.alt) {
            submitCustomForQuestion(activeQ);
            return;
          }
          const cur = freeTextDrafts.get(activeQ.key) ?? createDraft();
          if (applyDraftKey(cur, key)) {
            freeTextDrafts.set(activeQ.key, cur);
            render();
          }
          return;
        }

        if (key.name === "escape" && confirmCancelKey) {
          confirmCancelKey = null;
          render();
          return;
        }
        if (key.name === "tab") {
          const order: readonly WorkflowFilterTab[] = ["needs-you", "all", "definitions"];
          const curIdx = order.indexOf(filterTab);
          filterTab = order[(curIdx + (key.shift ? order.length - 1 : 1)) % order.length]!;
          selectedKey = undefined;
          confirmCancelKey = null;
          customInputFocused = false;
          render();
          return;
        }
        if (multiHost && key.text === "h" && !key.ctrl && !key.alt && !key.meta) {
          selectedEnvId = cycleTabHostId(envClients, selectedEnvId);
          selectedKey = undefined;
          confirmCancelKey = null;
          render();
          return;
        }
        if (key.text === "/" && !key.ctrl && !key.alt && !key.meta && activeQ) {
          customInputFocused = true;
          render();
          return;
        }
        if (key.text === "r" && !key.ctrl && !key.alt && !key.meta) {
          lastError = null;
          render();
          return;
        }
        if (
          key.text === "p" &&
          !key.ctrl &&
          !key.alt &&
          !key.meta &&
          activeRun &&
          activeRun.run.status === "paused"
        ) {
          void activeRun.env.client
            .resumeWorkflow(activeRun.run.runId)
            .then(() => notify(`Resumed ${activeRun.run.title}`))
            .catch((err) => {
              lastError = err instanceof Error ? err.message : String(err);
              render();
            });
          return;
        }
        if (
          key.text === "x" &&
          !key.ctrl &&
          !key.alt &&
          !key.meta &&
          activeRun &&
          (activeRun.run.status === "running" ||
            activeRun.run.status === "waiting" ||
            activeRun.run.status === "paused")
        ) {
          if (confirmCancelKey === activeRun.key) {
            confirmCancelKey = null;
            void activeRun.env.client
              .cancelWorkflow(activeRun.run.runId)
              .then(() => notify(`Cancelled ${activeRun.run.title}`))
              .catch((err) => {
                lastError = err instanceof Error ? err.message : String(err);
                render();
              });
          } else {
            confirmCancelKey = activeRun.key;
            notify(`Press x again to cancel “${activeRun.run.title}” (Esc aborts)`);
          }
          return;
        }

        const isDown =
          key.name === "down" || (key.text === "j" && !key.ctrl && !key.alt && !key.meta);
        const isUp = key.name === "up" || (key.text === "k" && !key.ctrl && !key.alt && !key.meta);
        if ((isDown || isUp) && keys.length > 0) {
          const idx = keys.indexOf(selectedKey ?? "");
          selectedKey = keys[isDown ? (idx + 1) % keys.length : (idx <= 0 ? keys.length : idx) - 1];
          confirmCancelKey = null;
          render();
          return;
        }

        if (key.name === "enter" && !key.ctrl && !key.alt && !key.meta) {
          if (activeQ) {
            if (submitCustomForQuestion(activeQ)) return;
            if (activeQ.question.thread) {
              openLinkedThread(activeQ.env, activeQ.question.thread.threadId as ThreadId);
            }
            return;
          }
          const runThreads = activeRun?.run.threads
            ? Object.values(activeRun.run.threads as Record<string, { readonly threadId?: string }>)
            : [];
          const runThreadId = runThreads[0]?.threadId;
          if (activeRun && runThreadId) {
            openLinkedThread(activeRun.env, runThreadId as ThreadId);
          }
          return;
        }

        const digitStr =
          !key.alt && !key.meta && /^[1-9]$/.test(key.name)
            ? key.name
            : !key.ctrl && !key.alt && !key.meta && key.text && /^[1-9]$/.test(key.text)
              ? key.text
              : null;
        if (digitStr && activeQ) {
          const ch = extractWorkflowQuestion(activeQ.question).choices[Number(digitStr) - 1];
          if (ch) {
            void activeQ.env.client
              .answerWorkflow(activeQ.question.runId, activeQ.question.name, ch.value)
              .then(() => notify(`Answered: ${ch.label}`))
              .catch((err) => {
                lastError = err instanceof Error ? err.message : String(err);
                render();
              });
          }
        }
      },
    });
  } finally {
    await Promise.all(wfSubs.map((s) => s.close().catch(() => {})));
    await session.close();
  }
}
