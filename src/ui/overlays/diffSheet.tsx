import type { JSX } from "@stencil-hq/tern";
import type {
  CheckpointId,
  CheckpointScopeId,
  OrchestrationV2Checkpoint,
  OrchestrationV2ThreadProjection,
  ReviewDiffPreviewSource,
} from "../../t3/contracts.ts";

export type DiffSourceTab = "working-tree" | "branch-range" | "thread" | "checkpoints";

export interface ParsedDiffFile {
  readonly path: string;
  readonly patch: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface DiffPanelState {
  tab: DiffSourceTab;
  loading: boolean;
  error: string | null;
  rawDiff: string;
  files: ParsedDiffFile[];
  selectedFile: string | null;
  confirmRevertId: CheckpointId | null;
  restoringId: CheckpointId | null;
  /** How the last restore ended; toasts are hidden behind this sheet. */
  restoreResult: { readonly tone: "success" | "warning" | "error"; readonly text: string } | null;
}

export function createDiffPanelState(): DiffPanelState {
  return {
    tab: "checkpoints",
    loading: false,
    error: null,
    rawDiff: "",
    files: [],
    selectedFile: null,
    confirmRevertId: null,
    restoringId: null,
    restoreResult: null,
  };
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1]!;
      if (next >= "0" && next <= "7") {
        const oct = inner.slice(i + 1, i + 4);
        if (/^[0-7]{3}$/.test(oct)) {
          bytes.push(parseInt(oct, 8));
          i += 3;
          continue;
        }
      }
      i += 1;
      switch (next) {
        case "\\":
          bytes.push(0x5c);
          break;
        case '"':
          bytes.push(0x22);
          break;
        case "t":
          bytes.push(0x09);
          break;
        case "n":
          bytes.push(0x0a);
          break;
        case "r":
          bytes.push(0x0d);
          break;
        case "b":
          bytes.push(0x08);
          break;
        case "f":
          bytes.push(0x0c);
          break;
        case "v":
          bytes.push(0x0b);
          break;
        case "a":
          bytes.push(0x07);
          break;
        default:
          for (const b of Buffer.from(next, "utf8")) bytes.push(b);
          break;
      }
    } else {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripGitPathPrefix(path: string, prefix: "a/" | "b/"): string {
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function readGitDiffHeaderPath(firstLine: string): string | null {
  if (!firstLine.startsWith("diff --git ")) return null;
  const rest = firstLine.slice("diff --git ".length).trimEnd();
  if (!rest) return null;

  // Handle git-quoted tokens: `"a/..." "b/..."`, `"a/..." b/...`, or `a/... "b/..."`
  if (rest.startsWith('"')) {
    let endFirst = -1;
    for (let i = 1; i < rest.length; i += 1) {
      if (rest[i] === "\\") {
        i += 1;
        continue;
      }
      if (rest[i] === '"') {
        endFirst = i;
        break;
      }
    }
    if (endFirst > 0) {
      const firstTok = stripGitPathPrefix(unquoteGitPath(rest.slice(0, endFirst + 1)), "a/");
      const secondRaw = rest.slice(endFirst + 1).trim();
      if (secondRaw) {
        return stripGitPathPrefix(unquoteGitPath(secondRaw), "b/");
      }
      return firstTok;
    }
  }

  if (rest.endsWith('"')) {
    const quoteIdx = rest.lastIndexOf(' "b/');
    if (quoteIdx >= 0) {
      return stripGitPathPrefix(unquoteGitPath(rest.slice(quoteIdx + 1)), "b/");
    }
  }

  // Unquoted identical paths (including paths containing `" b/"`): `a/<X> b/<X>`
  if (rest.startsWith("a/") && rest.length % 2 === 1) {
    const mid = (rest.length - 1) / 2;
    if (
      rest[mid] === " " &&
      rest.slice(mid + 1, mid + 3) === "b/" &&
      rest.slice(2, mid) === rest.slice(mid + 3)
    ) {
      return rest.slice(mid + 3);
    }
  }

  const header = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return header?.[2] ?? header?.[1] ?? null;
}

function extractDiffChunkPath(chunk: string, idx: number): string {
  const plusMatch = /^\+\+\+ (.+)$/m.exec(chunk);
  if (plusMatch?.[1]) {
    const raw = plusMatch[1].trim();
    if (raw !== "/dev/null") {
      return stripGitPathPrefix(unquoteGitPath(raw), "b/");
    }
  }

  const renameToMatch = /^rename to (.+)$/m.exec(chunk);
  if (renameToMatch?.[1]) {
    return unquoteGitPath(renameToMatch[1]);
  }

  const minusMatch = /^--- (.+)$/m.exec(chunk);
  if (minusMatch?.[1]) {
    const raw = minusMatch[1].trim();
    if (raw !== "/dev/null") {
      return stripGitPathPrefix(unquoteGitPath(raw), "a/");
    }
  }

  const firstLine = chunk.split(/\r?\n/, 1)[0] ?? "";
  return readGitDiffHeaderPath(firstLine) ?? `file-${idx + 1}`;
}

export function splitUnifiedDiff(rawDiff: string): ParsedDiffFile[] {
  const trimmed = rawDiff.trim();
  if (trimmed.length === 0) return [];
  const chunks = trimmed.split(/(?=^diff --git )/m).filter((part) => part.trim().length > 0);
  if (chunks.length === 0) {
    return [{ path: "changes.diff", patch: trimmed, additions: 0, deletions: 0 }];
  }

  return chunks.map((chunk, idx) => {
    const path = extractDiffChunkPath(chunk, idx);
    let additions = 0;
    let deletions = 0;
    for (const line of chunk.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
    return { path, patch: chunk, additions, deletions };
  });
}

export function extractDiffFromPreviewSources(
  sources: readonly ReviewDiffPreviewSource[],
  kind: "working-tree" | "branch-range",
): string {
  const preferred = sources.find((s) => s.kind === kind) ?? sources[0];
  return preferred?.diff ?? "";
}

export interface DiffPanelCallbacks {
  readonly onSelectTab: (tab: DiffSourceTab) => void;
  readonly onRefresh: () => void;
  readonly onSelectFile: (path: string) => void;
  readonly onRequestRevert: (checkpointId: CheckpointId | null) => void;
  readonly onConfirmRevert: (
    scopeId: CheckpointScopeId,
    checkpointId: CheckpointId,
    restoreFiles?: boolean,
  ) => void;
  readonly onOpenInEditor?: (path: string) => void;
  readonly onAskAboutFile?: (path: string) => void;
  readonly onOpenTernReview?: () => void;
  readonly onOpenTernGit?: () => void;
  readonly onClose?: () => void;
}

export function renderDiffPanelBody(input: {
  readonly state: DiffPanelState;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly selectedCheckpointId?: CheckpointId;
  readonly callbacks: DiffPanelCallbacks;
}): JSX.Element {
  const { state, projection, callbacks } = input;
  const checkpoints: readonly OrchestrationV2Checkpoint[] = projection?.checkpoints ?? [];
  const selectedFile =
    state.files.find((f) => f.path === state.selectedFile) ?? state.files[0] ?? null;

  return (
    <col key="diff_body" gap="sm">
      <row key="diff_tabs_row" gap="sm" align="center" wrap>
        <tabs
          key="diff_tabs"
          variant="segmented"
          active={state.tab === "checkpoints" ? "checkpoints" : "thread"}
          items={[
            { id: "checkpoints", label: `Checkpoints (${checkpoints.length})` },
            { id: "thread", label: "Thread diff" },
          ]}
          onSelect={(ev) => {
            if (ev.item === "thread" || ev.item === "checkpoints") {
              callbacks.onSelectTab(ev.item);
            }
          }}
        />
        <spacer key="sp" grow={1} />
        {callbacks.onOpenTernReview ? (
          <button
            key="tern_rev"
            size="sm"
            variant="default"
            title="Open Tern's native Review changes overlay (v)"
            onClick={() => callbacks.onOpenTernReview?.()}
          >
            Review in Tern
          </button>
        ) : null}
        {callbacks.onOpenTernGit ? (
          <button
            key="tern_git"
            size="sm"
            variant="quiet"
            title="Open Tern's native Git block beside chat (g)"
            onClick={() => callbacks.onOpenTernGit?.()}
          >
            Git block
          </button>
        ) : null}
        <button key="ref" size="sm" variant="quiet" onClick={() => callbacks.onRefresh()}>
          Refresh
        </button>
      </row>
      <text key="tern_git_hint" role="t3.kbd.hint" tone="muted">
        {callbacks.onOpenTernReview
          ? "Tab checkpoints/diff · ↑/↓ or j/k select · Enter revert/open · v Tern review · g Git block · o open · a ask · r refresh"
          : "Tab checkpoints/diff · ↑/↓ or j/k select · Enter revert/open · o open · a ask · r refresh"}
      </text>

      {state.error ? (
        <card key="diff_err" head="Diff error" tone="error">
          <text key="msg">{state.error}</text>
        </card>
      ) : null}

      {state.restoreResult ? (
        <card
          key="restore_result"
          head={state.restoreResult.tone === "error" ? "Restore failed" : "Restored"}
          tone={state.restoreResult.tone}
        >
          <text key="msg">{state.restoreResult.text}</text>
        </card>
      ) : null}

      {state.tab === "checkpoints" ? (
        checkpoints.length === 0 ? (
          <empty
            key="cp_empty"
            title="No checkpoints yet"
            text="T3 Code records a hidden Git snapshot at the end of each completed turn."
          />
        ) : (
          <col key="cp_list" gap="xs">
            {[...checkpoints].reverse().map((cp, idx) => {
              const confirming = state.confirmRevertId === cp.id;
              const isSelected =
                input.selectedCheckpointId !== undefined
                  ? input.selectedCheckpointId === cp.id
                  : idx === 0;
              const fileCount = cp.files.length;
              const statusTone =
                cp.status === "ready" ? "success" : cp.status === "error" ? "error" : "muted";
              return (
                <card
                  key={`cp_${cp.id}`}
                  head={`${isSelected ? "▸ " : ""}Turn ${cp.appRunOrdinal ?? cp.ordinalWithinScope} · ${fileCount} file${fileCount === 1 ? "" : "s"}`}
                  tone={confirming ? "warning" : isSelected ? "accent" : "neutral"}
                >
                  <row key="row" gap="sm" align="center" wrap>
                    <badge key="st" tone={statusTone}>
                      {cp.status}
                    </badge>
                    <text key="ref" tone="muted">
                      {cp.ref.slice(0, 24)}
                    </text>
                    <spacer key="sp" />
                    {confirming ? (
                      <buttons key="confirm_btns">
                        <button
                          key="do_rev_chat"
                          size="sm"
                          variant="default"
                          title="Roll back conversation to this turn without modifying files on disk"
                          onClick={() => callbacks.onConfirmRevert(cp.scopeId, cp.id, false)}
                        >
                          Rewind chat only
                        </button>
                        <button
                          key="do_rev"
                          size="sm"
                          variant="danger"
                          title="Roll back conversation AND restore files to this checkpoint"
                          onClick={() => callbacks.onConfirmRevert(cp.scopeId, cp.id, true)}
                        >
                          Revert files & chat
                        </button>
                        <button
                          key="cancel_rev"
                          size="sm"
                          variant="quiet"
                          onClick={() => callbacks.onRequestRevert(null)}
                        >
                          Cancel
                        </button>
                      </buttons>
                    ) : (
                      <button
                        key="ask_rev"
                        size="sm"
                        variant="default"
                        disabled={
                          cp.status !== "ready"
                            ? "Checkpoint snapshot is not ready"
                            : state.restoringId
                              ? "Wait for the current restore to finish"
                              : undefined
                        }
                        onClick={() => callbacks.onRequestRevert(cp.id)}
                      >
                        {state.restoringId === cp.id ? "Restoring…" : "Revert…"}
                      </button>
                    )}
                  </row>
                </card>
              );
            })}
          </col>
        )
      ) : state.loading ? (
        <skeleton key="diff_loading" shape="rows" rows={6} />
      ) : state.files.length === 0 ? (
        <empty
          key="diff_empty"
          title="No changes"
          text={`No diff output for ${state.tab === "working-tree" ? "uncommitted working tree" : state.tab === "branch-range" ? "branch comparison" : "this thread"}.`}
        />
      ) : (
        <col key="diff_files_wrap" gap="sm">
          <table
            key="file_tbl"
            selectable
            selected={selectedFile?.path}
            cols={[
              { id: "path", head: "File", mono: true, grow: 1 },
              { id: "add", head: "+", align: "end", mono: true },
              { id: "del", head: "−", align: "end", mono: true },
            ]}
            rows={state.files.slice(0, 40).map((f) => ({
              id: f.path,
              cells: {
                path: f.path,
                add: f.additions > 0 ? { text: `+${f.additions}`, tone: "success" } : "0",
                del: f.deletions > 0 ? { text: `−${f.deletions}`, tone: "error" } : "0",
              },
            }))}
            onSelect={(ev) => callbacks.onSelectFile(ev.item)}
            onActivate={(ev) => {
              callbacks.onSelectFile(ev.item);
              callbacks.onOpenInEditor?.(ev.item);
            }}
          />
          {selectedFile ? (
            <card
              key="active_diff"
              head={selectedFile.path}
              end={
                callbacks.onOpenInEditor || callbacks.onAskAboutFile ? (
                  <buttons key="diff_acts" size="sm">
                    {callbacks.onAskAboutFile ? (
                      <button
                        key="ask_ed"
                        size="sm"
                        variant="quiet"
                        icon="message"
                        title="Ask thread about this file (a)"
                        onClick={() => callbacks.onAskAboutFile?.(selectedFile.path)}
                      >
                        Ask agent
                      </button>
                    ) : null}
                    {callbacks.onOpenInEditor ? (
                      <button
                        key="open_ed"
                        size="sm"
                        variant="quiet"
                        title="Open in Tern editor (o)"
                        onClick={() => callbacks.onOpenInEditor?.(selectedFile.path)}
                      >
                        Open in Tern
                      </button>
                    ) : null}
                  </buttons>
                ) : undefined
              }
            >
              <diff
                key={`d_${selectedFile.path}`}
                path={selectedFile.path}
                mode="unified"
                text={selectedFile.patch.slice(0, 12_000)}
              />
            </card>
          ) : null}
        </col>
      )}
    </col>
  );
}

export function renderDiffOverlaySheet(input: {
  readonly state: DiffPanelState;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly selectedCheckpointId?: CheckpointId;
  readonly title: string;
  readonly callbacks: DiffPanelCallbacks;
}): JSX.Element {
  return (
    <overlay
      key="diff_sheet"
      side="right"
      variant="edge"
      size={0.58}
      modal
      head="Diffs & Checkpoints"
      meta={input.title}
      actions={input.callbacks.onClose ? { outside: "close" } : undefined}
      end={
        input.callbacks.onClose ? (
          <button
            key="close_diff"
            size="sm"
            variant="quiet"
            keys={["esc"]}
            onClick={() => input.callbacks.onClose?.()}
          >
            Close
          </button>
        ) : undefined
      }
      onAction={
        input.callbacks.onClose
          ? {
              close: () => input.callbacks.onClose?.(),
            }
          : undefined
      }
    >
      {renderDiffPanelBody({
        state: input.state,
        projection: input.projection,
        selectedCheckpointId: input.selectedCheckpointId,
        callbacks: input.callbacks,
      })}
    </overlay>
  );
}
