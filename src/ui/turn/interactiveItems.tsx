import {
  node,
  type AgentStatus,
  type ChecklistStatus,
  type JSX,
  type Question,
  type Status,
} from "@stencil-hq/tern";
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
      const headerTarget = compactSingleLineTarget(
        item.summary ?? item.prompt ?? rawCmd ?? item.requestKind,
        72,
      );
      if (!isPending) {
        return (
          <tool
            key={key}
            title="Approval"
            target={headerTarget}
            status={ctx.mapToolStatus(item.status)}
            frame="inline"
          />
        );
      }
      const isPrimary = cb.primaryPendingAskId === item.requestId;
      return (
        <card key={key} head={`Approval required · ${headerTarget}`} tone="warn">
          <col key="ac" gap="xs">
            {(item.reason ?? item.prompt) ? (
              <text key="ar">{item.reason ?? item.prompt}</text>
            ) : null}
            {rawCmd ? (
              <code key="ask_cmd" lang="bash">
                {ctx.truncateText(rawCmd, 2000)}
              </code>
            ) : null}
            <buttons key="abtns">
              <button
                key="allow"
                size="sm"
                variant="primary"
                keys={isPrimary ? ["ctrl", "1"] : undefined}
                onClick={() => cb.onApprovalDecision(item.requestId, "accept")}
              >
                Allow once
              </button>
              <button
                key="always"
                size="sm"
                variant="default"
                keys={isPrimary ? ["ctrl", "2"] : undefined}
                onClick={() => cb.onApprovalDecision(item.requestId, "acceptForSession")}
              >
                Allow session
              </button>
              <button
                key="deny"
                size="sm"
                variant="danger"
                keys={isPrimary ? ["ctrl", "3"] : undefined}
                onClick={() => cb.onApprovalDecision(item.requestId, "decline")}
              >
                Deny
              </button>
            </buttons>
          </col>
        </card>
      );
    }

    case "user_input_request": {
      const isPending = isRuntimeRequestTurnItemPending(item, cb.pendingRuntimeRequestIds);
      if (isPending && cb.deferPendingRequestsToDock) {
        return null;
      }
      const questions: Question[] = item.questions.map((q) => ({
        id: q.id,
        prompt: q.question,
        description: q.header,
        multi: q.multiSelect === true,
        choices: q.options.map((opt) => ({
          value: opt.label,
          label: opt.label,
          detail: opt.description,
        })),
      }));
      const draftAnswers = cb.questionDrafts.get(item.requestId) ?? {};
      if (!isPending) {
        return (
          <tool
            key={key}
            title="Questions"
            meta={[`${questions.length} answered`]}
            status={ctx.mapToolStatus(item.status)}
            frame="inline"
          />
        );
      }
      const isPrimaryQ =
        typeof cb.primaryPendingAskId === "string" &&
        cb.primaryPendingAskId.startsWith(`${item.requestId}:`);
      const firstChoiceCount = Math.min(9, questions[0]?.choices?.length ?? 0);
      return (
        <col key={key} gap="xs">
          <questions
            key="q"
            variant={questions.length === 1 ? "inline" : "steps"}
            items={questions}
            answers={draftAnswers}
            submit="Submit answers"
            onChange={(ev) => {
              if (!ev.item) return;
              const val = ev.value;
              if (typeof val === "string") {
                cb.onQuestionChange(item.requestId, ev.item, val);
              } else if (Array.isArray(val)) {
                cb.onQuestionChange(
                  item.requestId,
                  ev.item,
                  val.map((entry) => String(entry)),
                );
              }
            }}
            onAction={{
              submit: (ev) => {
                const raw =
                  ev.value && typeof ev.value === "object" && !Array.isArray(ev.value)
                    ? (ev.value as Record<string, unknown>)
                    : draftAnswers;
                const answers: Record<string, string | string[]> = {};
                for (const q of item.questions) {
                  const picked = raw[q.id] ?? draftAnswers[q.id];
                  if (typeof picked === "string") {
                    answers[q.id] = picked;
                  } else if (Array.isArray(picked)) {
                    answers[q.id] = picked.map((entry) => String(entry));
                  }
                }
                cb.onQuestionSubmit(item.requestId, answers);
              },
            }}
          />
          {isPrimaryQ && firstChoiceCount > 0 ? (
            <text key="qhint" tone="muted">
              {`Ctrl+1${firstChoiceCount > 1 ? `–${firstChoiceCount}` : ""} pick option · or type option number / answer and press Enter`}
            </text>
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
      const useDoc = cb.supportsDocNode === true;
      const isPrimaryPlan = cb.primaryPendingAskId === `plan:${row.sourceItemId}`;
      return (
        <card key={key} head="Proposed plan" tone="accent">
          <col key="pc" gap="sm">
            {useDoc ? (
              node(
                "doc" as never,
                {
                  key: "plan_doc",
                  text: item.markdown,
                  comment: true,
                  comments: comments.map((c) => ({
                    id: c.id,
                    quote: c.quote,
                    ...(c.at !== undefined ? { at: c.at } : {}),
                    note: c.note,
                  })),
                  label: "Proposed plan",
                } as never,
              )
            ) : (
              <md key="md">{item.markdown}</md>
            )}
            {cb.onImplementPlan || (comments.length > 0 && cb.onSendPlanComments) ? (
              <row key="pbar" gap="sm" align="center">
                <buttons key="pbtns">
                  {comments.length > 0 && cb.onSendPlanComments ? (
                    <button
                      key="send_comments"
                      size="sm"
                      variant="primary"
                      icon="message"
                      keys={isPrimaryPlan ? ["ctrl", "1"] : undefined}
                      onClick={() =>
                        cb.onSendPlanComments?.(row.sourceItemId, item.markdown, comments)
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
                      onClick={() => cb.onImplementPlan?.(item.markdown)}
                    >
                      Implement plan
                    </button>
                  ) : null}
                </buttons>
                {useDoc && comments.length === 0 ? (
                  <text key="phint" tone="muted">
                    Select text to add margin comments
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
      const cleanName = extractSubagentTitle(
        item.prompt,
        item.origin === "app_owned" ? "Subagent" : item.driver,
      );
      return (
        <agent
          key={key}
          name={cleanName}
          task={ctx.truncateText(item.prompt, 240)}
          status={ctx.mapAgentStatus(item.status)}
          model={subModel}
          stats={stats}
          onClick={childId ? () => cb.onOpenSubagentThread(childId) : undefined}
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
      if (!isPending) {
        return (
          <tool
            key={key}
            title={`Secret · ${item.label}`}
            meta={[item.secretStatus]}
            status={item.secretStatus === "saved" ? "done" : "cancelled"}
            frame="inline"
          />
        );
      }

      const isPrimarySecret = cb.primaryPendingAskId === item.id;
      const fieldCount = item.fields?.length ?? 1;
      return (
        <card key={key} head={`Secret requested · ${item.label}`} tone="warn">
          <col key="sc" gap="sm">
            {item.reason ? <text key="sr">{item.reason}</text> : null}
            <text key="snote" tone="muted">
              {`Opens a masked sheet (${fieldCount} field${fieldCount === 1 ? "" : "s"}) — never typed into chat.`}
            </text>
            <buttons key="sbtns">
              <button
                key="enter_secret"
                size="sm"
                variant="primary"
                icon="key"
                keys={isPrimarySecret ? ["ctrl", "1"] : undefined}
                onClick={() => cb.onOpenSecretSheet?.(item.id)}
              >
                Enter secret…
              </button>
              <button
                key="decline"
                size="sm"
                variant="danger"
                keys={isPrimarySecret ? ["ctrl", "2"] : undefined}
                onClick={() => cb.onAnswerSecretRequest?.(item.id, { type: "decline" })}
              >
                Decline
              </button>
              {item.url && /^https?:\/\//i.test(item.url) && cb.onOpenUrl ? (
                <button
                  key="open_url"
                  size="sm"
                  variant="quiet"
                  icon="external-link"
                  onClick={() => cb.onOpenUrl?.(item.url!)}
                >
                  Open page
                </button>
              ) : null}
            </buttons>
          </col>
        </card>
      );
    }

    case "handoff": {
      const heading = item.title?.trim() || "Context handoff";
      const target = item.toModel ?? item.toProviderInstanceId;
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
      const target = item.acceptedLabel ?? item.label ?? item.environmentId ?? "Remote machine";
      return (
        <tool
          key={key}
          title="Thread handoff"
          target={target}
          meta={[item.handoffStatus]}
          status={
            item.handoffStatus === "accepted"
              ? "done"
              : item.handoffStatus === "pending"
                ? "running"
                : "cancelled"
          }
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
          target={item.targetModel}
          status="done"
          frame="inline"
          tools={[{ id: "open-thr", label: "Open thread" }]}
          onAction={{ "open-thr": () => cb.onOpenSubagentThread(item.targetThreadId) }}
        />
      );
    }

    case "link_request": {
      const target = item.linkedLabel ?? item.label ?? item.hint ?? item.url ?? "Remote machine";
      return (
        <tool
          key={key}
          title="Environment link"
          target={target}
          meta={[item.linkStatus]}
          status={
            item.linkStatus === "linked"
              ? "done"
              : item.linkStatus === "pending"
                ? "running"
                : "cancelled"
          }
          frame="inline"
        />
      );
    }

    case "feedback_request": {
      return (
        <tool
          key={key}
          title="Feedback request"
          meta={[item.feedbackStatus]}
          status={
            item.feedbackStatus === "sent"
              ? "done"
              : item.feedbackStatus === "pending"
                ? "running"
                : "cancelled"
          }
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
      const summaryLine = compactSingleLineTarget(item.summary, 84);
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
