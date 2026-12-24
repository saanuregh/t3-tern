/** @jsxImportSource @stencil-hq/tern */
import { connect, type JSX, type Key, type Session, type Surface } from "@stencil-hq/tern";
import pkg from "../../../package.json";
import type { T3Backend } from "../../t3/backend.ts";
import { writeOsc2 } from "../tern/ternBlocks.ts";

export interface TabEnvClient {
  readonly id: string;
  readonly label: string;
  readonly client: T3Backend;
}

export function resolveTabEnvClients(options: {
  readonly client: T3Backend;
  readonly clients?: readonly TabEnvClient[];
}): readonly TabEnvClient[] {
  return options.clients && options.clients.length > 0
    ? options.clients
    : [
        {
          id: options.client.descriptor.environmentId,
          label: options.client.descriptor.label,
          client: options.client,
        },
      ];
}

export function formatTabHostLabel(
  envClients: readonly TabEnvClient[],
  selectedEnvId: string,
): string {
  if (envClients.length <= 1) return envClients[0]!.label;
  return selectedEnvId === "all"
    ? `${envClients.length} hosts`
    : (envClients.find((e) => e.id === selectedEnvId)?.label ?? envClients[0]!.label);
}

export function cycleTabHostId(envClients: readonly TabEnvClient[], selectedEnvId: string): string {
  const cycle = ["all", ...envClients.map((e) => e.id)];
  return cycle[(cycle.indexOf(selectedEnvId) + 1) % cycle.length]!;
}

export async function openScreenTab(options: {
  readonly title: string;
  readonly commandName: string;
  readonly features: ("edit" | "undo" | "send")[];
}): Promise<{ readonly session: Session; readonly surface: Surface } | null> {
  const session = await connect({
    app: "t3-tern",
    version: pkg.version,
    features: options.features,
  });
  if (!session) {
    console.error(
      `t3-tern ${options.commandName} requires Tern (Tern Surface Protocol not detected).`,
    );
    return null;
  }
  writeOsc2(options.title);
  const surface = session.open({
    mode: "screen",
    font: "sans",
    title: options.title,
    closable: true,
  });
  return { session, surface };
}

export function renderHostFilterTabs(props: {
  readonly key: string;
  readonly envClients: readonly TabEnvClient[];
  readonly selectedEnvId: string;
  readonly onSelect: (id: string) => void;
}): JSX.Element | null {
  if (props.envClients.length <= 1) return null;
  return (
    <tabs
      key={props.key}
      variant="segmented"
      active={props.selectedEnvId}
      items={[
        { id: "all", label: "All hosts" },
        ...props.envClients.map((e) => ({ id: e.id, label: e.label })),
      ]}
      onSelect={(ev) => props.onSelect(ev.item)}
    />
  );
}

export function renderTabDock(props: {
  readonly prefix: string;
  readonly icon: string;
  readonly statusLabel: string;
  readonly hint: string;
  readonly toast: { readonly id: number; readonly text: string } | null;
}): JSX.Element {
  return (
    <col key={`${props.prefix}_dock`} gap="xs">
      {props.toast ? (
        <toast key={`${props.prefix}_toast_${props.toast.id}`} text={props.toast.text} ttl={3500} />
      ) : null}
      <status key={`${props.prefix}_status`}>
        <seg key="env" icon={props.icon}>
          {props.statusLabel}
        </seg>
        <seg key="keys" side="right">
          {props.hint}
        </seg>
      </status>
    </col>
  );
}

export async function runTabEventLoop(
  session: Session,
  handlers: {
    readonly onError: (msg: string) => void;
    readonly onKey: (key: Key) => void;
    readonly isTextInputFocused?: () => boolean;
    readonly onFocus?: (id: string) => void;
  },
): Promise<void> {
  for await (const input of session) {
    if (input.type === "clipboard") continue;
    if (input.type === "event") {
      if (input.event.ev === "error") handlers.onError(`Tern TSP error: ${input.event.msg}`);
      else if (input.event.ev === "focus" && typeof input.event.id === "string") {
        handlers.onFocus?.(input.event.id);
      }
      continue;
    }
    const { key } = input;
    if (key.ctrl && key.name === "c") break;
    if (
      key.name === "q" &&
      !key.ctrl &&
      !key.alt &&
      !key.meta &&
      !key.shift &&
      !handlers.isTextInputFocused?.()
    ) {
      break;
    }
    handlers.onKey(key);
  }
}
