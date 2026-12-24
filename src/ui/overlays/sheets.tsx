/** @jsxImportSource @stencil-hq/tern */
import type { EditEvent, JSX } from "@stencil-hq/tern";
import type {
  ProjectReadFileResult,
  ThreadIssueLink,
  ThreadPullRequestLink,
  VcsRef,
} from "../../t3/contracts.ts";
import { applyNativeEdit, createDraft } from "../composer/draft.ts";
import { extractListItemKey, listItemNodeId } from "./modals.tsx";

const BRANCH_LIST_NODE_ID = "layer.branch_pr_sheet.bp_root.bp_br.bp_scroll.bp_list";

export function renderRemoteFileSheet(input: {
  readonly filePath: string;
  readonly line?: number;
  readonly hostLabel: string;
  readonly isRemote: boolean;
  readonly sshHost?: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly file: ProjectReadFileResult | null;
  readonly onOpenExternal?: () => void;
  readonly onCopyPath: () => void;
  readonly onCopyContents: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const displayPath = input.file?.relativePath ?? input.filePath;
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(displayPath);
  const sizeLabel =
    input.file !== null
      ? input.file.byteLength >= 1024
        ? `${(input.file.byteLength / 1024).toFixed(1)} KB`
        : `${input.file.byteLength} B`
      : null;

  return (
    <overlay
      key="remote_file_sheet"
      side="right"
      variant="edge"
      size={0.58}
      modal
      head={displayPath}
      meta={input.hostLabel}
      actions={{ outside: "close" }}
      end={
        <button
          key="rfs_close"
          size="sm"
          variant="quiet"
          keys={["esc"]}
          onClick={() => input.onClose()}
        >
          Close
        </button>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="rfs_root" gap="sm">
        <row key="rfs_meta" gap="xs" align="center" wrap>
          <badge key="rfs_host" tone={input.isRemote ? "accent" : "muted"}>
            {input.hostLabel}
          </badge>
          {sizeLabel ? (
            <badge key="rfs_sz" tone="muted">
              {sizeLabel}
            </badge>
          ) : null}
          {input.line ? (
            <badge key="rfs_ln" tone="muted">
              {`L${input.line}`}
            </badge>
          ) : null}
          {input.file?.truncated ? (
            <badge key="rfs_tr" tone="warning">
              truncated
            </badge>
          ) : null}
          <spacer key="rfs_sp" grow={1} />
          <buttons key="rfs_btns">
            {input.onOpenExternal ? (
              <button
                key="rfs_ext"
                size="sm"
                variant="primary"
                icon={input.isRemote ? "terminal" : "file"}
                onClick={() => input.onOpenExternal?.()}
              >
                {input.isRemote && input.sshHost ? "Open via SSH" : "Open in Tern"}
              </button>
            ) : null}
            <button
              key="rfs_cp_path"
              size="sm"
              variant="quiet"
              icon="copy"
              onClick={() => input.onCopyPath()}
            >
              Copy path
            </button>
            {input.file ? (
              <button
                key="rfs_cp_body"
                size="sm"
                variant="quiet"
                icon="copy"
                onClick={() => input.onCopyContents()}
              >
                Copy file
              </button>
            ) : null}
          </buttons>
        </row>

        {input.loading ? (
          <skeleton key="rfs_skel" shape="rows" rows={10} />
        ) : input.error ? (
          <card key="rfs_err" head="Could not read file" tone="error">
            <text key="rfs_em">{input.error}</text>
          </card>
        ) : input.file ? (
          <scroll key="rfs_scroll" grow={1}>
            {isMarkdown ? (
              <md key="rfs_md" icons run={input.isRemote ? false : undefined}>
                {input.file.contents}
              </md>
            ) : (
              (() => {
                const lineCount = input.file.contents.split("\n").length;
                const validTargetLine =
                  typeof input.line === "number" &&
                  Number.isInteger(input.line) &&
                  input.line >= 1 &&
                  input.line <= lineCount
                    ? input.line
                    : undefined;
                return (
                  <code
                    key="rfs_code"
                    path={displayPath}
                    numbers
                    marks={
                      validTargetLine !== undefined
                        ? [{ line: validTargetLine, tone: "accent" }]
                        : undefined
                    }
                    overview={validTargetLine !== undefined || lineCount > 40 ? true : undefined}
                  >
                    {input.file.contents}
                  </code>
                );
              })()
            )}
          </scroll>
        ) : null}
      </col>
    </overlay>
  );
}

export function renderBranchAndPrSheet(input: {
  readonly tab: "branches" | "pr";
  readonly currentBranch?: string;
  readonly cwd: string;
  readonly query: string;
  readonly refs: readonly VcsRef[];
  readonly selectedRef?: string;
  readonly loading: boolean;
  readonly switching: boolean;
  readonly prReference: string;
  readonly prMode: "worktree" | "local";
  readonly prPreparing: boolean;
  readonly linkedPullRequests?: readonly ThreadPullRequestLink[];
  readonly linkedIssues?: readonly ThreadIssueLink[];
  readonly onToggleWatchPr?: (pr: ThreadPullRequestLink, watching: boolean) => void;
  readonly onUnlinkPr?: (pr: ThreadPullRequestLink) => void;
  readonly onUnlinkIssue?: (issue: ThreadIssueLink) => void;
  readonly error: string | null;
  readonly onTab: (tab: "branches" | "pr") => void;
  readonly onSelectRef: (refName: string) => void;
  readonly onSwitchRef: (refName: string) => void;
  readonly onChangeQuery?: (next: string) => void;
  readonly onClearQuery: () => void;
  readonly onChangePrReference?: (next: string) => void;
  readonly onTogglePrMode: (mode: "worktree" | "local") => void;
  readonly onPreparePr: () => void;
  readonly onOpenDiffs: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const q = input.query.trim().toLowerCase();
  const refs = Array.isArray(input.refs) ? input.refs : [];
  const filteredRefs = refs.filter((r) =>
    q.length === 0 ? true : r.name.toLowerCase().includes(q),
  );
  const selectedName =
    input.selectedRef && filteredRefs.some((r) => r.name === input.selectedRef)
      ? input.selectedRef
      : filteredRefs[0]?.name;

  return (
    <overlay
      key="branch_pr_sheet"
      side="right"
      variant="edge"
      size={0.44}
      modal
      head="Git branch & PR"
      meta={input.currentBranch}
      actions={{ outside: "close" }}
      end={
        <button
          key="bp_close"
          size="sm"
          variant="quiet"
          keys={["esc"]}
          onClick={() => input.onClose()}
        >
          Close
        </button>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="bp_root" gap="sm">
        <row key="bp_head" gap="xs" align="center" wrap>
          <tabs
            key="bp_tabs"
            variant="segmented"
            active={input.tab}
            items={[
              { id: "branches", label: `Branches (${input.refs.length})` },
              { id: "pr", label: "Pull Request" },
            ]}
            onSelect={(ev) => {
              if (ev.item === "branches" || ev.item === "pr") {
                input.onTab(ev.item);
              }
            }}
          />
          <spacer key="bp_sp" grow={1} />
          <button
            key="bp_diff"
            size="sm"
            variant="quiet"
            icon="diff"
            onClick={() => input.onOpenDiffs()}
          >
            Diffs
          </button>
        </row>

        {input.error ? (
          <card key="bp_err" head="Git error" tone="error">
            <text key="bp_em">{input.error}</text>
          </card>
        ) : null}

        {input.tab === "branches" ? (
          <col key="bp_br" gap="sm" grow={1}>
            <input
              key="bp_q"
              icon="search"
              clear
              placeholder="Filter branches…"
              text={input.query}
              cursor={input.query.length}
              onEdit={(ev: EditEvent) => {
                if (!input.onChangeQuery) return;
                const d = createDraft(input.query);
                applyNativeEdit(d, ev);
                input.onChangeQuery(d.text);
              }}
              onAction={{ clear: () => input.onClearQuery() }}
            />
            {input.loading ? (
              <skeleton key="bp_skel" shape="rows" rows={6} />
            ) : filteredRefs.length === 0 ? (
              <empty
                key="bp_empty"
                title="No matching branches"
                text={`No git refs found in ${input.cwd}.`}
              />
            ) : (
              <scroll key="bp_scroll" grow={1}>
                <list
                  key="bp_list"
                  selected={
                    selectedName ? listItemNodeId(BRANCH_LIST_NODE_ID, selectedName) : undefined
                  }
                  onSelect={(ev) =>
                    input.onSelectRef(extractListItemKey(BRANCH_LIST_NODE_ID, ev.item))
                  }
                  onActivate={(ev) =>
                    input.onSwitchRef(extractListItemKey(BRANCH_LIST_NODE_ID, ev.item))
                  }
                >
                  {filteredRefs.slice(0, 80).map((r) => (
                    <item
                      key={r.name}
                      label={r.name}
                      detail={
                        r.current
                          ? "current branch"
                          : r.isRemote
                            ? r.remoteName
                              ? `remote · ${r.remoteName}`
                              : "remote"
                            : "local"
                      }
                      icon="git-branch"
                      tone={r.current ? "accent" : undefined}
                      value={r.current ? "current" : r.isDefault ? "default" : undefined}
                    />
                  ))}
                </list>
              </scroll>
            )}
            <row key="bp_foot" gap="xs" align="center" wrap>
              <text key="bp_hint" role="t3.kbd.hint" tone="muted">
                Enter to switch · type to filter
              </text>
              <spacer key="bp_fsp" grow={1} />
              <button
                key="bp_sw"
                size="sm"
                variant="primary"
                disabled={!selectedName || input.switching}
                onClick={() => {
                  if (selectedName) input.onSwitchRef(selectedName);
                }}
              >
                {input.switching ? "Switching…" : "Switch branch"}
              </button>
            </row>
          </col>
        ) : (
          <col key="bp_pr" gap="sm">
            {input.linkedPullRequests && input.linkedPullRequests.length > 0 ? (
              <col key="bp_linked_prs" gap="xs">
                {input.linkedPullRequests.map((pr) => {
                  const watching = Boolean(pr.watch);
                  return (
                    <card
                      key={`lpr_${pr.repository}_${pr.number}`}
                      head={`#${pr.number}${pr.snapshot?.title ? ` · ${pr.snapshot.title}` : ""}`}
                      meta={pr.repository}
                      icon="pr"
                    >
                      <row key="lpr_row" gap="xs" align="center" wrap>
                        {pr.snapshot?.state ? (
                          <badge key="lpr_st" tone="muted">
                            {pr.snapshot.state}
                          </badge>
                        ) : null}
                        {watching ? (
                          <badge key="lpr_w" tone="accent">
                            watching
                          </badge>
                        ) : null}
                        <spacer key="lpr_sp" grow={1} />
                        {input.onToggleWatchPr ? (
                          <button
                            key="lpr_watch"
                            size="sm"
                            variant="quiet"
                            icon={watching ? "eye-off" : "eye"}
                            onClick={() => input.onToggleWatchPr?.(pr, !watching)}
                          >
                            {watching ? "Stop watching" : "Watch"}
                          </button>
                        ) : null}
                        {input.onUnlinkPr ? (
                          <button
                            key="lpr_unlink"
                            size="sm"
                            variant="quiet"
                            icon="x"
                            onClick={() => input.onUnlinkPr?.(pr)}
                          >
                            Unlink
                          </button>
                        ) : null}
                      </row>
                    </card>
                  );
                })}
              </col>
            ) : null}
            {input.linkedIssues && input.linkedIssues.length > 0 ? (
              <col key="bp_linked_iss" gap="xs">
                {input.linkedIssues.map((iss) => (
                  <row key={`liss_${iss.displayKey}`} gap="xs" align="center">
                    <icon key="li_ic" name="link" tone="muted" />
                    <text key="li_tx" truncate="end" grow={1}>
                      {`${iss.displayKey}${iss.title ? ` · ${iss.title}` : ""}`}
                    </text>
                    {input.onUnlinkIssue ? (
                      <button
                        key="li_un"
                        size="sm"
                        variant="quiet"
                        icon="x"
                        onClick={() => input.onUnlinkIssue?.(iss)}
                      >
                        Unlink
                      </button>
                    ) : null}
                  </row>
                ))}
              </col>
            ) : null}
            <field
              key="bp_pr_field"
              label="Pull Request URL or #number"
              hint="Type a GitHub PR URL or #123, then press Enter to launch a thread on that PR."
            >
              <input
                key="bp_pr_in"
                icon="pr"
                clear
                placeholder="https://github.com/org/repo/pull/123 or #123"
                text={input.prReference}
                cursor={input.prReference.length}
                onEdit={(ev: EditEvent) => {
                  if (!input.onChangePrReference) return;
                  const d = createDraft(input.prReference);
                  applyNativeEdit(d, ev);
                  input.onChangePrReference(d.text);
                }}
                onSend={() => {
                  if (input.prReference.trim().length > 0 && !input.prPreparing) {
                    input.onPreparePr();
                  }
                }}
                onAction={{
                  clear: () => input.onChangePrReference?.(""),
                }}
              />
            </field>
            <row key="bp_mode" gap="xs" align="center" wrap>
              <text key="bp_mlbl" tone="muted">
                Checkout
              </text>
              <tabs
                key="bp_mtabs"
                variant="segmented"
                active={input.prMode}
                items={[
                  { id: "worktree", label: "Isolated worktree" },
                  { id: "local", label: "Current checkout" },
                ]}
                onSelect={(ev) => {
                  if (ev.item === "worktree" || ev.item === "local") {
                    input.onTogglePrMode(ev.item);
                  }
                }}
              />
            </row>
            <row key="bp_pr_btns" gap="xs" align="center">
              <spacer key="bp_psp" grow={1} />
              <button
                key="bp_pr_go"
                size="sm"
                variant="primary"
                icon="pr"
                disabled={input.prReference.trim().length === 0 || input.prPreparing}
                onClick={() => input.onPreparePr()}
              >
                {input.prPreparing ? "Preparing PR…" : "Launch PR thread"}
              </button>
            </row>
          </col>
        )}
      </col>
    </overlay>
  );
}
