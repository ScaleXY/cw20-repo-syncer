import type {
  Delivery, DeliveryStatus, Job, Organization, Sink, Source, SourceDetail,
} from "../shared/api";
import { decrypt } from "./crypto";

type Flags = Pick<Sink, "enabled" | "sync_on_push" | "mirror_releases">;
type DbFlags = { [Key in keyof Flags]: 0 | 1 };

export type OrganizationRow = Organization & { token_ciphertext: string };
export type SourceRow = Omit<Source, "enabled" | "webhook_url" | "full_name"> & {
  enabled: 0 | 1;
  hook_token: string;
  webhook_secret_ciphertext: string;
  pending_webhook_secret_ciphertext: string | null;
};
export type SinkRow = Omit<Sink, keyof Flags | "branches" | "full_name"> & DbFlags & { branches: string };
export type DeliveryRow = Omit<Delivery, "event" | "jobs"> & { event: string };

export type SourceRecord = Pick<SourceRow, "id" | "owner" | "repo" | "default_branch"
  | "enabled" | "webhook_secret_ciphertext" | "pending_webhook_secret_ciphertext">;
export type SinkSelection = Pick<SinkRow, "id" | "branches" | "sync_on_push" | "mirror_releases">;

export function mapOrganization({ token_ciphertext: _, ...row }: OrganizationRow): Organization {
  return row;
}

export function webhookUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/webhooks/${token}`;
}

export function mapSource(row: SourceRow, baseUrl: string): Source {
  const {
    hook_token, webhook_secret_ciphertext: _, pending_webhook_secret_ciphertext: _pending, enabled, ...fields
  } = row;
  return {
    ...fields, enabled: Boolean(enabled), full_name: `${row.owner}/${row.repo}`,
    webhook_url: webhookUrl(baseUrl, hook_token),
  };
}

export async function mapSourceDetail(row: SourceRow, baseUrl: string, key: string | undefined): Promise<SourceDetail> {
  return {
    ...mapSource(row, baseUrl),
    webhook_secret: await decrypt(row.webhook_secret_ciphertext, key),
  };
}

export function decodeBranches(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((branch): branch is string => typeof branch === "string")) {
    throw new Error("Stored sink branches must be a JSON array of strings");
  }
  return parsed;
}

export function mapSink(row: SinkRow): Sink {
  return {
    ...row, full_name: `${row.owner}/${row.repo}`, branches: decodeBranches(row.branches),
    enabled: Boolean(row.enabled), sync_on_push: Boolean(row.sync_on_push),
    mirror_releases: Boolean(row.mirror_releases),
  };
}

export function mapJob(row: Job): Job {
  return row;
}

function deliveryEvent(event: string): Delivery["event"] {
  switch (event) {
    case "push":
    case "release":
    case "ping":
    case "manual":
      return event;
    default:
      return "ping";
  }
}

export function mapDelivery(row: DeliveryRow, jobs: Job[]): Delivery {
  const event = deliveryEvent(row.event);
  return { ...row, event, ...(event !== row.event && { github_event: row.event }), jobs };
}

export interface DeliveryInsert {
  id: string;
  sourceId: string;
  githubDeliveryId: string | null;
  event: string;
  action: string | null;
  ref: string | null;
  sha: string | null;
  tag: string | null;
  actor: string | null;
  summary: string;
  status: DeliveryStatus;
  ignoredReason: string | null;
  receivedAt: string;
}

export interface JobInsert {
  sinkId: string;
  kind: Job["kind"];
  branch?: string;
  tag?: string;
  sha?: string | null;
  params?: Record<string, unknown>;
}
