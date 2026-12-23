/** @jsxImportSource @stencil-hq/tern */
import type { EditEvent, JSX } from "@stencil-hq/tern";
import type {
  OrchestrationProjectShell,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadShell,
} from "../../t3/contracts.ts";
import { applyNativeEdit, createDraft } from "../composer/draft.ts";
import { withTspProps } from "../tern/tspProps.ts";
import { extractListItemKey, listItemNodeId } from "./modals.tsx";

export function renderRenameThreadModal(input: {
  readonly currentTitle: string;
  readonly draftTitle: string;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onChange: (next: string) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const trimmed = input.draftTitle.trim();
  const canSave = trimmed.length > 0 && !input.saving;

  return withTspProps(
    <overlay
      key="rename_modal"
      side="center"
      variant="sheet"
      size={0.42}
      modal
      head="Rename thread"
      end={
        <button
          key="rn_close"
          size="sm"
          variant="quiet"
          icon="x"
          title="Close (Esc)"
          onClick={() => input.onClose()}
        />
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="rn_root" gap="sm">
        <field key="rn_field" label="Thread title" hint="Press Enter to save, Esc to cancel.">
          <input
            key="rn_in"
            icon="pencil"
            clear
            placeholder={input.currentTitle || "Enter thread title…"}
            text={input.draftTitle}
            cursor={input.draftTitle.length}
            onEdit={(ev: EditEvent) => {
              const d = createDraft(input.draftTitle);
              applyNativeEdit(d, ev);
              input.onChange(d.text);
            }}
            onSend={() => {
              if (canSave) input.onSubmit();
            }}
            onAction={{ clear: () => input.onChange("") }}
          />
        </field>
        {input.error ? (
          <text key="rn_err" tone="error">
            {input.error}
          </text>
        ) : null}
        <row key="rn_foot" gap="xs" align="center">
          <spacer key="rn_sp" grow={1} />
          <button key="rn_cancel" size="sm" variant="quiet" onClick={() => input.onClose()}>
            Cancel
          </button>
          <button
            key="rn_save"
            size="sm"
            variant="primary"
            keys={["enter"]}
            disabled={!canSave ? "Enter a thread title" : undefined}
            busy={input.saving}
            onClick={() => input.onSubmit()}
          >
            {input.saving ? "Renaming…" : "Rename"}
          </button>
        </row>
      </col>
    </overlay>,
    { lightDismiss: true },
  );
}

export function renderSavePlanModal(input: {
  readonly pathText: string;
  readonly cwd: string;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onChange: (next: string) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const canSave = input.pathText.trim().length > 0 && !input.saving;

  return withTspProps(
    <overlay
      key="save_plan_modal"
      side="center"
      variant="sheet"
      size={0.44}
      modal
      head="Save plan to workspace"
      meta={input.cwd.split("/").pop() || input.cwd}
      end={
        <button
          key="sp_close"
          size="sm"
          variant="quiet"
          icon="x"
          title="Close (Esc)"
          onClick={() => input.onClose()}
        />
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="sp_root" gap="sm">
        <field
          key="sp_field"
          label="File path (relative to workspace)"
          hint="Parent folders will be created automatically."
        >
          <input
            key="sp_in"
            icon="save"
            clear
            mono
            placeholder="plan.md"
            text={input.pathText}
            cursor={input.pathText.length}
            onEdit={(ev: EditEvent) => {
              const d = createDraft(input.pathText);
              applyNativeEdit(d, ev);
              input.onChange(d.text);
            }}
            onSend={() => {
              if (canSave) input.onSubmit();
            }}
            onAction={{ clear: () => input.onChange("") }}
          />
        </field>
        {input.error ? (
          <text key="sp_err" tone="error">
            {input.error}
          </text>
        ) : null}
        <row key="sp_foot" gap="xs" align="center">
          <spacer key="sp_sp" grow={1} />
          <button key="sp_cancel" size="sm" variant="quiet" onClick={() => input.onClose()}>
            Cancel
          </button>
          <button
            key="sp_save"
            size="sm"
            variant="primary"
            icon="save"
            keys={["enter"]}
            disabled={!canSave ? "Enter a file path" : undefined}
            busy={input.saving}
            onClick={() => input.onSubmit()}
          >
            {input.saving ? "Saving…" : "Save plan"}
          </button>
        </row>
      </col>
    </overlay>,
    { lightDismiss: true },
  );
}

export function renderConfirmActionModal(input: {
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): JSX.Element {
  return withTspProps(
    <overlay
      key="confirm_modal"
      side="center"
      variant="sheet"
      size={0.4}
      modal
      head={input.title}
      end={
        <button
          key="cf_close"
          size="sm"
          variant="quiet"
          icon="x"
          title="Close (Esc)"
          onClick={() => input.onCancel()}
        />
      }
      onAction={{ close: () => input.onCancel() }}
    >
      <col key="cf_root" gap="sm">
        <text key="cf_body" wrap="word">
          {input.body}
        </text>
        <row key="cf_foot" gap="xs" align="center">
          <spacer key="cf_sp" grow={1} />
          <button key="cf_cancel" size="sm" variant="quiet" onClick={() => input.onCancel()}>
            Cancel
          </button>
          <button
            key="cf_ok"
            size="sm"
            variant={input.danger ? "danger" : "primary"}
            busy={input.busy}
            disabled={input.busy}
            onClick={() => input.onConfirm()}
          >
            {input.confirmLabel}
          </button>
        </row>
      </col>
    </overlay>,
    { lightDismiss: true },
  );
}

const SEARCH_LIST_NODE_ID = "layer.thread_search_sheet.ts_root.ts_scroll.ts_list";

export function renderThreadSearchSheet(input: {
  readonly query: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly result: OrchestrationV2SearchThreadResult | null;
  readonly selectedIndex: number;
  readonly onChangeQuery: (next: string) => void;
  readonly onStep: (delta: -1 | 1) => void;
  readonly onSelectIndex: (index: number) => void;
  readonly onCopySnippet: (snippet: string) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const matches = input.result?.matches ?? (input.result?.match ? [input.result.match] : []);
  const total = input.result?.totalMatches ?? input.result?.total ?? matches.length;
  const activeIdx =
    total > 0
      ? Math.max(0, Math.min(total - 1, input.result?.activeIndex ?? input.selectedIndex))
      : 0;

  return withTspProps(
    <overlay
      key="thread_search_sheet"
      side="right"
      variant="edge"
      size={0.44}
      modal
      head="Find in thread"
      meta={input.query.trim().length > 0 && total > 0 ? `${activeIdx + 1} of ${total}` : undefined}
      end={
        <button
          key="ts_close"
          size="sm"
          variant="quiet"
          keys={["esc"]}
          onClick={() => input.onClose()}
        >
          Close
        </button>
      }
      foot={
        <row key="ts_foot" gap="xs" align="center">
          <text key="ts_hint" role="t3.kbd.hint" tone="muted">
            Enter next match · Click match to copy snippet · Esc close
          </text>
        </row>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="ts_root" gap="sm" grow={1}>
        <row key="ts_bar" gap="xs" align="center">
          <input
            key="ts_q"
            icon="search"
            clear
            grow={1}
            placeholder="Search full thread history…"
            text={input.query}
            cursor={input.query.length}
            onEdit={(ev: EditEvent) => {
              const d = createDraft(input.query);
              applyNativeEdit(d, ev);
              input.onChangeQuery(d.text);
            }}
            onSend={() => {
              if (total > 0) input.onStep(1);
            }}
            onAction={{ clear: () => input.onChangeQuery("") }}
          />
          {total > 1 ? (
            <>
              <button
                key="ts_prev"
                size="sm"
                variant="quiet"
                icon="arrow-up"
                title="Previous match"
                onClick={() => input.onStep(-1)}
              />
              <button
                key="ts_next"
                size="sm"
                variant="quiet"
                icon="arrow-down"
                title="Next match"
                onClick={() => input.onStep(1)}
              />
            </>
          ) : null}
        </row>

        {input.error ? (
          <text key="ts_err" tone="error">
            {input.error}
          </text>
        ) : input.loading ? (
          <skeleton key="ts_skel" shape="rows" rows={5} />
        ) : input.query.trim().length === 0 ? (
          <empty
            key="ts_idle"
            title="Search this thread"
            text="Type keywords to search across all turns, including earlier history."
          />
        ) : matches.length === 0 ? (
          <empty
            key="ts_none"
            title="No matches"
            text={`Nothing matched "${input.query.trim()}" in this thread.`}
          />
        ) : (
          <scroll key="ts_scroll" grow={1}>
            <list
              key="ts_list"
              selected={listItemNodeId(SEARCH_LIST_NODE_ID, `m_${activeIdx}`)}
              onSelect={(ev) => {
                const key = extractListItemKey(SEARCH_LIST_NODE_ID, ev.item);
                const idx = Number(key.replace(/^m_/, ""));
                if (Number.isFinite(idx)) input.onSelectIndex(idx);
              }}
              onActivate={(ev) => {
                const key = extractListItemKey(SEARCH_LIST_NODE_ID, ev.item);
                const idx = Number(key.replace(/^m_/, ""));
                const hit = matches[Number.isFinite(idx) ? idx : 0];
                if (hit?.snippet) input.onCopySnippet(hit.snippet);
              }}
            >
              {matches.map((m, idx) => {
                const snip = (m.snippet ?? "").trim().replace(/\s+/g, " ") || m.itemId;
                return (
                  <item
                    key={`m_${idx}`}
                    label={snip.slice(0, 96)}
                    detail={`Match ${idx + 1} of ${total}`}
                    icon="message"
                    tone={idx === activeIdx ? "accent" : undefined}
                  />
                );
              })}
            </list>
          </scroll>
        )}
      </col>
    </overlay>,
    { lightDismiss: true },
  );
}

const ARCHIVED_LIST_NODE_ID = "layer.archived_threads_sheet.ar_root.ar_scroll.ar_list";

export function renderArchivedThreadsModal(input: {
  readonly threads: readonly OrchestrationV2ThreadShell[];
  readonly projects: readonly OrchestrationProjectShell[];
  readonly query: string;
  readonly selectedId: string | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onChangeQuery: (next: string) => void;
  readonly onSelect: (id: string) => void;
  readonly onUnarchive: (thread: OrchestrationV2ThreadShell) => void;
  readonly onRequestDelete: (thread: OrchestrationV2ThreadShell) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const projectsById = new Map(input.projects.map((p) => [p.id, p.title]));
  const q = input.query.trim().toLowerCase();
  const filtered = input.threads.filter((t) => {
    if (q.length === 0) return true;
    const proj = projectsById.get(t.projectId) ?? "";
    return `${t.title} ${proj} ${t.branch ?? ""}`.toLowerCase().includes(q);
  });
  const selected = filtered.find((t) => t.id === input.selectedId) ?? filtered[0] ?? null;

  return withTspProps(
    <overlay
      key="archived_threads_sheet"
      side="right"
      variant="edge"
      size={0.46}
      modal
      head="Archived threads"
      meta={input.loading ? "Loading…" : `${filtered.length} archived`}
      end={
        <button
          key="ar_close"
          size="sm"
          variant="quiet"
          keys={["esc"]}
          onClick={() => input.onClose()}
        >
          Close
        </button>
      }
      foot={
        <row key="ar_foot" gap="xs" align="center">
          <text key="ar_hint" role="t3.kbd.hint" tone="muted">
            Enter unarchives & opens
          </text>
          <spacer key="ar_sp" grow={1} />
          {selected ? (
            <>
              <button
                key="ar_del"
                size="sm"
                variant="danger"
                icon="trash"
                onClick={() => input.onRequestDelete(selected)}
              >
                Delete…
              </button>
              <button
                key="ar_unarch"
                size="sm"
                variant="primary"
                icon="undo"
                onClick={() => input.onUnarchive(selected)}
              >
                Unarchive
              </button>
            </>
          ) : null}
        </row>
      }
      onAction={{ close: () => input.onClose() }}
    >
      <col key="ar_root" gap="sm" grow={1}>
        <input
          key="ar_q"
          icon="search"
          clear
          placeholder="Filter archived threads…"
          text={input.query}
          cursor={input.query.length}
          onEdit={(ev: EditEvent) => {
            const d = createDraft(input.query);
            applyNativeEdit(d, ev);
            input.onChangeQuery(d.text);
          }}
          onAction={{ clear: () => input.onChangeQuery("") }}
        />

        {input.error ? (
          <text key="ar_err" tone="error">
            {input.error}
          </text>
        ) : input.loading ? (
          <skeleton key="ar_skel" shape="rows" rows={6} />
        ) : filtered.length === 0 ? (
          <empty
            key="ar_empty"
            title={q.length > 0 ? "No matching archived threads" : "No archived threads"}
            text={
              q.length > 0
                ? `No archived threads match "${input.query.trim()}".`
                : "Archived threads appear here so you can restore or permanently delete them."
            }
          />
        ) : (
          <scroll key="ar_scroll" grow={1}>
            <list
              key="ar_list"
              selected={selected ? listItemNodeId(ARCHIVED_LIST_NODE_ID, selected.id) : undefined}
              onSelect={(ev) => input.onSelect(extractListItemKey(ARCHIVED_LIST_NODE_ID, ev.item))}
              onActivate={(ev) => {
                const id = extractListItemKey(ARCHIVED_LIST_NODE_ID, ev.item);
                const hit = filtered.find((t) => t.id === id);
                if (hit) input.onUnarchive(hit);
              }}
            >
              {filtered.slice(0, 80).map((t) => {
                const proj = projectsById.get(t.projectId) ?? "No project";
                const detail = [proj, t.branch].filter(Boolean).join(" · ");
                return (
                  <item
                    key={t.id}
                    label={t.title}
                    detail={detail}
                    icon="inbox"
                    value={t.archivedAt ? "archived" : undefined}
                  />
                );
              })}
            </list>
          </scroll>
        )}
      </col>
    </overlay>,
    { lightDismiss: true },
  );
}
