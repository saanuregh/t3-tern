/** @jsxImportSource @stencil-hq/tern */
import type { EditEvent, JSX, MenuEntry, Node } from "@stencil-hq/tern";
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2ThreadProjection,
  ProviderInteractionMode,
  RunId,
  RuntimeMode,
  ThreadId,
  ThreadIssueLink,
  ThreadPullRequestLink,
  ThreadTokenUsageSnapshot,
} from "../../t3/contracts.ts";
import { renderContextUsageHovercard } from "../composer/contextSheet.tsx";

import { computeDraftDecorations, type DraftState } from "../composer/draft.ts";
import type { DraftEditorMode } from "../composer/draftEditor.ts";
import {
  deriveContextMeterProps,
  renderMinimalSubagentStrip,
  renderOmpActivityRow,
  renderOmpQueuedRunsRow,
  renderQuietSubagentsPill,
  resolveVisiblePromptSuggestion,
  shortRuntimeModeLabel,
  type ResolvedEffortControl,
  type ResolvedFastModeControl,
} from "../composer/ompDock.tsx";
import type { PendingAsk } from "../keys/ask.ts";
import { actionHint } from "../keys/threadActions.ts";
import { RUNTIME_MODES } from "../overlays/modals.tsx";
import type { StagedPendingAttachment } from "./assets.ts";
import { withTspProps } from "../tern/tspProps.ts";

export const THREAD_SURFACE_CSS = `
/* ---------- Welcome header hero typography (matches Tern native ACP welcome card) */
[data-role="omp.welcome"] [data-role="t3.welcome.brand"] {
  justify-content: center;
}
[data-role="omp.welcome"] [data-role="t3.welcome.col"] {
  align-items: center;
}
[data-role="omp.welcome"] [data-role="t3.welcome.name"] {
  font-size: 40px;
  font-weight: 600;
  line-height: 1.1;
  letter-spacing: -0.025em;
  color: var(--t1);
}
[data-role="omp.welcome"] [data-role="t3.welcome.sub"] {
  font-size: 12px;
  line-height: 1.35;
  color: var(--t3);
  margin-top: 4px;
}
[data-role="omp.welcome"] [data-role="t3.welcome.tip"] {
  justify-content: center;
  align-items: center;
  margin-top: 10px;
  color: var(--t3);
}
[data-role="omp.welcome"] [data-role="t3.welcome.tip"] > .sf-icon,
[data-role="omp.welcome"] [data-role="t3.welcome.tip"] > .sf-icon svg {
  width: 14px;
  height: 14px;
  color: var(--warn, var(--t3));
}
/* ---------- Floating pending approval / question card above the composer (matches Tern native ACP) */
[data-role="t3.composer.banner"] {
  width: min(736px, calc(100% - 32px));
  margin: 0 auto 6px auto;
  padding: 6px 10px 6px 12px;
  border-radius: 10px;
  border: 1px solid var(--l2);
  background: var(--sf-composer-bg, light-dark(rgb(255 255 255 / 88%), rgb(40 44 52 / 72%)));
  font-size: 12.5px;
}
[data-role="omp.queue"] {
  width: min(736px, calc(100% - 32px));
  margin: 0 auto 4px auto;
  padding: 2px 4px;
  box-sizing: border-box;
}
.sf-width-wide [data-role="t3.composer.banner"],
.sf-width-wide [data-role="omp.queue"] {
  width: min(856px, calc(100% - 32px));
}
.sf-width-full [data-role="t3.composer.banner"],
.sf-width-full [data-role="omp.queue"] {
  width: calc(100% - 32px);
}
[data-role="t3.ask.dock"] {
  width: min(736px, calc(100% - 32px));
  margin: 0 auto 8px auto;
  border-radius: 16px;
  border: 1px solid var(--l2);
  background: var(--sf-composer-bg, light-dark(rgb(255 255 255 / 92%), rgb(40 44 52 / 78%)));
  box-shadow: 0 4px 20px light-dark(rgb(0 0 0 / 7%), rgb(0 0 0 / 34%));
  overflow: hidden;
  gap: 0 !important;
}
.sf-width-wide [data-role="t3.ask.dock"] {
  width: min(856px, calc(100% - 32px));
}
.sf-width-full [data-role="t3.ask.dock"] {
  width: calc(100% - 32px);
}
[data-role="t3.ask.more"] {
  padding: 6px 18px 8px 18px;
  font-size: 12px;
  color: var(--t3);
  border-top: 1px solid var(--l1);
}
[data-role="t3.ap.panel"] {
  gap: 0 !important;
}
[data-role="t3.ap.body"] {
  padding: 14px 20px 12px 20px;
  gap: 10px;
}
[data-role="t3.ap.title"] {
  font-size: 14px;
  font-weight: 550;
  line-height: 1.4;
  color: var(--t1);
}
[data-role="t3.ap.reason"] {
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--t2);
}
[data-role="t3.ap.code"] {
  border-radius: 8px;
  border: 1px solid var(--l1);
  background: light-dark(rgb(0 0 0 / 3%), rgb(18 20 26 / 75%));
}
[data-role="t3.ap.foot"] {
  padding: 10px 16px;
  border-top: 1px solid var(--l1);
  gap: 8px;
  align-items: center;
}
[data-role="t3.ap.foot"] button {
  height: 30px;
  padding: 0 13px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
}
[data-role="t3.q.panel"] {
  padding: 0;
  gap: 0;
}
[data-role="t3.q.head"] {
  padding: 8px 12px 4px 16px;
  min-height: 28px;
  gap: 6px;
  align-items: center;
}
[data-role="t3.q.head_toggle"] {
  min-width: 0;
  flex: 1 1 0;
  gap: 6px;
  align-items: center;
  cursor: pointer;
}
[data-role="t3.q.hdr"] {
  font-size: 12px;
  font-weight: 500;
  color: var(--t3);
  white-space: nowrap;
}
[data-role="t3.q.sep"] {
  font-size: 12px;
  color: var(--t4);
}
[data-role="t3.q.snip"] {
  font-size: 12px;
  color: var(--t2);
}
[data-role="t3.q.cnt"] {
  font-size: 11.5px;
  color: var(--t3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-role="t3.q.head_toggle"] .sf-icon,
[data-role="t3.q.head_toggle"] svg {
  width: 13px;
  height: 13px;
  color: var(--t3);
}
[data-role="t3.q.body"] {
  padding: 2px 16px 10px 16px;
  gap: 6px;
  max-height: 290px;
  overflow-y: auto;
}
[data-role="t3.q.prompt"] {
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--t1);
  white-space: pre-wrap;
}
[data-role="t3.q.options"] {
  gap: 2px;
  margin-top: 2px;
}
[data-role="t3.q.opt"],
[data-role="t3.q.opt-on"] {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border-radius: 7px;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
  transition: background 110ms ease, color 110ms ease;
}
[data-role="t3.q.opt"] {
  background: transparent;
}
[data-role="t3.q.opt"]:hover,
[data-role="t3.q.opt-on"] {
  background: var(--fill-1);
}
[data-role="t3.q.radio"],
[data-role="t3.q.radio-on"],
[data-role="t3.q.check"],
[data-role="t3.q.check-on"] {
  width: 15px;
  height: 15px;
  min-width: 15px;
  min-height: 15px;
  margin-top: 2px;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}
[data-role="t3.q.radio"],
[data-role="t3.q.radio-on"] {
  border-radius: 999px;
}
[data-role="t3.q.check"],
[data-role="t3.q.check-on"] {
  border-radius: 4px;
}
[data-role="t3.q.radio"],
[data-role="t3.q.check"] {
  border: 1.5px solid var(--t3);
  background: transparent;
}
[data-role="t3.q.radio-on"],
[data-role="t3.q.check-on"] {
  border: 1.5px solid var(--accent);
  background: var(--accent);
  color: var(--grad-ink, #fff);
}
[data-role="t3.q.dot"] {
  width: 6px;
  height: 6px;
  min-width: 6px;
  min-height: 6px;
  border-radius: 999px;
  background: var(--grad-ink, #fff);
  font-size: 1px;
  line-height: 1px;
  overflow: hidden;
}
[data-role="t3.q.mk_sp"] {
  font-size: 1px;
  line-height: 1px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}
[data-role="t3.q.check-on"] .sf-icon,
[data-role="t3.q.check-on"] svg {
  width: 11px;
  height: 11px;
  color: var(--grad-ink, #fff);
}
[data-role="t3.q.text"] {
  min-width: 0;
  gap: 2px;
}
[data-role="t3.q.label"] {
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.38;
  color: var(--t1);
}
[data-role="t3.q.desc"] {
  font-size: 12px;
  line-height: 1.38;
  color: var(--t2);
}
[data-role="t3.q.preview"] {
  font-size: 12px;
  line-height: 1.38;
  color: var(--t2);
  margin-top: 2px;
  white-space: pre-wrap;
}
[data-role="t3.q.key"] {
  flex: none;
  margin-top: 1px;
  opacity: 0.72;
}
/* Native-ACP-style model pill on the left of the composer bar */
[data-role="omp.composer.model"] {
  --t3-pill-bg: light-dark(
    color-mix(in srgb, var(--t1) 3.5%, var(--bg-4)),
    color-mix(in srgb, var(--t1) 5%, var(--bg-4))
  );
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--l1);
  background: var(--t3-pill-bg);
  gap: 6px;
  align-items: center;
  flex: none;
  transition: background 110ms ease, border-color 110ms ease;
}
[data-role="omp.composer.model"]:hover {
  --t3-pill-bg: light-dark(
    color-mix(in srgb, var(--t1) 6.5%, var(--bg-4)),
    color-mix(in srgb, var(--t1) 9%, var(--bg-4))
  );
  background: var(--t3-pill-bg);
  border-color: var(--l2);
}
[data-role="omp.composer.model"] > .sf-icon,
[data-role="omp.composer.model"] > .sf-icon svg,
[data-role="omp.composer.model"] > .sf-icon img {
  width: 13px;
  height: 13px;
  object-fit: contain;
  flex: none;
}
/* Composite provider logo + inline overlapping profile pill (matches T3 Code 0.1.17 ProviderInstanceIcon) */
[data-role="t3.composer.prov"] {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 16px;
  gap: 0 !important;
  flex: none;
  overflow: visible;
}
[data-role="t3.composer.prov"] > .sf-icon,
[data-role="t3.composer.prov"] > .sf-icon svg,
[data-role="t3.composer.prov"] > .sf-icon img {
  width: 15px;
  height: 15px;
  object-fit: contain;
  flex: none;
}
[data-role="t3.composer.pmark"] {
  position: relative;
  align-self: flex-end;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 12px;
  padding: 0 2.5px;
  margin-left: -4px;
  margin-bottom: -3px;
  border-radius: 4px;
  font-size: 9px;
  line-height: 1;
  font-weight: 700;
  letter-spacing: 0.025em;
  white-space: nowrap;
  background: light-dark(
    color-mix(in srgb, var(--t1) 10%, var(--t3-pill-bg)),
    color-mix(in srgb, var(--t1) 24%, var(--t3-pill-bg))
  );
  color: var(--t1);
  box-shadow: 0 0 0 1.5px var(--t3-pill-bg);
  pointer-events: none;
}
[data-role="t3.composer.model_lbl"] {
  font-size: 13px;
  font-weight: 500;
  color: var(--t1);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Inline metadata status strip inside the composer bar (matches Tern native ACP) */
[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has(> [data-role="omp.composer.status"]) {
  flex: 1 1 0 !important;
  min-width: 0;
  margin-left: 4px;
  align-items: center;
}
[data-role="omp.composer.status"] {
  flex: 1 1 0 !important;
  min-width: 0;
  height: 28px !important;
  align-self: center;
  background: transparent !important;
  border: 0 !important;
  border-top: 0 !important;
  box-shadow: none !important;
  padding: 0 !important;
}
[data-role="omp.composer.status"]::before,
[data-role="omp.composer.status"]::after {
  display: none !important;
  content: none !important;
}
[data-role="omp.composer.status"] .sf-st-row {
  height: 28px;
  padding: 0 2px;
  gap: 4px;
  align-items: center;
  border: 0 !important;
  border-top: 0 !important;
  box-shadow: none !important;
}
[data-role="omp.composer.status"] .sf-seg {
  height: 24px;
  max-width: 210px;
  padding: 0 6px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--t3);
}
[data-role="omp.composer.status"] .sf-seg-t {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-role="omp.composer.status"] .sf-seg:hover {
  background: var(--fill-1);
  color: var(--t1);
}
[data-role="t3.composer.send"] {
  flex: none;
  gap: 6px !important;
  align-items: center;
}
[data-role="t3.composer.send"] button:not([data-role="t3.composer.pill_btn"]) {
  width: 30px !important;
  height: 30px !important;
  min-width: 30px !important;
  padding: 0 !important;
  border-radius: 999px !important;
}
[data-role="t3.composer.pill_btn"] {
  width: auto !important;
  min-width: 0 !important;
  height: 28px !important;
  padding: 0 12px !important;
  border-radius: 999px !important;
  font-weight: 500;
}
/* Direct bar groups use role="omp.composer.mode" so Tern's native .sf-folded hides them cleanly
   beneath .sf-caption; restore normal color/alignment when unfolded. */
.sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] {
  align-self: center;
  color: inherit;
  flex: none;
}
.sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has([data-role="t3.composer.send"]) {
  flex: none;
  gap: 8px !important;
  align-items: center;
}
/* Hide our desktop attach button whenever Tern's touch host injects its native .sf-attach (+) */
.sf-row[data-role="omp.composer.bar"]:has(> .sf-attach) [data-role="t3.composer.attach"] {
  display: none;
}
/* Desktop + attach button: match 28px icon rhythm beside the ⚙ options menu */
[data-role="t3.composer.attach"] {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 7px !important;
}
/* Composer ⚙ options menu: match 28px bar rhythm and open upward above the composer */
[data-role="t3.composer.prefs"] {
  display: inline-flex !important;
  align-items: center !important;
  height: 28px !important;
  align-self: center !important;
}
[data-role="t3.composer.prefs"] > .sf-menu-trigger {
  width: 28px !important;
  height: 28px !important;
  min-width: 28px !important;
  padding: 0 !important;
  border-radius: 7px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
[data-role="t3.composer.prefs"] .sf-menu-pop:not(.sf-menu-subpop) {
  top: auto !important;
  bottom: calc(100% + 8px) !important;
  transform-origin: bottom left !important;
}
[data-role="t3.composer.prefs"] .sf-menu-subpop {
  top: auto !important;
  bottom: 0 !important;
}
/* Full chat-column width for embedded transcript images (never upscale tiny icons) */
[data-role="t3.chat.image"] {
  max-width: 100% !important;
  max-height: none !important;
}
[data-role="t3.chat.image"] > .sf-img-frame {
  max-width: 100% !important;
  max-height: 760px !important;
  height: auto !important;
}
/* Keep embedded <web> frames (html_render / MCP apps) clear of the floating composer dock:
   Tern applies a 12px blur screen over native webviews while they stay overlapped by the dock. */
[data-role="t3.html_render"] .sf-web-box.tall .sf-web-sizer,
[data-role="t3.mcp_app"] .sf-web-box.tall .sf-web-sizer {
  max-height: 55vh !important;
}
[data-role="omp.composer"],
[data-role="omp.composer.bar"],
[data-role="omp.composer.mode"] {
  overflow: visible !important;
}
/* Suppress Tern's auto-injected unfocused .sf-caption overlay and duplicate git decos */
[data-role="omp.composer.line"] > .sf-deco,
[data-role="omp.composer.bar"] > .sf-deco,
.sf-caption {
  display: none !important;
}
.sf-folded [data-role="omp.composer.line"],
.sf-folded [data-role="omp.editor"] .sf-editor {
  opacity: 1 !important;
  visibility: visible !important;
}
.sf-folded [data-role="omp.editor"] .sf-ed-ph {
  opacity: 0.55 !important;
  visibility: visible !important;
}
[data-role="t3.composer.attachments"] {
  padding: 10px 14px 0 14px;
}
[data-role="t3.composer.exit_bar"] {
  padding: 6px 12px 4px 10px;
  border-bottom: 1px solid var(--l1);
  font-size: 12px;
}
/* Subagents pill & sheet rows */
[data-role="t3.agents.pill"] {
  flex: none;
  white-space: nowrap;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--t3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
[data-role="t3.agents.pill"]:hover {
  background: var(--fill-1);
  color: var(--t1);
}
[data-role="t3.agents.pill"] .sf-icon,
[data-role="t3.agents.pill"] svg {
  width: 13px;
  height: 13px;
  opacity: 0.8;
}
[data-role="t3.agents.list"] {
  gap: 2px;
}
[data-role^="t3.agents.row"] {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
  padding: 7px 9px;
  border-radius: 8px;
  cursor: pointer;
}
[data-role="t3.agents.row"]:hover {
  background: var(--fill-1);
}
[data-role^="t3.agents.row-open"] {
  background: var(--fill-1);
  box-shadow: inset 0 0 0 1px var(--l2);
}
[data-role^="t3.agents.row"][data-role$="-sel"] {
  background: var(--fill-2);
  box-shadow: inset 2px 0 0 var(--accent);
}
[data-role="t3.agents.row-open-sel"] {
  box-shadow:
    inset 2px 0 0 var(--accent),
    inset 0 0 0 1px var(--l2);
}
[data-role="t3.agents.rtop"] {
  width: 100%;
  min-width: 0;
}
[data-role="t3.agents.rtitle"] {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  color: var(--t1);
}
[data-role="t3.agents.rtrailing"] {
  flex: none;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--t3);
}
[data-role="t3.agents.rmeta"] {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding-left: 18px;
  font-size: 11.5px;
  color: var(--t3);
}
[data-role="t3.agents.rprev"] {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-role="t3.agents.exp"] {
  margin-top: 6px;
  padding-top: 6px;
  padding-left: 18px;
  border-top: 1px solid var(--l1);
}
/* Waiting / watching PR status row above composer */
[data-role="t3.waiting"] {
  min-width: 0;
  flex: 1 1 0;
  gap: 6px !important;
  font-size: 12px;
  color: var(--t3);
}
[data-role="t3.waiting"] > .sf-text {
  min-width: 56px;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-role="t3.waiting"] > .sf-elapsed {
  flex: none;
  white-space: nowrap;
  margin-left: 2px;
}
[data-role="t3.waiting"] .sf-icon,
[data-role="t3.waiting"] svg {
  width: 13px;
  height: 13px;
  opacity: 0.72;
}
[data-role="t3.waiting"] button {
  height: 20px !important;
  min-height: 20px !important;
  padding: 0 6px !important;
  font-size: 11.5px !important;
  color: var(--t2);
}
[data-role="t3.waiting.details"] {
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--bg-3);
  border: 1px solid var(--l1);
}

/* ---------- Narrow / phone viewport (<= 520px): touch targets, wrapping bar, mobile sheets */
@media (max-width: 520px) {
  /* Hide desktop keyboard-only hints and keycaps on narrow/touch viewports */
  [data-role="t3.q.key"],
  [data-role="t3.kbd.hint"],
  [data-role="omp.autocomplete"] .sf-ov-meta {
    display: none;
  }

  /* Editor line: comfortable tap height */
  .sf-row[data-role="omp.composer.line"] .sf-editor {
    min-height: 36px;
  }

  /* Composer bar: wrap cleanly on 390px without clipping Send/Submit; finger-sized targets */
  .sf-row[data-role="omp.composer.bar"] {
    flex-wrap: wrap;
    row-gap: 8px;
    column-gap: 6px;
    padding-top: 2px;
  }
  .sf-row[data-role="omp.composer.bar"] > .sf-spacer {
    min-width: 0;
    flex: 1 1 0;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] {
    flex-wrap: wrap;
    min-width: 0;
    max-width: 100%;
    gap: 6px !important;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"] > button,
  .sf-row[data-role="omp.composer.bar"] [data-role="t3.composer.prefs"] > .sf-menu-trigger {
    min-height: 36px;
    height: 36px;
    padding: 0 12px;
    border-radius: var(--ctl-r-touch, 18px);
    font-size: 14px;
  }
  .sf-row[data-role="omp.composer.bar"] [data-role="t3.composer.prefs"] {
    height: 36px !important;
  }
  .sf-row[data-role="omp.composer.bar"] [data-role="t3.composer.prefs"] > .sf-menu-trigger {
    width: 36px !important;
    min-width: 36px !important;
    padding: 0 !important;
  }
  .sf-row[data-role="omp.composer.bar"] [data-role="t3.composer.attach"] {
    width: 36px;
    min-width: 36px;
    padding: 0;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has([data-role="t3.composer.send"]) {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    margin-left: auto;
    gap: 6px !important;
    flex-wrap: nowrap;
  }
  [data-role="t3.ask.dock"] {
    width: calc(100% - 16px);
    margin: 0 auto 6px auto;
    border-radius: 14px;
  }
  [data-role="t3.ap.body"] {
    padding: 12px 14px 10px 14px;
  }
  [data-role="t3.ap.foot"] {
    padding: 8px 12px;
    flex-wrap: wrap;
  }
  [data-role="t3.ap.foot"] button {
    min-height: 36px;
    height: 36px;
    font-size: 14px;
  }
  [data-role="omp.composer.model"] {
    min-height: 36px;
    height: 36px;
    min-width: 0;
    max-width: 100%;
    flex: 0 1 auto;
    padding: 0 12px;
    border-radius: var(--ctl-r-touch, 18px);
    font-size: 14px;
  }
  [data-role="t3.composer.model_lbl"] {
    font-size: 14px;
  }
  [data-role="t3.composer.send"] {
    flex: none;
    gap: 6px !important;
  }
  [data-role="t3.composer.send"] button:not([data-role="t3.composer.pill_btn"]) {
    width: 36px !important;
    height: 36px !important;
    min-width: 36px !important;
  }
  [data-role="t3.composer.pill_btn"] {
    min-height: 36px !important;
    height: 36px !important;
    padding: 0 14px !important;
    font-size: 14px;
    white-space: nowrap;
  }

  /* Inline metadata strip on phone: hide low-priority desktop metadata inside tight composer bar */
  [data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has(> [data-role="omp.composer.status"]),
  [data-role="omp.composer.status"] {
    display: none !important;
  }
  .sf-row[data-role="omp.composer.bar"] > [data-role="omp.composer.mode"]:has([data-role="t3.composer.send"]) {
    margin-left: auto;
  }

  /* Question card: finger-sized header, dismiss button, and option rows */
  [data-role="t3.q.head"] {
    min-height: 44px;
    padding: 2px 6px 2px 16px;
    gap: 4px;
  }
  [data-role="t3.q.head_toggle"] {
    min-height: 44px;
  }
  [data-role="t3.q.dismiss"] {
    width: 44px !important;
    min-width: 44px !important;
    height: 44px !important;
    min-height: 44px !important;
    padding: 0 !important;
  }
  [data-role="t3.q.hdr"],
  [data-role="t3.q.snip"],
  [data-role="t3.q.cnt"] {
    font-size: 13px;
  }
  [data-role="t3.q.body"] {
    padding: 2px 14px 12px 14px;
    gap: 8px;
    max-height: 36vh;
  }
  [data-role="t3.q.prompt"] {
    font-size: 15px;
    line-height: 1.4;
    padding: 0 2px;
  }
  [data-role="t3.q.options"] {
    gap: 6px;
  }
  [data-role="t3.q.opt"],
  [data-role="t3.q.opt-on"] {
    min-height: 52px;
    padding: 10px 12px;
    border-radius: 14px;
    gap: 12px;
    background: var(--fill-1);
  }
  [data-role="t3.q.opt-on"] {
    background: var(--fill-2);
  }
  [data-role="t3.q.radio"],
  [data-role="t3.q.radio-on"],
  [data-role="t3.q.check"],
  [data-role="t3.q.check-on"] {
    width: 20px;
    height: 20px;
    min-width: 20px;
    min-height: 20px;
    margin-top: 1px;
  }
  [data-role="t3.q.dot"] {
    width: 8px;
    height: 8px;
    min-width: 8px;
    min-height: 8px;
  }
  [data-role="t3.q.label"] {
    font-size: 15px;
    line-height: 1.35;
  }
  [data-role="t3.q.desc"],
  [data-role="t3.q.preview"] {
    font-size: 13px;
    line-height: 1.4;
  }

  /* Subagent pill, exit bar, waiting banner, and sheets: touch-sized */
  [data-role="t3.agents.pill"],
  [data-role="t3.waiting"] {
    min-height: 36px;
    padding: 0 10px;
  }
  [data-role="t3.composer.exit_bar"] button {
    min-height: 36px;
  }
  .sf-overlay .sf-ov-head button,
  .sf-overlay .sf-ov-body button {
    min-height: 36px;
    min-width: 36px;
  }
  [data-role="t3.agents.rtop"] {
    min-height: 44px;
  }
}
`;

export interface ComposerToastNotice {
  readonly id: number;
  readonly text: string;
  readonly tone?: "success" | "info" | "warning" | "error";
  readonly action?: string;
  readonly label?: string;
  readonly onAction?: () => void;
}
export interface ThreadComposerDockProps {
  readonly activeThreadId: ThreadId | null;
  readonly draftMode?: boolean;
  readonly draftLaunching?: boolean;
  readonly draftProjectTitle?: string;
  readonly draftWorkspaceMode?: "root" | "worktree";
  readonly onOpenProjectPicker?: () => void;
  readonly onToggleDraftWorkspaceMode?: () => void;
  readonly threadTitle: string;
  readonly running: boolean;
  readonly forceStopArmed: boolean;
  readonly activeRunStartedAt: number | null;
  readonly pendingBackgroundTasks?: readonly OrchestrationV2PendingBackgroundTask[];
  readonly waitingStartedAtMs?: number | null;
  readonly bgDetailsOpen?: boolean;
  readonly onToggleBgDetails?: () => void;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly childShellsById: ReadonlyMap<ThreadId, { readonly title: string }>;
  readonly pendingRequestNodes: readonly JSX.Element[];
  readonly pendingAsk?: PendingAsk | null;
  readonly waitingChildThread?: {
    readonly id: ThreadId;
    readonly title: string;
    readonly kind: "approval" | "question";
    readonly model?: string;
    readonly count: number;
  } | null;
  readonly parentThreadId: ThreadId | null;
  readonly parentThreadTitle: string;
  readonly pendingAttachments: readonly StagedPendingAttachment[];
  readonly draft: DraftState;
  readonly hasDraftContent: boolean;
  readonly promptSuggestion: OrchestrationV2PromptSuggestion;
  readonly promptSuggestionsEnabled?: boolean;
  readonly dismissedPromptSuggestionRunIds?: ReadonlySet<string>;
  readonly interactionMode: ProviderInteractionMode;
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes?: readonly RuntimeMode[];
  readonly supportsPlanMode?: boolean;
  /** Whether Tern's `tray` feature is active (falls back to compact pill when user disables Agents tray). */
  readonly supportsTray?: boolean;
  readonly draftEditorMode?: DraftEditorMode;
  readonly isSettled?: boolean;
  readonly isPinned?: boolean;
  readonly modelLabel: string;
  readonly modelIcon?: string;
  readonly providerMark?: string;
  readonly providerLabel?: string;
  readonly effortControl: ResolvedEffortControl | null;
  readonly fastModeControl: ResolvedFastModeControl | null;
  readonly isRemoteEnv: boolean;
  readonly remoteSshHost?: string;
  readonly hostLabel: string;
  readonly hostUrl: string;
  readonly currentCwd: string | null;
  readonly checkoutKindLabel: string;
  readonly ctxMeter: ReturnType<typeof deriveContextMeterProps>;
  readonly ctxUsage?: ThreadTokenUsageSnapshot | null;
  readonly primaryPr?: Pick<ThreadPullRequestLink, "number" | "url" | "snapshot" | "watch">;
  readonly primaryIssue?: Pick<ThreadIssueLink, "displayKey" | "title" | "url">;
  readonly linkedIssues?: readonly Pick<ThreadIssueLink, "displayKey" | "title" | "url">[];
  readonly branchLabel?: string;
  readonly reconnectingNotice?: string | null;
  readonly lastError?: string | null;
  readonly onDismissError?: () => void;
  readonly lastToast: ComposerToastNotice | null;
  readonly onStopRun: () => void;
  readonly aboveComposerBanners?: JSX.Element | null;
  readonly editingQueuedRunId?: RunId | null;
  readonly hasActivePlanFollowUp?: boolean;
  readonly stashedCount?: number;
  readonly onOpenStash?: () => void;
  readonly onOpenContextBreakdown?: () => void;
  readonly onPromoteQueuedToSteer: (queuedRunId: RunId, targetRunId: RunId) => void;
  readonly onEditQueuedRun?: (queuedRunId: RunId, text: string) => void;
  readonly onCancelQueuedRun: (queuedRunId: RunId) => void;
  readonly onOpenAgentsSheet: () => void;
  readonly onOpenChildThread: (childId: ThreadId) => void;
  readonly onOpenRemoteChild?: (
    remote: import("../../t3/contracts.ts").OrchestrationV2RemoteTaskChild,
  ) => void;
  readonly onStopChildThread: (childId: ThreadId) => void;
  readonly onSelectParentThread: (parentId: ThreadId) => void;
  readonly onRemovePendingAttachment: (id: string) => void;
  readonly onFocusEditor: () => void;
  readonly onEditDraft: (ev: EditEvent) => void;
  readonly onUndoDraft: () => void;
  readonly onSendDraft: (text: string, mode?: "auto" | "steer" | "queue") => void;
  readonly onAttachFiles: () => void;
  readonly onTogglePlanMode: () => void;
  readonly onOpenRuntimePicker: () => void;
  readonly onPickRuntimeMode?: (mode: RuntimeMode) => void;
  readonly onChangeDraftEditorMode?: (mode: DraftEditorMode) => void;
  readonly onToggleFastMode: () => void;
  readonly onOpenModelPicker: () => void;
  readonly onOpenThreadPicker: () => void;
  readonly onOpenPrefs: () => void;
  readonly onOpenConnectionPrefs?: () => void;
  readonly onToggleSettle?: () => void;
  readonly onTogglePin?: () => void;
  readonly onToggleAutoSettle?: () => void;
  readonly autoSettleEnabled?: boolean;
  readonly onRenameThread?: () => void;
  readonly onFindInThread?: () => void;
  readonly onForkThread?: () => void;
  readonly onMarkUnread?: () => void;
  readonly onSnooze?: () => void;
  readonly onArchive?: () => void;
  readonly onDeleteThread?: () => void;
  readonly onNewThread?: () => void;
  readonly onOpenShell: (cwd: string) => void;
  readonly onOpenBranchSheet: () => void;
  readonly onQuestionPrevious?: () => void;
  readonly onQuestionAdvanceOrSubmit?: () => void;
  readonly canAdvanceOrSubmitQuestion?: boolean;
}

export function buildComposerOptionsMenuItems(input: {
  readonly runtimeMode: RuntimeMode;
  readonly supportedRuntimeModes?: readonly RuntimeMode[];
  readonly interactionMode: ProviderInteractionMode;
  readonly supportsPlanMode?: boolean;
  readonly draftEditorMode?: DraftEditorMode;
  readonly hasDraftEditorChoice?: boolean;
  readonly hasActiveThread: boolean;
  readonly hasCwd: boolean;
  readonly isSettled?: boolean;
  readonly isPinned?: boolean;
  readonly autoSettleEnabled?: boolean;
  readonly hasToggleSettle?: boolean;
  readonly hasTogglePin?: boolean;
  readonly hasToggleAutoSettle?: boolean;
  readonly hasRenameThread?: boolean;
  readonly hasFindInThread?: boolean;
  readonly hasForkThread?: boolean;
  readonly hasMarkUnread?: boolean;
  readonly hasSnooze?: boolean;
  readonly hasArchive?: boolean;
  readonly hasDeleteThread?: boolean;
  readonly hasNewThread?: boolean;
}): MenuEntry[] {
  const allowedModes =
    input.supportedRuntimeModes && input.supportedRuntimeModes.length > 0
      ? RUNTIME_MODES.filter(
          (m) => input.supportedRuntimeModes!.includes(m.id) || m.id === input.runtimeMode,
        )
      : RUNTIME_MODES;
  const visibleModes = allowedModes.length > 0 ? allowedModes : RUNTIME_MODES;

  const items: MenuEntry[] = [
    { header: "Permissions" },
    ...visibleModes.map((m) => ({
      id: `perm:${m.id}`,
      label: m.label,
      radio: "perm",
      checked: input.runtimeMode === m.id,
    })),
    "-",
    { header: "Mode & Editor" },
  ];

  if (input.supportsPlanMode !== false) {
    items.push({
      id: "plan",
      label: "Plan mode",
      checked: input.interactionMode === "plan",
      keys: ["shift", "Tab"],
    });
  }

  if (input.hasDraftEditorChoice) {
    items.push({
      id: "draft_editor",
      label: "Draft editor",
      icon: "pen",
      items: [
        {
          id: "editor:tern",
          label: "Tern Editor",
          radio: "editor",
          checked: input.draftEditorMode !== "external",
        },
        {
          id: "editor:external",
          label: "External ($EDITOR)",
          radio: "editor",
          checked: input.draftEditorMode === "external",
        },
      ],
    });
  }

  if (input.hasActiveThread) {
    items.push("-", { header: "Thread" });
    if (input.hasToggleSettle) {
      items.push({
        id: "settle",
        label: input.isSettled ? "Unsettle thread" : "Settle thread",
        icon: "check",
        keys: ["ctrl", "D"],
      });
    }
    if (input.hasTogglePin) {
      items.push({
        id: "pin",
        label: input.isPinned ? "Unpin thread" : "Pin to top",
        icon: "pin",
      });
    }
    const moreItems: MenuEntry[] = [];
    if (input.hasRenameThread) {
      moreItems.push({ id: "rename", label: "Rename thread…", icon: "pencil" });
    }
    if (input.hasFindInThread) {
      moreItems.push({ id: "find", label: "Find in thread…", icon: "search" });
    }
    if (input.hasForkThread) {
      moreItems.push({ id: "fork", label: "Fork thread…", icon: "git-branch" });
    }
    if (input.hasMarkUnread) {
      moreItems.push({ id: "unread", label: "Mark unread", icon: "inbox" });
    }
    if (input.hasSnooze) {
      moreItems.push({ id: "snooze", label: "Snooze…", icon: "clock" });
    }
    if (input.hasToggleAutoSettle) {
      moreItems.push({
        id: "auto_settle",
        label: "Auto-settle thread",
        checked: input.autoSettleEnabled !== false,
      });
    }
    moreItems.push({
      id: "shell",
      label: "Open worktree shell",
      icon: "terminal",
      disabled: !input.hasCwd ? "Thread has no local workspace path" : undefined,
    });
    if (input.hasNewThread) {
      moreItems.push({ id: "new_thread", label: "New thread…", icon: "plus" });
    }
    moreItems.push("-", {
      id: "connection",
      label: "Server & preferences…",
      icon: "server",
    });
    if (input.hasDeleteThread) {
      moreItems.push("-", {
        id: "delete_thread",
        label: "Delete thread…",
        icon: "trash",
        danger: true,
      });
    }
    items.push({
      id: "more_thread",
      label: "More actions",
      icon: "more",
      items: moreItems,
    });
    if (input.hasArchive) {
      items.push({
        id: "archive",
        label: "Archive thread",
        icon: "trash",
        danger: true,
      });
    }
  } else {
    items.push("-", {
      id: "connection",
      label: "Server & preferences…",
      icon: "server",
    });
  }

  return items;
}

export function renderThreadComposerDock(props: ThreadComposerDockProps): JSX.Element {
  const {
    activeThreadId,
    threadTitle,
    running,
    forceStopArmed,
    activeRunStartedAt,
    projection,
    childShellsById,
    pendingRequestNodes,
    parentThreadId,
    parentThreadTitle,
    pendingAttachments,
    draft,
    hasDraftContent,
    promptSuggestion,
    interactionMode,
    runtimeMode,
    modelLabel,
    modelIcon,
    providerMark,
    providerLabel,
    effortControl,
    fastModeControl,
    isRemoteEnv,
    remoteSshHost,
    hostLabel,
    hostUrl,
    currentCwd,
    checkoutKindLabel,
    ctxMeter,
    primaryPr,
    primaryIssue,
    linkedIssues,
    branchLabel,
    lastToast,
  } = props;

  const traySupported = props.supportsTray !== false;
  const quietAgentsPill = renderQuietSubagentsPill({
    projection,
    includeActive: !traySupported,
    onOpenSheet: () => props.onOpenAgentsSheet(),
  });
  const activityRow = renderOmpActivityRow({
    running: running && !props.pendingAsk,
    startedAtMs: activeRunStartedAt,
    projection,
    pendingBackgroundTasks: props.pendingBackgroundTasks,
    waitingStartedAtMs: props.waitingStartedAtMs,
    bgDetailsOpen: props.bgDetailsOpen,
    onToggleBgDetails: props.onToggleBgDetails,
    onStop: () => props.onStopRun(),
    trailingNode: quietAgentsPill,
  });
  const showSeparateAgentsStrip =
    traySupported && !(activityRow !== null && quietAgentsPill !== null);
  const showStandaloneAgentsPill =
    !traySupported && activityRow === null && quietAgentsPill !== null;
  const composerActive = Boolean(activeThreadId || props.draftMode);

  const hasPendingInDock = pendingRequestNodes.length > 0;
  const foldForApproval =
    hasPendingInDock && props.pendingAsk?.kind === "approval" && !hasDraftContent;

  const visibleSuggestion = composerActive
    ? resolveVisiblePromptSuggestion({
        suggestion: promptSuggestion,
        enabled: props.promptSuggestionsEnabled,
        dismissedRunIds: props.dismissedPromptSuggestionRunIds,
        runs: projection?.runs,
        isRunning: running,
        isDraftMode: Boolean(props.draftMode),
        draftLaunching: props.draftLaunching,
        draftText: draft.text,
        hasPendingAttachments: pendingAttachments.length > 0,
        hasPendingAsk: Boolean(props.pendingAsk || hasPendingInDock),
      })
    : null;
  const editorGhost = visibleSuggestion?.text;
  const editorDecor = computeDraftDecorations(draft.text, draft.cursor);

  const idlePlaceholder = editorGhost ? "" : "Ask anything…";

  const showHostSeg = Boolean(isRemoteEnv || props.reconnectingNotice || props.lastError);
  const shortCheckoutLabel = (() => {
    if (!currentCwd) return null;
    const leaf = currentCwd.replace(/\/+$/, "").split("/").pop()?.trim();
    if (!leaf) return null;
    // Never show raw generated worktree hashes like `t3-c8ff9bcb-117e97d2347a51eb` in the composer
    if (/^t3-[0-9a-f-]{12,}$/i.test(leaf)) return null;
    return leaf;
  })();
  // Keep active-thread bar airy: show folder only when there is no branch label (e.g. non-git workspace)
  const showCheckoutSeg = Boolean(
    !props.draftMode && activeThreadId && currentCwd && shortCheckoutLabel && !branchLabel,
  );

  const inlineStatusBar = (
    <row key="meta_wrap" role="omp.composer.mode" grow={1} align="center">
      {withTspProps(
        <status key="composer_foot" role="omp.composer.status" transparent>
          {showHostSeg ? (
            <seg
              key="foot_env"
              icon={isRemoteEnv ? "server" : "laptop"}
              tone={props.reconnectingNotice ? "warning" : props.lastError ? "error" : undefined}
              priority={3}
              title={
                props.reconnectingNotice
                  ? `${props.reconnectingNotice} · Host: ${hostLabel} (${hostUrl})`
                  : `Host: ${hostLabel} (${hostUrl}) · Thread options (${actionHint("prefs")})`
              }
              onClick={() => props.onOpenPrefs()}
            >
              {props.reconnectingNotice ? `${hostLabel} · reconnecting` : hostLabel}
            </seg>
          ) : null}
          {props.draftMode ? (
            <>
              {props.draftProjectTitle ? (
                <seg
                  key="foot_proj"
                  icon="folder"
                  priority={2}
                  title="Switch project for new thread"
                  onClick={() => props.onOpenProjectPicker?.()}
                >
                  {props.draftProjectTitle}
                </seg>
              ) : null}
              <seg
                key="foot_ws"
                icon={props.draftWorkspaceMode === "worktree" ? "git-branch" : undefined}
                priority={2}
                title={`Toggle Local checkout / New worktree (${actionHint("toggleWorktree")})`}
                onClick={() => props.onToggleDraftWorkspaceMode?.()}
              >
                {props.draftWorkspaceMode === "worktree" ? "Worktree" : "Local"}
              </seg>
            </>
          ) : showCheckoutSeg && currentCwd && shortCheckoutLabel ? (
            <seg
              key="foot_co"
              icon="folder"
              priority={1}
              title={
                isRemoteEnv && remoteSshHost
                  ? `Open SSH shell on ${remoteSshHost} in ${currentCwd}`
                  : `Open shell in ${currentCwd}`
              }
              onClick={() => props.onOpenShell(currentCwd)}
            >
              {shortCheckoutLabel}
            </seg>
          ) : null}
          {(activeThreadId || props.draftMode) && branchLabel ? (
            <seg
              key="foot_br"
              icon="git-branch"
              priority={2}
              title={
                props.draftMode
                  ? `Pick base branch for new thread (${actionHint("branch")})`
                  : `${checkoutKindLabel}${currentCwd ? ` · ${currentCwd}` : ""} — switch branch, PR, or diffs (${actionHint("branch")})`
              }
              onClick={() => props.onOpenBranchSheet()}
            >
              {branchLabel}
            </seg>
          ) : null}
          {primaryPr
            ? (() => {
                const snap = primaryPr.snapshot;
                const watch = primaryPr.watch;
                const isWatching = Boolean(watch && !watch.stoppedAt);
                const failedCount = watch?.failedChecks?.length ?? 0;
                const conflicting =
                  watch?.conflicting === true ||
                  snap?.mergeability?.toLowerCase() === "conflicting";
                const needsRebase = watch?.rebaseRequired === true || snap?.rebaseRequired === true;
                const checksState = snap?.checksState?.toLowerCase();
                const rawState = snap?.isDraft ? "draft" : snap?.state?.toLowerCase();

                const statusTag =
                  failedCount > 0
                    ? `✗ ${failedCount} failed`
                    : conflicting
                      ? "conflicts"
                      : needsRebase
                        ? "rebase"
                        : checksState === "failure" || checksState === "error"
                          ? "checks failed"
                          : watch?.checksPending || checksState === "pending"
                            ? isWatching
                              ? "watching CI"
                              : "checks…"
                            : watch?.passed || checksState === "success"
                              ? "✓"
                              : isWatching
                                ? "watching"
                                : null;

                const prTone: "success" | "error" | "warning" | "accent" | "muted" | undefined =
                  failedCount > 0 ||
                  conflicting ||
                  checksState === "failure" ||
                  checksState === "error"
                    ? "error"
                    : needsRebase || snap?.reviewDecision?.toLowerCase() === "changes_requested"
                      ? "warning"
                      : rawState === "merged" || watch?.passed || checksState === "success"
                        ? "success"
                        : isWatching || watch?.checksPending || checksState === "pending"
                          ? "accent"
                          : rawState === "closed" || rawState === "draft"
                            ? "muted"
                            : undefined;

                const labelParts = [`#${primaryPr.number}`, statusTag].filter((p): p is string =>
                  Boolean(p),
                );

                const prUrl = primaryPr.url?.trim() || undefined;
                const tipParts = [
                  `PR #${primaryPr.number}${snap?.title ? ` — ${snap.title}` : ""}`,
                  rawState ? `State: ${rawState}` : null,
                  snap?.reviewDecision ? `Review: ${snap.reviewDecision}` : null,
                  failedCount > 0
                    ? `Failed checks: ${watch!.failedChecks!.slice(0, 4).join(", ")}`
                    : null,
                  isWatching ? `Watching${watch?.until ? ` until ${watch.until}` : ""}` : null,
                  prUrl ? "Click to open PR" : null,
                ].filter((p): p is string => Boolean(p));

                const prKvItems: { readonly k: string; readonly v: string }[] = [];
                if (rawState) prKvItems.push({ k: "State", v: rawState });
                if (snap?.reviewDecision) {
                  prKvItems.push({
                    k: "Review",
                    v: snap.reviewDecision.toLowerCase().replace(/_/g, " "),
                  });
                }
                if (failedCount > 0) {
                  prKvItems.push({
                    k: "Failed",
                    v: watch!.failedChecks!.slice(0, 4).join(", "),
                  });
                } else if (checksState) {
                  prKvItems.push({ k: "Checks", v: checksState });
                }
                if (isWatching) {
                  prKvItems.push({
                    k: "Watch",
                    v: watch?.until ? `until ${watch.until}` : "active",
                  });
                }
                const prHovercard = (
                  <col gap="xs">
                    <text
                      spans={[
                        {
                          t: `PR #${primaryPr.number}`,
                          s:
                            prTone === "error"
                              ? "error strong"
                              : prTone === "success"
                                ? "success strong"
                                : "strong",
                        },
                        ...(snap?.title ? [{ t: ` · ${snap.title}`, s: "strong" }] : []),
                      ]}
                    />
                    {prKvItems.length > 0 ? <kv items={prKvItems} /> : null}
                    {prUrl ? <text spans={[{ t: "Click to open PR", s: "muted" }]} /> : null}
                  </col>
                ) as unknown as Node;

                return (
                  <seg
                    key="foot_pr"
                    icon="pr"
                    tone={prTone}
                    priority={2}
                    title={tipParts.join(" · ")}
                    hovercard={prHovercard}
                    href={prUrl}
                    actions={prUrl ? { click: "open", menu: ["open", "copy"] } : undefined}
                  >
                    {labelParts.join(" · ")}
                  </seg>
                );
              })()
            : null}
          {(linkedIssues && linkedIssues.length > 0
            ? linkedIssues
            : primaryIssue
              ? [primaryIssue]
              : []
          ).map((iss, idx) => {
            const issUrl = iss.url?.trim() || undefined;
            const issHovercard = iss.title
              ? ((
                  <col gap="xs">
                    <text spans={[{ t: iss.displayKey, s: "accent strong" }]} />
                    <text wrap="word">{iss.title}</text>
                    {issUrl ? <text spans={[{ t: "Click to open issue", s: "muted" }]} /> : null}
                  </col>
                ) as unknown as Node)
              : undefined;
            return (
              <seg
                key={`foot_iss_${idx}`}
                icon="link"
                priority={1}
                title={`Open ${iss.displayKey}${iss.title ? ` — ${iss.title}` : ""}`}
                hovercard={issHovercard}
                href={issUrl}
                actions={issUrl ? { click: "open", menu: ["open", "copy"] } : undefined}
              >
                {iss.displayKey}
              </seg>
            );
          })}
          {ctxMeter ? (
            <seg
              key="foot_ctx"
              side="right"
              priority={1}
              title={`Context window: ${ctxMeter.label}${ctxMeter.total ? ` / ${ctxMeter.total}` : ""} — click for breakdown & /compact`}
              hovercard={
                renderContextUsageHovercard(props.ctxUsage, props.modelLabel) as unknown as
                  Node | undefined
              }
              onClick={
                props.onOpenContextBreakdown ? () => props.onOpenContextBreakdown?.() : undefined
              }
            >
              {ctxMeter.label}
            </seg>
          ) : null}
        </status>,
        { composerPart: "extras" },
      )}
    </row>
  );

  return (
    <col key="dock">
      {props.reconnectingNotice ? (
        <card key="reconn" role="omp.error" head="Connection interrupted" tone="warning">
          <row key="reconn_row" gap="sm" align="center">
            <spinner key="reconn_sp" />
            <text key="reconn_msg" tone="warning">
              {props.reconnectingNotice}
            </text>
          </row>
        </card>
      ) : null}
      {props.lastError ? (
        <card key="err" role="omp.error" head="Connection / RPC error" tone="error">
          <row key="err_row" gap="sm" align="center">
            <text key="emsg">{props.lastError}</text>
            <spacer key="esp" grow={1} />
            {props.onDismissError ? (
              <button
                key="edism"
                size="sm"
                variant="quiet"
                onClick={() => props.onDismissError?.()}
              >
                Dismiss
              </button>
            ) : null}
          </row>
        </card>
      ) : null}

      {activityRow}

      {props.aboveComposerBanners ?? null}

      {renderOmpQueuedRunsRow({
        projection,
        editingQueuedRunId: props.editingQueuedRunId,
        onPromoteToSteer: (q, t) => props.onPromoteQueuedToSteer(q, t),
        onEditQueuedRun: props.onEditQueuedRun,
        onCancelQueuedRun: (q) => props.onCancelQueuedRun(q),
      })}

      {showSeparateAgentsStrip ? (
        renderMinimalSubagentStrip({
          projection,
          childShellsById,
          forceQuiet: hasPendingInDock,
          onOpenSheet: () => props.onOpenAgentsSheet(),
          onOpenChildThread: (childId) => props.onOpenChildThread(childId),
          onOpenRemoteChild: props.onOpenRemoteChild,
          onStopChildThread: (childId) => props.onStopChildThread(childId),
        })
      ) : showStandaloneAgentsPill ? (
        <row key="agents_pill_row" role="omp.hud.activity" gap="sm" align="center">
          <spacer key="ap_sp" grow={1} />
          {quietAgentsPill}
        </row>
      ) : null}

      {hasPendingInDock ? (
        <col key="pending_reqs" role="t3.ask.dock" gap="none">
          {pendingRequestNodes}
          {props.pendingAsk && props.pendingAsk.pendingCount > 1 ? (
            <text key="pending_more" role="t3.ask.more" tone="muted">
              {`${props.pendingAsk.pendingCount - 1} more waiting — Ctrl+1…${props.pendingAsk.options.length} targets the first card`}
            </text>
          ) : null}
        </col>
      ) : null}

      {withTspProps(
        <col key="composer" role="omp.editor" tone={running ? "pending" : undefined}>
          {!hasPendingInDock && props.waitingChildThread ? (
            <agent
              key="waiting_child"
              name={props.waitingChildThread.title}
              agent="Subagent"
              badges={[
                {
                  text:
                    props.waitingChildThread.kind === "approval"
                      ? "Needs approval"
                      : "Needs answer",
                  tone: "info",
                },
              ]}
              task={
                props.waitingChildThread.count > 1
                  ? `+${props.waitingChildThread.count - 1} more waiting — click to open`
                  : "Click to open"
              }
              status="parked"
              model={props.waitingChildThread.model}
              actions={{ click: "open-child" }}
              onAction={{
                "open-child": () => props.onOpenChildThread(props.waitingChildThread!.id),
              }}
            />
          ) : null}

          {parentThreadId ? (
            <row key="sub_exit_bar" role="t3.composer.exit_bar" gap="xs" align="center">
              {withTspProps(
                <button
                  key="sub_exit"
                  size="sm"
                  variant="quiet"
                  icon="arrow-left"
                  title={`Return to ${parentThreadTitle}`}
                  onClick={() => props.onSelectParentThread(parentThreadId)}
                >
                  {parentThreadTitle}
                </button>,
                { composerPart: "exit" },
              )}
              <text key="sub_sep" tone="muted">
                ›
              </text>
              {withTspProps(
                <text key="sub_crumb" tone="muted" truncate="end">
                  {threadTitle}
                </text>,
                { composerPart: "crumb" },
              )}
            </row>
          ) : null}

          {pendingAttachments.length > 0
            ? withTspProps(
                <row
                  key="pending_imgs"
                  role="t3.composer.attachments"
                  gap="xs"
                  align="center"
                  wrap
                  transition="layout"
                  transitionMs={160}
                >
                  {pendingAttachments.map((att) => (
                    <attachment
                      key={att.id}
                      motionKey={`att_${att.id}`}
                      variant="chip"
                      name={att.name}
                      mime={att.mimeType}
                      size={att.sizeBytes}
                      blob={att.blobId}
                      path={att.localPath}
                      removable
                      onAction={{
                        remove: () => props.onRemovePendingAttachment(att.id),
                      }}
                    />
                  ))}
                </row>,
                { composerPart: "attachments" },
              )
            : null}

          <row key="line" role="omp.composer.line" align="center">
            {withTspProps(
              <editor
                key="ed"
                text={draft.text}
                cursor={draft.cursor}
                ghost={editorGhost ?? ""}
                sendable={props.pendingAsk?.kind !== "question"}
                maxLines={8}
                placeholder={
                  !composerActive
                    ? `Pick or start a thread…`
                    : props.draftLaunching
                      ? "Starting thread…"
                      : props.pendingAsk?.kind === "question"
                        ? props.pendingAsk.takesText
                          ? "Type a custom answer…"
                          : `Choose an option above (Ctrl+1–${props.pendingAsk.options.length})…`
                        : props.pendingAsk?.kind === "approval"
                          ? "Type feedback to decline…"
                          : props.pendingAsk?.kind === "secret"
                            ? "Open the secret sheet above, or decline"
                            : running
                              ? "Steer (Enter) or queue (Alt+Enter)…"
                              : idlePlaceholder
                }
                onFocus={() => props.onFocusEditor()}
                onEdit={(ev) => props.onEditDraft(ev)}
                onUndo={() => props.onUndoDraft()}
                onSend={(ev) => props.onSendDraft(ev.text)}
              />,
              {
                markdown: true,
                ...(editorDecor.length > 0
                  ? {
                      decor: editorDecor.map((d) => ({
                        from: d.from,
                        to: d.to,
                        s: d.s,
                        ...(d.atomic ? { atomic: true } : {}),
                        ...(d.plain ? { plain: d.plain } : {}),
                      })),
                    }
                  : {}),
              },
            )}
          </row>

          {withTspProps(
            <row key="bar" role="omp.composer.bar" gap="xs" align="center">
              {composerActive ? (
                <>
                  {withTspProps(
                    <row
                      key="model_trigger"
                      role="omp.composer.model"
                      gap="xs"
                      align="center"
                      title={
                        providerLabel
                          ? `${providerLabel} · ${modelLabel}${effortControl ? ` · ${effortControl.currentLabel}` : ""} — model & effort (${actionHint("model")})`
                          : `Model & effort (${actionHint("model")})`
                      }
                      onClick={() => props.onOpenModelPicker()}
                    >
                      <row key="mprov" role="t3.composer.prov" align="center" gap="none">
                        <icon key="mic" name={modelIcon ?? "sparkles"} />
                        {providerMark ? (
                          <text
                            key="pmark"
                            role="t3.composer.pmark"
                            wrap="none"
                            title={
                              providerLabel ? `${providerLabel} (${providerMark})` : providerMark
                            }
                          >
                            {providerMark}
                          </text>
                        ) : null}
                      </row>
                      <text key="mlbl" role="t3.composer.model_lbl" wrap="none">
                        {modelLabel}
                      </text>
                      {effortControl
                        ? withTspProps(
                            <effort
                              key="ef_ic"
                              level={effortControl.glyphLevel}
                              levels={
                                effortControl.glyphLevels.length > 0
                                  ? effortControl.glyphLevels
                                  : undefined
                              }
                            />,
                            { composerPart: "effort" },
                          )
                        : null}
                      {fastModeControl?.active ? <icon key="fast_ic" name="bolt" /> : null}
                      <icon key="mchev" name="chev" />
                    </row>,
                    { composerPart: "model" },
                  )}
                  <row key="left_ctrls" role="omp.composer.mode" gap="xs" align="center">
                    <button
                      key="att_btn"
                      role="t3.composer.attach"
                      size="sm"
                      variant="quiet"
                      icon="plus"
                      title={`Attach file… (${actionHint("attachFile")})`}
                      onClick={() => props.onAttachFiles()}
                    />
                    <menu
                      key="prefs_menu"
                      role="t3.composer.prefs"
                      icon="sliders"
                      trigger="quiet"
                      size="sm"
                      variant="dense"
                      align="start"
                      title={`Permissions (${shortRuntimeModeLabel(runtimeMode, props.supportedRuntimeModes)}) & Thread options (${actionHint("prefs")})`}
                      items={buildComposerOptionsMenuItems({
                        runtimeMode,
                        supportedRuntimeModes: props.supportedRuntimeModes,
                        interactionMode,
                        supportsPlanMode: props.supportsPlanMode,
                        draftEditorMode: props.draftEditorMode,
                        hasDraftEditorChoice: Boolean(props.onChangeDraftEditorMode),
                        hasActiveThread: Boolean(activeThreadId && !props.draftMode),
                        hasCwd: currentCwd !== null,
                        isSettled: props.isSettled,
                        isPinned: props.isPinned,
                        autoSettleEnabled: props.autoSettleEnabled,
                        hasToggleSettle: Boolean(props.onToggleSettle),
                        hasTogglePin: Boolean(props.onTogglePin),
                        hasToggleAutoSettle: Boolean(props.onToggleAutoSettle),
                        hasRenameThread: Boolean(props.onRenameThread),
                        hasFindInThread: Boolean(props.onFindInThread),
                        hasForkThread: Boolean(props.onForkThread),
                        hasMarkUnread: Boolean(props.onMarkUnread),
                        hasSnooze: Boolean(props.onSnooze),
                        hasArchive: Boolean(props.onArchive),
                        hasDeleteThread: Boolean(props.onDeleteThread),
                        hasNewThread: Boolean(props.onNewThread),
                      })}
                      onAction={{
                        "perm:approval-required": () =>
                          props.onPickRuntimeMode
                            ? props.onPickRuntimeMode("approval-required")
                            : props.onOpenRuntimePicker(),
                        "perm:auto-accept-edits": () =>
                          props.onPickRuntimeMode
                            ? props.onPickRuntimeMode("auto-accept-edits")
                            : props.onOpenRuntimePicker(),
                        "perm:auto": () =>
                          props.onPickRuntimeMode
                            ? props.onPickRuntimeMode("auto")
                            : props.onOpenRuntimePicker(),
                        "perm:full-access": () =>
                          props.onPickRuntimeMode
                            ? props.onPickRuntimeMode("full-access")
                            : props.onOpenRuntimePicker(),
                        plan: () => props.onTogglePlanMode(),
                        "editor:tern": () => props.onChangeDraftEditorMode?.("tern"),
                        "editor:external": () => props.onChangeDraftEditorMode?.("external"),
                        settle: () => props.onToggleSettle?.(),
                        pin: () => props.onTogglePin?.(),
                        auto_settle: () => props.onToggleAutoSettle?.(),
                        rename: () => props.onRenameThread?.(),
                        find: () => props.onFindInThread?.(),
                        fork: () => props.onForkThread?.(),
                        unread: () => props.onMarkUnread?.(),
                        snooze: () => props.onSnooze?.(),
                        shell: () => {
                          if (currentCwd) props.onOpenShell(currentCwd);
                        },
                        new_thread: () => props.onNewThread?.(),
                        archive: () => props.onArchive?.(),
                        delete_thread: () => props.onDeleteThread?.(),
                        connection: () =>
                          props.onOpenConnectionPrefs
                            ? props.onOpenConnectionPrefs()
                            : props.onOpenPrefs(),
                      }}
                    />
                    {props.stashedCount && props.stashedCount > 0 && props.onOpenStash ? (
                      <button
                        key="stash_pill"
                        size="sm"
                        variant="quiet"
                        icon="stash"
                        title={`Prompt stash (${props.stashedCount} saved) — click or run /stashes`}
                        onClick={() => props.onOpenStash?.()}
                      >
                        {String(props.stashedCount)}
                      </button>
                    ) : null}
                    {interactionMode === "plan" ? (
                      <button
                        key="plan_pill"
                        size="sm"
                        variant="primary"
                        icon="compass"
                        on
                        title={`Plan mode ON — click or press ${actionHint("plan")} to exit`}
                        onClick={() => props.onTogglePlanMode()}
                      >
                        Plan
                      </button>
                    ) : null}
                    {fastModeControl?.active ? (
                      <button
                        key="fast_pill"
                        size="sm"
                        variant="quiet"
                        icon="bolt"
                        on
                        title="Fast mode ON — click to turn off"
                        onClick={() => props.onToggleFastMode()}
                      >
                        {fastModeControl.label}
                      </button>
                    ) : null}
                  </row>
                  {inlineStatusBar}
                  <row key="right_ctrls" role="omp.composer.mode" gap="xs" align="center">
                    <row key="send_grp" role="t3.composer.send" gap="sm" align="center">
                      {props.pendingAsk?.kind === "question" ? (
                        <>
                          {(props.pendingAsk.questionIndex ?? 0) > 0 && props.onQuestionPrevious ? (
                            <button
                              key="q_prev"
                              role="t3.composer.pill_btn"
                              size="sm"
                              variant="quiet"
                              onClick={() => props.onQuestionPrevious?.()}
                            >
                              Previous
                            </button>
                          ) : null}
                          <button
                            key="q_submit"
                            role="t3.composer.pill_btn"
                            size="sm"
                            variant={
                              props.canAdvanceOrSubmitQuestion === false ? "default" : "primary"
                            }
                            disabled={
                              props.canAdvanceOrSubmitQuestion === false
                                ? "Pick an option or type an answer"
                                : undefined
                            }
                            onClick={() => props.onQuestionAdvanceOrSubmit?.()}
                          >
                            {(props.pendingAsk.questionIndex ?? 0) + 1 <
                            (props.pendingAsk.questionCount ?? 1)
                              ? "Next question"
                              : (props.pendingAsk.questionCount ?? 1) > 1
                                ? "Submit answers"
                                : "Submit answer"}
                          </button>
                          {running ? (
                            <button
                              key="stop_inline"
                              role={forceStopArmed ? "t3.composer.pill_btn" : undefined}
                              size="sm"
                              variant="danger"
                              icon="stop"
                              title={
                                forceStopArmed
                                  ? `Force stop stuck agent process (${actionHint("stop")})`
                                  : `Stop running turn (${actionHint("stop")})`
                              }
                              onClick={() => props.onStopRun()}
                            >
                              {forceStopArmed ? "Force stop" : undefined}
                            </button>
                          ) : null}
                        </>
                      ) : running ? (
                        <>
                          {hasDraftContent ? (
                            <>
                              {props.pendingAsk?.kind !== "approval" ? (
                                <button
                                  key="queue_btn"
                                  size="sm"
                                  variant="quiet"
                                  icon="clock"
                                  title="Queue for after current turn (Alt+Enter)"
                                  onClick={() => props.onSendDraft(draft.text, "queue")}
                                />
                              ) : null}
                              <button
                                key="steer_btn"
                                size="sm"
                                variant="primary"
                                icon="arrow-up"
                                title={
                                  props.pendingAsk?.kind === "approval"
                                    ? "Decline with feedback (Enter)"
                                    : "Steer running turn (Enter)"
                                }
                                onClick={() =>
                                  props.onSendDraft(
                                    draft.text,
                                    props.pendingAsk?.kind === "approval" ? undefined : "steer",
                                  )
                                }
                              />
                            </>
                          ) : null}
                          <button
                            key="stop_inline"
                            role={forceStopArmed ? "t3.composer.pill_btn" : undefined}
                            size="sm"
                            variant="danger"
                            icon="stop"
                            title={
                              forceStopArmed
                                ? `Force stop stuck agent process (${actionHint("stop")})`
                                : `Stop running turn (${actionHint("stop")})`
                            }
                            onClick={() => props.onStopRun()}
                          >
                            {forceStopArmed ? "Force stop" : undefined}
                          </button>
                        </>
                      ) : (
                        <button
                          key="send_btn"
                          size="sm"
                          variant={
                            hasDraftContent || props.hasActivePlanFollowUp ? "primary" : "default"
                          }
                          icon={props.editingQueuedRunId ? "check" : "arrow-up"}
                          busy={props.draftLaunching}
                          disabled={
                            (!hasDraftContent && !props.hasActivePlanFollowUp) ||
                            props.draftLaunching
                              ? "Type a message to send"
                              : undefined
                          }
                          title={
                            props.editingQueuedRunId
                              ? "Save queued message (Enter)"
                              : !hasDraftContent && props.hasActivePlanFollowUp
                                ? "Implement proposed plan (Enter)"
                                : props.draftMode
                                  ? "Start thread (Enter) · Start in background (Ctrl+Enter)"
                                  : "Send message (Enter)"
                          }
                          onClick={() => props.onSendDraft(draft.text)}
                        />
                      )}
                    </row>
                  </row>
                </>
              ) : (
                <>
                  <button
                    key="pick_inline"
                    role="omp.composer.mode"
                    size="sm"
                    variant="quiet"
                    icon="list"
                    title={`Browse threads (${actionHint("threads")})`}
                    onClick={() => props.onOpenThreadPicker()}
                  >
                    Browse threads
                  </button>
                  {inlineStatusBar}
                </>
              )}
            </row>,
            { composerPart: "bar", hostChips: [] },
          )}
        </col>,
        {
          composerPart: "composer",
          ...(foldForApproval ? { folded: true } : {}),
        },
      )}

      {lastToast ? (
        <toast
          key={`toast_${lastToast.id}`}
          text={lastToast.text}
          tone={lastToast.tone}
          ttl={lastToast.action ? 5500 : 3500}
          action={lastToast.action}
          label={lastToast.label}
          onAction={
            lastToast.action
              ? {
                  [lastToast.action]: () => {
                    lastToast.onAction?.();
                  },
                }
              : undefined
          }
        />
      ) : null}
    </col>
  );
}
