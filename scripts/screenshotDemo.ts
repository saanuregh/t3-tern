/**
 * Made-up T3 Code data shown in the README screenshots. Never put real threads, hosts, or paths here.
 */

import type { MockRpcReply } from "./ternHarness.ts";

export const DEMO_THREAD = {
  id: "th_demo_main",
  title: "Provider profile badges in the inbox",
  tabName: "Provider profile badges",
  replyText: "Each account now has its own badge on the provider icon:",
};

export const DEMO_ENVIRONMENT = {
  environmentId: "env_workstation",
  label: "workstation",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.1.17",
  capabilities: { repositoryIdentity: true, shellThreadFamilies: true, promptSuggestions: true },
};

const now = Date.now();
const iso = (deltaMin: number) => new Date(now - deltaMin * 60_000).toISOString();

const PROJ_TERN = "proj_t3_tern";
const PROJ_STENCIL = "proj_stencil_ui";
const PROJ_DOTFILES = "proj_dotfiles";

const TH_WAIT = "th_demo_wait";
const TH_WORK = "th_demo_work";
const TH_DONE = "th_demo_done";
const TH_STENCIL = "th_demo_stencil";
const TH_DOTS = "th_demo_dots";
const TH_CHILD_1 = "th_demo_child_1";
const TH_CHILD_2 = "th_demo_child_2";

const serverConfig = {
  environment: DEMO_ENVIRONMENT,
  providers: [
    {
      instanceId: "claude_main",
      driver: "claudeAgent",
      enabled: true,
      status: "ready",
      displayName: "Claude",
      auth: { status: "authenticated", label: "Max" },
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      showInteractionModeToggle: true,
      models: [
        {
          slug: "claude-opus-5-6",
          name: "Opus 5.6",
          shortName: "Opus 5.6",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                type: "select",
                label: "Thinking",
                role: "effort",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High", isDefault: true },
                  { id: "xhigh", label: "Extra" },
                  { id: "max", label: "Max" },
                ],
                currentValue: "high",
              },
              {
                id: "fastMode",
                type: "boolean",
                label: "Fast",
                role: "fast",
                currentValue: false,
              },
            ],
          },
        },
        { slug: "claude-sonnet-5-6", name: "Sonnet 5.6", shortName: "Sonnet 5.6" },
      ],
    },
    {
      instanceId: "claude_work",
      driver: "claudeAgent",
      enabled: true,
      status: "ready",
      displayName: "Claude Work",
      badgeLabel: "CW",
      accentColor: "#22c55e",
      auth: { status: "authenticated", label: "Team" },
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      showInteractionModeToggle: true,
      models: [{ slug: "claude-sonnet-5-6", name: "Sonnet 5.6", shortName: "Sonnet 5.6" }],
    },
    {
      instanceId: "codex_main",
      driver: "codex",
      enabled: true,
      status: "ready",
      displayName: "Codex",
      auth: { status: "authenticated", label: "Pro" },
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      showInteractionModeToggle: true,
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", shortName: "GPT-5.4" }],
    },
    {
      instanceId: "gemini_main",
      driver: "antigravity",
      enabled: true,
      status: "ready",
      displayName: "Antigravity",
      auth: { status: "authenticated", label: "Pro" },
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      showInteractionModeToggle: true,
      models: [{ slug: "gemini-3.1-pro", name: "Gemini 3.1 Pro", shortName: "Gemini 3.1" }],
    },
  ],
  settings: {},
  usageLimitSources: [],
};

const projects = [
  {
    id: PROJ_TERN,
    title: "t3-tern",
    workspaceRoot: "/home/dev/projects/t3-tern",
    defaultModelSelection: {
      instanceId: "claude_main",
      model: "claude-opus-5-6",
      options: [{ id: "reasoningEffort", value: "high" }],
    },
  },
  {
    id: PROJ_STENCIL,
    title: "stencil-ui",
    workspaceRoot: "/home/dev/projects/stencil-ui",
    defaultModelSelection: { instanceId: "codex_main", model: "gpt-5.4" },
  },
  {
    id: PROJ_DOTFILES,
    title: "dotfiles",
    workspaceRoot: "/home/dev/projects/dotfiles",
    defaultModelSelection: { instanceId: "gemini_main", model: "gemini-3.1-pro" },
  },
];

const mainThreadShell = {
  id: DEMO_THREAD.id,
  projectId: PROJ_TERN,
  providerInstanceId: "claude_main",
  title: DEMO_THREAD.title,
  modelSelection: {
    instanceId: "claude_main",
    model: "claude-opus-5-6",
    options: [{ id: "reasoningEffort", value: "high" }],
  },
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
  branch: "feat/profile-badges",
  worktreePath: null,
  status: "idle",
  createdAt: iso(42),
  updatedAt: iso(1),
  archivedAt: null,
  deletedAt: null,
  settledAt: null,
  settledOverride: null,
  snoozedUntil: null,
  pinnedAt: iso(30),
  lastVisitedAt: iso(0),
  hasActionableProposedPlan: false,
  latestVisibleMessage: {
    text: "Profile badges now match T3 Code; all checks pass.",
  },
  latestRunStartedAt: iso(3),
  latestRunCompletedAt: iso(1),
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  runningSubagentCount: 0,
  pullRequests: [
    {
      host: "github.com",
      repository: "user/t3-tern",
      number: 42,
      url: "https://github.com/user/t3-tern/pull/42",
      snapshot: { title: DEMO_THREAD.title, state: "open" },
    },
  ],
  lineage: {},
};

const threadDefaults = {
  archivedAt: null,
  deletedAt: null,
  settledAt: null,
  settledOverride: null,
  snoozedUntil: null,
  pinnedAt: null,
  pendingRuntimeRequest: null,
  worktreePath: null,
  lineage: {},
};

const threads = [
  mainThreadShell,
  {
    ...threadDefaults,
    id: TH_WAIT,
    projectId: PROJ_TERN,
    providerInstanceId: "claude_work",
    title: "Approve migration to OS keyring D-Bus client",
    modelSelection: { instanceId: "claude_work", model: "claude-sonnet-5-6" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: "feat/secret-store",
    worktreePath: "/home/dev/worktrees/t3-tern-secret-store",
    status: "waiting",
    createdAt: iso(25),
    updatedAt: iso(2),
    lastVisitedAt: iso(8),
    pendingRuntimeRequest: {
      id: "req_1",
      nodeId: "node_req_1",
      kind: "command",
      status: "pending",
      detail: "bun test test/secretStore.test.ts",
    },
  },
  {
    ...threadDefaults,
    id: TH_WORK,
    projectId: PROJ_STENCIL,
    providerInstanceId: "codex_main",
    title: "GPU-shaded effort slider & provider icon rail",
    modelSelection: { instanceId: "codex_main", model: "gpt-5.4" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: "feat/picker-level",
    status: "running",
    activityRunStatus: "running",
    activityRunStartedAt: iso(2),
    createdAt: iso(55),
    updatedAt: iso(0),
    lastVisitedAt: iso(5),
  },
  {
    ...threadDefaults,
    id: TH_DONE,
    projectId: PROJ_STENCIL,
    providerInstanceId: "gemini_main",
    title: "Fix sidebar resize handle jitter at 125% zoom",
    modelSelection: { instanceId: "gemini_main", model: "gemini-3.1-pro" },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: "fix/sidebar-zoom",
    status: "idle",
    createdAt: iso(90),
    updatedAt: iso(6),
    lastVisitedAt: iso(40),
    latestRunCompletedAt: iso(6),
  },
  {
    ...threadDefaults,
    id: TH_STENCIL,
    projectId: PROJ_DOTFILES,
    providerInstanceId: "claude_main",
    title: "NixOS Wayland portal + Tern plugin flake module",
    modelSelection: { instanceId: "claude_main", model: "claude-sonnet-5-6" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "plan",
    branch: "main",
    status: "idle",
    createdAt: iso(180),
    updatedAt: iso(14),
    lastVisitedAt: iso(12),
    pendingBackgroundTasks: [
      {
        taskId: "bg_nix_1",
        kind: "command",
        awaited: true,
        label: "nix flake check --no-build",
        startedAt: iso(4),
      },
    ],
  },
  {
    ...threadDefaults,
    id: TH_DOTS,
    projectId: PROJ_DOTFILES,
    providerInstanceId: "gemini_main",
    title: "Tailscale SSH multiplexing for remote T3 hosts",
    modelSelection: { instanceId: "gemini_main", model: "gemini-3.1-pro" },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: "main",
    status: "idle",
    createdAt: iso(360),
    updatedAt: iso(55),
    lastVisitedAt: iso(50),
  },
  {
    ...threadDefaults,
    id: TH_CHILD_1,
    projectId: PROJ_TERN,
    providerInstanceId: "claude_main",
    title: "Verify strict Luau types with luau-lsp",
    modelSelection: { instanceId: "claude_main", model: "claude-sonnet-5-6" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: "feat/profile-badges",
    status: "idle",
    createdAt: iso(10),
    updatedAt: iso(3),
    lineage: { parentThreadId: DEMO_THREAD.id, relationshipToParent: "subagent" },
  },
  {
    ...threadDefaults,
    id: TH_CHILD_2,
    projectId: PROJ_TERN,
    providerInstanceId: "codex_main",
    title: "Check badge contrast in both themes",
    modelSelection: { instanceId: "codex_main", model: "gpt-5.4" },
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    branch: "feat/profile-badges",
    status: "idle",
    createdAt: iso(9),
    updatedAt: iso(2),
    lineage: { parentThreadId: DEMO_THREAD.id, relationshipToParent: "subagent" },
  },
];

const CHANGED_FILES = [
  { path: "plugin/inbox_panel.luau", kind: "edit", additions: 9, deletions: 2 },
  { path: "plugin/inbox_panel.css", kind: "edit", additions: 14, deletions: 3 },
  { path: "test/inbox.test.ts", kind: "edit", additions: 21, deletions: 0 },
];
const diffText = [
  "--- a/plugin/inbox_panel.luau",
  "+++ b/plugin/inbox_panel.luau",
  "@@ -212,5 +212,9 @@ local function provider_icon(item: InboxItem)",
  " \tlocal icon = NATIVE_PROVIDER_ICONS[item.driver]",
  "-\treturn ui.icon(icon)",
  "+\tif not item.badge then",
  "+\t\treturn ui.icon(icon)",
  "+\tend",
  '+\treturn kit.el("span", { class = "t3p-prov-badged" }, {',
  "+\t\tui.icon(icon),",
  '+\t\tkit.el("b", { style = { background = item.accent } }, item.badge),',
  "+\t})",
  " end",
].join("\n");
const base = (n: number, start: number, end: number) => ({
  id: `ti_${n}`,
  threadId: DEMO_THREAD.id,
  runId: "run_1",
  nodeId: `node_${n}`,
  ordinal: n,
  status: "completed",
  createdAt: iso(start),
  startedAt: iso(start),
  completedAt: iso(end),
  updatedAt: iso(end),
});
const turnItems = [
  {
    ...base(1, 5, 5),
    type: "user_message",
    messageId: "msg_1",
    text: "I run two Claude accounts and can't tell them apart in the inbox. Show the profile badge from T3 Code on each provider icon, in **dark and light** themes.",
  },
  {
    ...base(2, 5, 4.6),
    type: "file_search",
    pattern: "accentColor|badgeLabel",
    path: "src/",
    results: [
      { fileName: "src/t3/contracts.ts", line: 332, preview: "readonly badgeLabel?: string;" },
      { fileName: "src/t3/inbox.ts", line: 194, preview: "readonly badgeLabel?: string;" },
    ],
  },
  {
    ...base(3, 4.5, 3.5),
    type: "file_change",
    fileName: "plugin/inbox_panel.luau",
    operation: "edit",
    diffStr: diffText,
    additions: 9,
    deletions: 2,
  },
  {
    ...base(4, 3.5, 3),
    type: "file_change",
    fileName: "plugin/inbox_panel.css",
    operation: "edit",
    additions: 14,
    deletions: 3,
  },
  {
    ...base(5, 3, 2),
    type: "command_execution",
    command: "bun run check",
    cwd: "/home/dev/projects/t3-tern",
    exitCode: 0,
    output: "$ bun test ./test/\n 193 pass\n 0 fail",
  },
  {
    ...base(6, 2, 2),
    type: "checkpoint",
    checkpointId: "cp_1",
    scopeId: "scope_1",
    files: CHANGED_FILES,
  },
  {
    ...base(7, 1, 1),
    type: "assistant_message",
    messageId: "msg_2",
    text: [
      DEMO_THREAD.replyText,
      "",
      "| Profile | Icon | Badge |",
      "| --- | --- | --- |",
      "| Claude | Claude logo | `CL` |",
      "| Claude Work | Claude logo | `CW` in the profile's accent color |",
      "",
      "- **Same rules as T3 Code**: badges appear when two profiles share a provider, or one sets a label or color",
      "- **Readable in both themes**: the badge text switches between black and white to suit the accent",
      "",
      "`bun run check` passes. The sidebar, composer, and model picker all use the same badge.",
    ].join("\n"),
  },
];

const mainProjection = {
  thread: mainThreadShell,
  updatedAt: iso(1),
  runs: [
    {
      id: "run_1",
      ordinal: 1,
      status: "completed",
      startedAt: iso(5),
      completedAt: iso(1),
      createdAt: iso(5),
    },
  ],
  attempts: [{ id: "att_1", runId: "run_1", rootNodeId: "node_1", status: "completed" }],
  nodes: [],
  subagents: [
    {
      id: "sub_1",
      driver: "claudeAgent",
      prompt: "Run strict luau-lsp analysis across plugin/*.luau",
      result: "0 errors, 0 warnings across 8 Luau modules.",
      status: "completed",
      title: "Verify strict Luau types",
      model: "claude-sonnet-5-6",
      childThreadId: TH_CHILD_1,
      startedAt: iso(4),
      completedAt: iso(3),
      updatedAt: iso(3),
    },
    {
      id: "sub_2",
      driver: "codex",
      prompt: "Check badge contrast in both themes",
      result: "Badge text is readable in both themes.",
      status: "completed",
      title: "Check badge contrast",
      model: "gpt-5.4",
      childThreadId: TH_CHILD_2,
      startedAt: iso(4),
      completedAt: iso(2),
      updatedAt: iso(2),
    },
  ],
  providerSessions: [],
  providerThreads: [
    {
      id: "pth_1",
      appThreadId: DEMO_THREAD.id,
      providerInstanceId: "claude_main",
      status: "ready",
      firstRunOrdinal: 1,
      nativeThreadRef: null,
      providerSessionId: null,
      contextUsage: {
        usedTokens: 42_800,
        maxTokens: 200_000,
        inputTokens: 31_200,
        cachedInputTokens: 9_400,
        outputTokens: 2_200,
        autoCompactThreshold: 170_000,
      },
      updatedAt: iso(1),
    },
  ],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems,
  visibleTurnItems: turnItems.map((item, idx) => ({
    position: idx,
    visibility: "local",
    sourceThreadId: DEMO_THREAD.id,
    sourceItemId: item.id,
    item,
  })),
  checkpointScopes: [{ id: "scope_1" }],
  checkpoints: [
    {
      id: "cp_1",
      scopeId: "scope_1",
      ordinalWithinScope: 1,
      appRunOrdinal: 1,
      status: "ready",
      ref: "refs/t3/checkpoints/1",
      createdAt: iso(2),
      files: CHANGED_FILES,
    },
  ],
  contextHandoffs: [],
  contextTransfers: [],
};

const shellSnapshot = {
  schemaVersion: 2,
  snapshotSequence: 1042,
  projects,
  threads,
  archivedThreads: [],
};

export function answerDemoRequest(tag: string, _payload: unknown, reply: MockRpcReply): void {
  switch (tag) {
    case "subscribeServerConfig":
      reply.chunk({ type: "snapshot", config: serverConfig });
      return;
    case "orchestration.subscribeShell":
      reply.chunk({ kind: "snapshot", snapshot: shellSnapshot });
      reply.chunk({ kind: "synchronized" });
      return;
    case "orchestration.subscribeThread":
      reply.chunk({
        kind: "snapshot",
        projection: mainProjection,
        snapshotSequence: shellSnapshot.snapshotSequence,
        hasMoreHistory: false,
      });
      reply.chunk({ kind: "synchronized" });
      return;
    case "orchestration.subscribePromptSuggestion":
      reply.chunk({ runId: "run_1", text: "open the pull request and watch CI" });
      return;
    case "workflows.subscribe":
      reply.chunk({ workflows: [], runs: [], questions: [] });
      return;
    case "peerLinks.list":
      reply.success([]);
      return;
    default:
      reply.success({});
  }
}
