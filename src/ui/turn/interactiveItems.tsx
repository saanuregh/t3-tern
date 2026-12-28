import { type AgentStatus, type ChecklistStatus, type JSX, type Status } from "@stencil-hq/tern";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "../../t3/contracts.ts";
import { extractSubagentTitle } from "../composer/ompDock.tsx";
import { compactSingleLineTarget } from "./media.tsx";
import {
  isRuntimeRequestTurnItemPending,
  type TurnItemRenderCallbacks,
} from "./renderTurnItem.tsx";

export interface InteractiveTurnItemContext {
  readonly key: string;
  readonly time: string | undefined;
  readonly cb: TurnItemRenderCallbacks;
  readonly mapToolStatus: (status: string) => Status;
  readonly mapAgentStatus: (status: string) => AgentStatus;
  readonly mapChecklistStatus: (status: string) => ChecklistStatus;
  readonly computeToolTiming: (item: {
    readonly status?: string;
    readonly startedAt?: unknown;
    readonly completedAt?: unknown;
    readonly updatedAt?: unknown;
  }) => { readonly age?: number; readonly took?: number; readonly at?: number };
  readonly truncateText: (text: string, maxChars: number) => string;
}

export function renderInteractiveTurnItem(
  row: OrchestrationV2ProjectedTurnItem,
  item: OrchestrationV2TurnItem,
  ctx: InteractiveTurnItemContext,
): JSX.Element | null {
  const { key, time, cb } = ctx;

  switch (item.type) {
    case "approval_request": {
      const isPending = isRuntimeRequestTurnItemPending(item, cb.pendingRuntimeRequestIds);
      if (isPending && cb.deferPendingRequestsToDock) {
        return null;
      }
      const rawCmd = item.command?.trim();
      const isCmd = Boolean(rawCmd) || item.requestKind === "command";
      const isLongOrMultilineCmd =
        Boolean(rawCmd) && (rawCmd!.includes("\n") || rawCmd!.length > 72);
      const headerTarget = compactSingleLineTarget(
        isLongOrMultilineCmd
          ? (item.summary ?? item.prompt ?? item.detail ?? rawCmd ?? item.requestKind)
          : (rawCmd ?? item.summary ?? item.prompt ?? item.detail ?? item.requestKind),
        72,
      );
      const approvedChip =
        item.decision === "accept"
          ? ("once" as const)
          : item.decision === "acceptForSession"
            ? ("session" as const)
            : item.decision === "decline" || item.decision === "cancel"
              ? ("denied" as const)
              : undefined;
      if (!isPending) {
        const isExpired = (item.status as string) === "expired";
        return (
          <tool
            key={key}
            name={isCmd ? "bash" : undefined}
            title={isCmd ? "Run" : "Approval"}
            target={headerTarget}
            targetKind={isCmd && !isLongOrMultilineCmd ? "command" : undefined}
            status={isExpired ? "done" : ctx.mapToolStatus(item.status)}
            approved={approvedChip}
            expired={isExpired || undefined}
            note={isExpired ? "timed out" : undefined}
            frame="inline"
          />
        );
      }
      const askText =
        item.reason?.trim() ||
        (item.prompt && item.prompt.trim() !== headerTarget ? item.prompt.trim() : undefined) ||
        "Allow this action?";
      if (cb.pendingInDock) {
        const heading = isCmd
          ? `Run: ${headerTarget ?? "command"}`
          : headerTarget || "Permission required";
        const showReason =
          Boolean(item.reason?.trim()) &&
          item.reason!.trim() !== heading &&
          item.reason!.trim() !== headerTarget;
        return (
          <col key={key} role="t3.ap.panel" gap="none">
            <col key="body" role="t3.ap.body" gap="sm">
              <text key="title" role="t3.ap.title" wrap="word">
                {heading}
              </text>
              {showReason ? (
                <text key="reason" role="t3.ap.reason" tone="muted" wrap="word">
                  {item.reason!.trim()}
                </text>
              ) : null}
              {rawCmd ? (
                <code key="cmd" role="t3.ap.code" lang="bash">
                  {ctx.truncateText(rawCmd, 2000)}
                </code>
              ) : null}
            </col>
            <row key="foot" role="t3.ap.foot" gap="sm" align="center">
              <spacer key="sp" grow={1} />
              <button
                key="deny"
                size="sm"
                variant="default"
                onClick={() => cb.onApprovalDecision(item.requestId, "decline")}
              >
                Deny
              </button>
              <button
                key="session"
                size="sm"
                variant="default"
                onClick={() => cb.onApprovalDecision(item.requestId, "acceptForSession")}
              >
                Allow for session
              </button>
              <button
                key="once"
                size="sm"
                variant="primary"
                onClick={() => cb.onApprovalDecision(item.requestId, "accept")}
              >
                Allow once
              </button>
            </row>
          </col>
        );
      }
      return (
        <tool
          key={key}
          name={isCmd ? "bash" : undefined}
          title={isCmd ? "Run" : "Approval"}
          target={headerTarget}
          targetKind={isCmd && !isLongOrMultilineCmd ? "command" : undefined}
          status="ask"
          confirm="card"
          ask={{
            text: askText,
            allow: "Allow once",
            always: "Allow session",
            deny: "Deny",
          }}
          onAction={{
            allow: () => cb.onApprovalDecision(item.requestId, "accept"),
            always: () => cb.onApprovalDecision(item.requestId, "acceptForSession"),
            deny: () => cb.onApprovalDecision(item.requestId, "decline"),
          }}
        >
          {isLongOrMultilineCmd && rawCmd ? (
            <code key="ask_cmd" lang="bash">
              {ctx.truncateText(rawCmd, 2000)}
            </code>
          ) : null}
        </tool>
      );
    }

    case "user_input_request": {
      const isPending = isRuntimeRequestTurnItemPending(item, cb.pendingRuntimeRequestIds);
      if (isPending && cb.deferPendingRequestsToDock) {
        return null;
      }
      const draftAnswers = cb.questionDrafts.get(item.requestId) ?? {};
      if (!isPending) {
        const resolvedAnswers = item.answers ?? {};
        const isExpired =
          (item.status as string) === "expired" && Object.keys(resolvedAnswers).length === 0;
        if (isExpired) {
          return (
            <tool
              key={key}
              title="Questions"
              status="done"
              expired
              note="timed out"
              frame="inline"
            />
          );
        }
        const qaItems = item.questions.map((q) => {
          const raw = resolvedAnswers[q.id];
          const val = Array.isArray(raw) ? raw.join(", ") : typeof raw === "string" ? raw : "—";
          return { k: q.header || q.question, v: val };
        });
        const firstAns = qaItems[0]?.v && qaItems[0].v !== "—" ? qaItems[0].v : undefined;
        const collapsed = cb.collapsedOverrides.get(key) ?? true;
        return (
          <tool
            key={key}
            title="Questions"
            target={firstAns ? compactSingleLineTarget(firstAns, 60) : undefined}
            meta={[`${item.questions.length} answered`]}
            status={ctx.mapToolStatus(item.status)}
            frame={qaItems.length > 0 ? "card" : "inline"}
            collapsible={qaItems.length > 0}
            collapsed={collapsed}
            onToggle={(ev) => cb.onToggleCollapse(key, ev.collapsed ?? !collapsed)}
          >
            {qaItems.length > 0 ? <kv key="qa" items={qaItems} /> : null}
          </tool>
        );
      }
      if (item.questions.length === 0) return null;
      const currentStep = Math.max(
        0,
        Math.min(item.questions.length - 1, cb.questionSteps?.get(item.requestId) ?? 0),
      );
      const activeQuestion = item.questions[currentStep]!;
      const isPrimaryQ =
        typeof cb.primaryPendingAskId === "string" &&
        cb.primaryPendingAskId.startsWith(`${item.requestId}:`);
      const composerText = isPrimaryQ ? (cb.composerDraftText ?? "").trim() : "";
      const hasComposerCustom =
        activeQuestion.allowCustomAnswer !== false &&
        composerText.length > 0 &&
        !/^[1-9]$/.test(composerText);
      const isMulti = activeQuestion.multiSelect === true;
      const rawSelected = draftAnswers[activeQuestion.id];
      const selectedValues: readonly string[] = Array.isArray(rawSelected)
        ? rawSelected.map((entry) => String(entry))
        : typeof rawSelected === "string" && rawSelected.length > 0
          ? [rawSelected]
          : [];
      const headerLabel =
        activeQuestion.header && activeQuestion.header.trim().length > 0
          ? activeQuestion.header.trim()
          : item.questions.length > 1
            ? `Question ${currentStep + 1}`
            : "Question";
      const collapseKey = `q_panel:${item.requestId}:${activeQuestion.id}`;
      const collapsed = cb.collapsedOverrides.get(collapseKey) ?? false;

      return (
        <col key={key} role="t3.q.panel" gap="none">
          <row key="head" role="t3.q.head" gap="xs" align="center">
            <row
              key="toggle"
              role="t3.q.head_toggle"
              gap="xs"
              align="center"
              grow={1}
              onClick={() => cb.onToggleCollapse(collapseKey, !collapsed)}
            >
              <text key="hdr" role="t3.q.hdr" tone="muted">
                {headerLabel}
              </text>
              {collapsed ? (
                <>
                  <text key="sep" role="t3.q.sep" tone="muted">
                    ·
                  </text>
                  <text key="snip" role="t3.q.snip" tone="muted" grow={1} truncate="end">
                    {activeQuestion.question}
                  </text>
                </>
              ) : (
                <spacer key="sp" grow={1} />
              )}
              {item.questions.length > 1 ? (
                <text key="cnt" role="t3.q.cnt" tone="muted">
                  {`${currentStep + 1}/${item.questions.length}`}
                </text>
              ) : null}
              <icon key="chev" name={collapsed ? "chev-r" : "chev"} />
            </row>
            {item.dismissible && cb.onQuestionDismiss ? (
              <button
                key="dismiss"
                role="t3.q.dismiss"
                size="sm"
                variant="quiet"
                icon="x"
                title="Dismiss question without answering"
                onClick={() => cb.onQuestionDismiss?.(item.requestId)}
              />
            ) : null}
          </row>
          {!collapsed ? (
            <col key="body" role="t3.q.body" gap="xs">
              <text key="prompt" role="t3.q.prompt" wrap="word">
                {activeQuestion.question}
              </text>
              {activeQuestion.options.length > 0 ? (
                <col key="opts" role="t3.q.options" gap="none">
                  {activeQuestion.options.map((opt, idx) => {
                    const optValue = opt.value ?? opt.label;
                    const isSelected =
                      (isMulti || !hasComposerCustom) && selectedValues.includes(optValue);
                    const cleanDesc =
                      opt.description &&
                      opt.description.trim().length > 0 &&
                      opt.description.trim() !== opt.label.trim()
                        ? opt.description.trim()
                        : undefined;
                    const cleanPreview =
                      opt.preview && opt.preview.trim().length > 0 ? opt.preview.trim() : undefined;
                    return (
                      <row
                        key={`opt_${idx}`}
                        role={isSelected ? "t3.q.opt-on" : "t3.q.opt"}
                        gap="sm"
                        align="start"
                        onClick={() => {
                          if (hasComposerCustom) {
                            cb.onConsumeComposerDraft?.();
                          }
                          if (isMulti) {
                            const next = isSelected
                              ? selectedValues.filter((v) => v !== optValue)
                              : [...selectedValues, optValue];
                            cb.onQuestionChange(item.requestId, activeQuestion.id, next);
                          } else {
                            cb.onQuestionChange(item.requestId, activeQuestion.id, optValue);
                            if (currentStep + 1 < item.questions.length) {
                              cb.onQuestionStep?.(item.requestId, currentStep + 1);
                            } else {
                              cb.onQuestionSubmit(item.requestId, {
                                ...draftAnswers,
                                [activeQuestion.id]: optValue,
                              });
                            }
                          }
                        }}
                      >
                        <row
                          key="mk"
                          role={
                            isMulti
                              ? isSelected
                                ? "t3.q.check-on"
                                : "t3.q.check"
                              : isSelected
                                ? "t3.q.radio-on"
                                : "t3.q.radio"
                          }
                          align="center"
                        >
                          {isMulti ? (
                            isSelected ? (
                              <icon key="ic" name="check" />
                            ) : (
                              <text key="sp" role="t3.q.mk_sp">
                                {"\u00a0"}
                              </text>
                            )
                          ) : (
                            <text key="dot" role={isSelected ? "t3.q.dot" : "t3.q.mk_sp"}>
                              {"\u00a0"}
                            </text>
                          )}
                        </row>
                        <col key="txt" role="t3.q.text" grow={1} gap="none">
                          <text key="lbl" role="t3.q.label" wrap="word">
                            {opt.label}
                          </text>
                          {cleanDesc ? (
                            <text key="desc" role="t3.q.desc" tone="muted" wrap="word">
                              {cleanDesc}
                            </text>
                          ) : null}
                          {cleanPreview ? (
                            <text key="prev" role="t3.q.preview" tone="muted" wrap="word">
                              {cleanPreview}
                            </text>
                          ) : null}
                        </col>
                        {idx < 9 ? (
                          <row key="kwrap" role="t3.q.key" align="center">
                            <kbd key="k" keys={[String(idx + 1)]} />
                          </row>
                        ) : null}
                      </row>
                    );
                  })}
                </col>
              ) : null}
            </col>
          ) : null}
        </col>
      );
    }

    case "todo_list": {
      return (
        <checklist
          key={key}
          note={item.explanation}
          phases={[
            {
              id: item.planId,
              title: "Tasks",
              items: item.steps.map((step, idx) => ({
                id: step.id ?? `s${idx}`,
                text: step.text,
                status: ctx.mapChecklistStatus(step.status),
              })),
            },
          ]}
        />
      );
    }

    case "proposed_plan": {
      const comments = cb.planComments?.get(row.sourceItemId) ?? [];
      const editedMarkdown = cb.planEdits?.get(row.sourceItemId);
      const activeMarkdown = editedMarkdown ?? item.markdown;
      const isEdited = editedMarkdown !== undefined && editedMarkdown !== item.markdown;
      const useDoc = cb.supportsDocNode === true;
      const isPrimaryPlan = cb.primaryPendingAskId === `plan:${row.sourceItemId}`;
      const lineCount = activeMarkdown.split("\n").length;
      const isLongPlan = lineCount > 18;
      const collapseKey = `plan_collapse:${row.sourceItemId}`;
      const isCollapsed = isLongPlan && (cb.collapsedOverrides.get(collapseKey) ?? false);
      const previewMarkdown = isCollapsed
        ? `${activeMarkdown.split("\n").slice(0, 12).join("\n")}\n\n_… ${lineCount - 12} more lines_`
        : activeMarkdown;
      return (
        <card
          key={key}
          head="Proposed plan"
          meta={isEdited ? "Edited" : undefined}
          tone="accent"
          end={
            <buttons key="ptools" size="sm">
              {isEdited && cb.onPlanResetEdit ? (
                <button
                  key="reset_plan"
                  size="sm"
                  variant="quiet"
                  icon="undo"
                  title="Discard inline edits and restore original plan"
                  onClick={() => cb.onPlanResetEdit?.(row.sourceItemId)}
                >
                  Reset
                </button>
              ) : null}
              {cb.onCopyText ? (
                <button
                  key="copy_plan"
                  size="sm"
                  variant="quiet"
                  icon="copy"
                  title="Copy plan markdown"
                  onClick={() => cb.onCopyText?.(activeMarkdown)}
                >
                  Copy
                </button>
              ) : null}
              {cb.onSavePlan ? (
                <button
                  key="save_plan"
                  size="sm"
                  variant="quiet"
                  icon="save"
                  title="Save plan to a file in the workspace"
                  onClick={() => cb.onSavePlan?.(activeMarkdown)}
                >
                  Save…
                </button>
              ) : null}
              {isLongPlan ? (
                <button
                  key="fold_plan"
                  size="sm"
                  variant="quiet"
                  icon={isCollapsed ? "chev" : "chev-up"}
                  title={isCollapsed ? "Expand full plan" : "Collapse long plan"}
                  onClick={() => cb.onToggleCollapse(collapseKey, !isCollapsed)}
                >
                  {isCollapsed ? "Expand" : "Collapse"}
                </button>
              ) : null}
            </buttons>
          }
        >
          <col key="pc" gap="sm">
            {useDoc && !isCollapsed ? (
              <doc
                key="plan_doc"
                text={activeMarkdown}
                edit={Boolean(cb.onPlanEdit)}
                comment
                comments={comments.map((c) => ({
                  id: c.id,
                  quote: c.quote,
                  ...(c.at !== undefined ? { at: c.at } : {}),
                  note: c.note,
                }))}
                aria="Proposed plan"
                onChange={(ev) => {
                  if (typeof ev.text === "string") {
                    cb.onPlanEdit?.(row.sourceItemId, ev.text, item.markdown);
                  }
                }}
                onEditing={(ev) => cb.onPlanEditingChange?.(row.sourceItemId, Boolean(ev.on))}
                onComment={(ev) => cb.onPlanComment?.(row.sourceItemId, ev)}
                onUncomment={(ev) => cb.onPlanUncomment?.(row.sourceItemId, ev)}
              />
            ) : (
              <md
                key="md"
                icons
                cwd={!cb.isRemote && cb.cwd ? cb.cwd : undefined}
                run={cb.isRemote ? false : undefined}
              >
                {previewMarkdown}
              </md>
            )}
            {cb.onImplementPlan || (comments.length > 0 && cb.onSendPlanComments) ? (
              <row key="pbar" gap="sm" align="center" wrap>
                <buttons key="pbtns">
                  {comments.length > 0 && cb.onSendPlanComments ? (
                    <button
                      key="send_comments"
                      size="sm"
                      variant="primary"
                      icon="message"
                      keys={isPrimaryPlan ? ["ctrl", "1"] : undefined}
                      onClick={() =>
                        cb.onSendPlanComments?.(
                          row.sourceItemId,
                          activeMarkdown,
                          comments,
                          isEdited,
                        )
                      }
                    >
                      {`Send ${comments.length} comment${comments.length === 1 ? "" : "s"}`}
                    </button>
                  ) : null}
                  {cb.onImplementPlan ? (
                    <button
                      key="impl"
                      size="sm"
                      variant={comments.length > 0 ? "default" : "primary"}
                      icon="play"
                      keys={
                        isPrimaryPlan
                          ? comments.length > 0
                            ? ["ctrl", "2"]
                            : ["ctrl", "1"]
                          : undefined
                      }
                      onClick={() => cb.onImplementPlan?.(activeMarkdown, isEdited)}
                    >
                      {isEdited ? "Implement edited plan" : "Implement plan"}
                    </button>
                  ) : null}
                </buttons>
                {useDoc && !isCollapsed && comments.length === 0 ? (
                  <text key="phint" tone="muted">
                    {cb.onPlanEdit
                      ? "Double-click to edit · Select text to comment"
                      : "Select text to add margin comments"}
                  </text>
                ) : null}
              </row>
            ) : null}
          </col>
        </card>
      );
    }

    case "subagent": {
      const childId = item.childThreadId;
      const remote = item.remoteChild ?? null;
      const timing = ctx.computeToolTiming(item);
      const subModel =
        typeof (item as { readonly model?: unknown }).model === "string"
          ? ((item as { readonly model?: string }).model ?? undefined)
          : undefined;
      const stats =
        timing.age !== undefined || timing.took !== undefined
          ? {
              ...(timing.age !== undefined ? { age: timing.age } : {}),
              ...(timing.took !== undefined ? { took: timing.took } : {}),
            }
          : undefined;
      const baseName = extractSubagentTitle(
        item.prompt,
        item.origin === "app_owned" ? "Subagent" : item.driver,
        remote?.title,
      );
      const cleanName = remote ? `${baseName} · ${remote.label}` : baseName;
      return (
        <agent
          key={key}
          name={cleanName}
          task={ctx.truncateText(item.prompt, 240)}
          status={ctx.mapAgentStatus(item.status)}
          model={subModel}
          stats={stats}
          onClick={
            childId
              ? () => cb.onOpenSubagentThread(childId)
              : remote && cb.onOpenRemoteSubagent
                ? () => cb.onOpenRemoteSubagent?.(remote)
                : undefined
          }
        >
          {item.result ? <md key="res">{ctx.truncateText(item.result, 2000)}</md> : null}
        </agent>
      );
    }

    case "secret_request": {
      const isPending = item.secretStatus === "pending";
      if (isPending && cb.deferPendingRequestsToDock) {
        return null;
      }
      const target = compactSingleLineTarget(item.label, 72);
      if (!isPending) {
        const isExpired = item.secretStatus === "expired";
        return (
          <tool
            key={key}
            name="secret"
            title="Secret"
            target={target}
            meta={isExpired ? undefined : [item.secretStatus]}
            status={isExpired ? "done" : item.secretStatus === "saved" ? "done" : "cancelled"}
            approved={isExpired ? undefined : item.secretStatus === "saved" ? "once" : "denied"}
            expired={isExpired || undefined}
            note={isExpired ? "timed out" : undefined}
            frame="inline"
          />
        );
      }

      const fieldCount = item.fields?.length ?? 1;
      const askReason = item.reason?.trim()
        ? `${item.reason.trim()} — saved encrypted in OS keyring (${fieldCount} field${fieldCount === 1 ? "" : "s"}).`
        : `Opens a masked sheet (${fieldCount} field${fieldCount === 1 ? "" : "s"}) — never typed into chat.`;
      const hasSafeUrl = Boolean(item.url && /^https?:\/\//i.test(item.url) && cb.onOpenUrl);
      return (
        <tool
          key={key}
          name="secret"
          title="Secret"
          target={target}
          status="ask"
          confirm="card"
          ask={{
            text: askReason,
            allow: "Enter secret…",
            always: false,
            deny: "Decline",
          }}
          tools={hasSafeUrl ? [{ id: "open-url", label: "Open page" }] : undefined}
          onAction={{
            allow: () => cb.onOpenSecretSheet?.(item.id),
            deny: () => cb.onAnswerSecretRequest?.(item.id, { type: "decline" }),
            ...(hasSafeUrl ? { "open-url": () => cb.onOpenUrl?.(item.url!) } : {}),
          }}
        />
      );
    }

    case "handoff": {
      const heading = item.title?.trim() || "Context handoff";
      const target = compactSingleLineTarget(item.toModel ?? item.toProviderInstanceId, 72);
      const isLive = item.status === "running" || item.status === "pending";
      if (isLive) {
        const timing = ctx.computeToolTiming(item);
        return (
          <tool
            key={key}
            name="handoff"
            title={heading === "Recovered context" ? "Recovering context…" : "Handing off context…"}
            target={target}
            status="running"
            age={timing.age}
            frame="inline"
          />
        );
      }
      const detailParts = [
        target,
        item.summary ? ctx.truncateText(item.summary, 100) : null,
      ].filter((p): p is string => Boolean(p));
      const label =
        detailParts.length > 0
          ? [heading, { t: ` · ${detailParts.join(" — ")}`, s: ["muted"] }]
          : heading;
      return (
        <rule
          key={key}
          variant="line"
          icon="handoff"
          label={label as unknown as string}
          time={time}
        />
      );
    }

    case "handoff_request": {
      const target =
        compactSingleLineTarget(
          item.acceptedLabel ?? item.label ?? item.environmentId ?? "Remote machine",
          72,
        ) ?? "Remote machine";
      const isPending = item.handoffStatus === "pending";
      if (isPending && cb.onHandoffDecision) {
        const canStart = Boolean(item.environmentId);
        return (
          <tool
            key={key}
            name="handoff"
            title="Handoff"
            target={target}
            status="ask"
            confirm="strip"
            ask={{
              text: item.continuationPrompt?.trim() || `Continue this thread on ${target}?`,
              allow: canStart ? "Handoff" : "Cancel",
              deny: "Cancel",
            }}
            onAction={{
              allow: () =>
                canStart
                  ? cb.onHandoffDecision?.(item.id, "start", item.environmentId, item.projectId)
                  : cb.onHandoffDecision?.(item.id, "cancel"),
              deny: () => cb.onHandoffDecision?.(item.id, "cancel"),
            }}
          />
        );
      }
      const isExpired = item.handoffStatus === "expired" && !item.failure;
      return (
        <tool
          key={key}
          name="handoff"
          title="Thread handoff"
          target={target}
          meta={isExpired ? undefined : [item.handoffStatus]}
          status={
            isExpired
              ? "done"
              : item.handoffStatus === "accepted"
                ? "done"
                : isPending
                  ? "running"
                  : "cancelled"
          }
          expired={isExpired || undefined}
          note={isExpired ? "timed out" : undefined}
          frame="inline"
        >
          {item.failure ? (
            <text key="hf_err" tone="error">
              {item.failure}
            </text>
          ) : null}
        </tool>
      );
    }

    case "fork": {
      const sourceThreadId = item.source.type === "run" ? item.source.threadId : undefined;
      return (
        <tool
          key={key}
          title="Forked thread"
          status="done"
          frame="inline"
          tools={sourceThreadId ? [{ id: "open-src", label: "Open source thread" }] : undefined}
          onAction={
            sourceThreadId
              ? { "open-src": () => cb.onOpenSubagentThread(sourceThreadId) }
              : undefined
          }
        />
      );
    }

    case "thread_created": {
      return (
        <tool
          key={key}
          title="Created thread"
          target={compactSingleLineTarget(item.targetModel, 72)}
          status="done"
          frame="inline"
          tools={[{ id: "open-thr", label: "Open thread" }]}
          onAction={{ "open-thr": () => cb.onOpenSubagentThread(item.targetThreadId) }}
        />
      );
    }

    case "link_request": {
      const target =
        compactSingleLineTarget(
          item.linkedLabel ?? item.label ?? item.hint ?? item.url ?? "Remote machine",
          72,
        ) ?? "Remote machine";
      const isPending = item.linkStatus === "pending";
      if (isPending && cb.onLinkDecision) {
        const canUseExisting = Boolean(item.environmentId);
        return (
          <tool
            key={key}
            name="link"
            title="Link machine"
            target={target}
            status="ask"
            confirm="strip"
            ask={{
              text:
                item.reason?.trim() ||
                (canUseExisting
                  ? `Link ${target} to this environment?`
                  : `Link ${target} (use t3-tern env add to pair a new host, or decline here)`),
              allow: canUseExisting ? "Link" : "Decline",
              deny: "Decline",
            }}
            onAction={{
              allow: () =>
                canUseExisting
                  ? cb.onLinkDecision?.(item.id, "use-existing", item.environmentId)
                  : cb.onLinkDecision?.(item.id, "decline"),
              deny: () => cb.onLinkDecision?.(item.id, "decline"),
            }}
          />
        );
      }
      const isExpired = item.linkStatus === "expired";
      return (
        <tool
          key={key}
          name="link"
          title="Environment link"
          target={target}
          meta={isExpired ? undefined : [item.linkStatus]}
          status={
            isExpired
              ? "done"
              : item.linkStatus === "linked"
                ? "done"
                : isPending
                  ? "running"
                  : "cancelled"
          }
          expired={isExpired || undefined}
          note={isExpired ? "timed out" : undefined}
          frame="inline"
        />
      );
    }

    case "feedback_request": {
      const isPending = item.feedbackStatus === "pending";
      if (isPending && cb.onAnswerFeedbackRequest) {
        const subject = item.preview?.subject?.trim();
        return (
          <tool
            key={key}
            name="feedback"
            title="Feedback"
            target="T3 team"
            status="ask"
            confirm="strip"
            ask={{
              text: subject || "Send feedback report to the T3 team?",
              allow: "Send",
              deny: "Decline",
            }}
            onAction={{
              allow: () => cb.onAnswerFeedbackRequest?.(item.id, "send"),
              deny: () => cb.onAnswerFeedbackRequest?.(item.id, "decline"),
            }}
          />
        );
      }
      const isExpired = item.feedbackStatus === "expired";
      return (
        <tool
          key={key}
          name="feedback"
          title="Feedback"
          target="T3 team"
          meta={isExpired ? undefined : [item.feedbackStatus]}
          status={
            isExpired
              ? "done"
              : item.feedbackStatus === "sent"
                ? "done"
                : isPending
                  ? "running"
                  : "cancelled"
          }
          expired={isExpired || undefined}
          note={isExpired ? "timed out" : undefined}
          frame="inline"
        />
      );
    }

    case "notification": {
      const title =
        item.source.kind === "subagent" || item.source.kind === "delegated_task"
          ? "Subagent update"
          : item.source.kind === "monitor"
            ? "Monitor update"
            : item.source.kind === "command" || item.source.kind === "background_task"
              ? "Command update"
              : "Notification";
      const childThreadId = item.source.kind === "subagent" ? item.source.childThreadId : undefined;
      const summaryLine = compactSingleLineTarget(item.summary, 72);
      const summaryTruncated = Boolean(summaryLine) && summaryLine !== item.summary.trim();
      const bodyText = item.detail ? item.detail : summaryTruncated ? item.summary : null;
      return (
        <tool
          key={key}
          title={title}
          target={summaryLine}
          status={
            item.outcome === "failed"
              ? "error"
              : item.outcome === "cancelled"
                ? "cancelled"
                : "done"
          }
          frame="inline"
          tools={childThreadId ? [{ id: "open-child", label: "Open subagent thread" }] : undefined}
          onAction={
            childThreadId
              ? { "open-child": () => cb.onOpenSubagentThread(childThreadId) }
              : undefined
          }
        >
          {bodyText ? <md key="nd">{ctx.truncateText(bodyText, 1200)}</md> : null}
        </tool>
      );
    }

    case "context_handoff": {
      const detail = item.summary ?? item.message ?? item.reason ?? item.text;
      return (
        <rule
          key={key}
          variant="line"
          icon="compaction"
          label={detail ? `Context handoff · ${ctx.truncateText(detail, 100)}` : "Context handoff"}
          time={time}
        />
      );
    }

    case "status_notice":
    case "note": {
      const detail = item.message ?? item.text ?? item.summary ?? item.reason;
      if (!detail) return null;
      return (
        <rule
          key={key}
          variant="line"
          icon="info"
          label={ctx.truncateText(detail, 120)}
          time={time}
        />
      );
    }

    default:
      return null;
  }
}
