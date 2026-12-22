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
      return (
        <tool
          key={key}
          title="Approval required"
          target={item.prompt ?? item.requestKind}
          status={isPending ? "ask" : ctx.mapToolStatus(item.status)}
          confirm="card"
          ask={
            isPending
              ? {
                  text: item.reason ?? item.prompt ?? `Approve ${item.requestKind}?`,
                  allow: "Allow once",
                  always: "Allow session",
                  deny: "Deny",
                }
              : undefined
          }
          onAction={{
            allow: () => cb.onApprovalDecision(item.requestId, "accept"),
            always: () => cb.onApprovalDecision(item.requestId, "acceptForSession"),
            deny: () => cb.onApprovalDecision(item.requestId, "decline"),
          }}
        />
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
      return (
        <questions
          key={key}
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

      const fields = item.fields && item.fields.length > 0 ? item.fields : null;
      const draftValues = cb.secretDrafts?.get(item.id) ?? {};
      const applyFieldEdit = (
        fieldKey: string,
        ev: { readonly at?: number; readonly del?: number; readonly text?: string },
      ) => {
        const prev = draftValues[fieldKey] ?? "";
        const at = Math.max(0, Math.min(ev.at ?? prev.length, prev.length));
        const del = Math.max(0, ev.del ?? 0);
        const ins = ev.text ?? "";
        const next = prev.slice(0, at) + ins + prev.slice(at + del);
        cb.onSecretDraftChange?.(item.id, fieldKey, next);
      };

      const canSubmit = fields
        ? fields.every((f) => f.optional === true || (draftValues[f.name]?.trim().length ?? 0) > 0)
        : (draftValues.__single__?.trim().length ?? 0) > 0;

      const submitSecret = () => {
        if (!canSubmit || !cb.onAnswerSecretRequest) return;
        if (fields) {
          const values: Record<string, string> = {};
          for (const f of fields) {
            const v = draftValues[f.name]?.trim() ?? "";
            if (v.length > 0) values[f.name] = v;
          }
          cb.onAnswerSecretRequest(item.id, { type: "save", values });
        } else {
          cb.onAnswerSecretRequest(item.id, {
            type: "save",
            secret: (draftValues.__single__ ?? "").trim(),
          });
        }
      };

      return (
        <card key={key} head={`Secret requested · ${item.label}`} tone="warn">
          <col key="sc" gap="sm">
            {item.reason ? <text key="sr">{item.reason}</text> : null}
            {fields ? (
              fields.map((field) => {
                const val = draftValues[field.name] ?? "";
                return (
                  <input
                    key={`sf_${field.name}`}
                    secret={field.secret !== false}
                    prefix={field.label || field.name}
                    placeholder={field.placeholder ?? (field.optional ? "Optional" : "Required")}
                    text={val}
                    cursor={val.length}
                    onEdit={(ev) => applyFieldEdit(field.name, ev)}
                    onSend={() => submitSecret()}
                  />
                );
              })
            ) : (
              <input
                key="sf_single"
                secret
                prefix={item.label}
                placeholder={item.placeholder ?? "Enter secret value…"}
                text={draftValues.__single__ ?? ""}
                cursor={(draftValues.__single__ ?? "").length}
                onEdit={(ev) => applyFieldEdit("__single__", ev)}
                onSend={() => submitSecret()}
              />
            )}
            <buttons key="sbtns">
              <button
                key="save"
                size="sm"
                variant="primary"
                disabled={!canSubmit ? "Enter required secret value" : undefined}
                onClick={() => submitSecret()}
              >
                Save secret
              </button>
              <button
                key="decline"
                size="sm"
                variant="quiet"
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
      const target = item.toModel ?? item.toProviderInstanceId;
      const summary = item.summary ? ` — ${ctx.truncateText(item.summary, 100)}` : "";
      return (
        <rule
          key={key}
          variant="note"
          icon="arrow-right"
          label={`Context handoff · ${target}${summary}`}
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
      return (
        <tool
          key={key}
          title={title}
          target={item.summary}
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
          {item.detail ? <md key="nd">{ctx.truncateText(item.detail, 1200)}</md> : null}
        </tool>
      );
    }

    default:
      return null;
  }
}
