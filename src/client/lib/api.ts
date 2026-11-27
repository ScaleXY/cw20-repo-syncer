import type {
  ApiError,
  CreateOrganizationInput,
  CreateSinkInput,
  CreateSourceInput,
  Delivery,
  DeliveryPage,
  Job,
  JobStatus,
  ManualSyncInput,
  Me,
  Organization,
  Overview,
  RepoSummary,
  Sink,
  Source,
  SourceDetail,
  UpdateOrganizationInput,
  UpdateSinkInput,
  UpdateSourceInput,
} from "../../shared/api";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

type Listener = () => void;
const sessionListeners = new Set<Listener>();

/** Subscribe to "the Access session is gone" (401 or Access login redirect). */
export function onSessionExpired(listener: Listener): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const err = (value as { error: unknown }).error;
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { message?: unknown }).message === "string" &&
    typeof (err as { code?: unknown }).code === "string"
  );
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      // Access answers an expired session with a redirect to its login page.
      // Following it cross-origin would fail opaquely, so detect it instead.
      redirect: "manual",
    });
  } catch {
    throw new ApiRequestError(0, "network", "Couldn't reach the server. Check your connection and try again.");
  }

  if (res.type === "opaqueredirect" || res.status === 401) {
    sessionListeners.forEach((fn) => fn());
    throw new ApiRequestError(401, "unauthorized", "Your Cloudflare Access session has expired.");
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (isApiError(data)) throw new ApiRequestError(res.status, data.error.code, data.error.message);
    throw new ApiRequestError(res.status, `http_${res.status}`, `Request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ""}).`);
  }
  return data as T;
}

const enc = encodeURIComponent;

function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

export interface DeliveryQuery {
  source_id?: string;
  sink_id?: string;
  status?: JobStatus;
  limit?: number;
  cursor?: string | null;
}

export const api = {
  me: () => request<Me>("GET", "/me"),
  overview: () => request<Overview>("GET", "/overview"),

  organizations: {
    list: () => request<Organization[]>("GET", "/organizations"),
    create: (input: CreateOrganizationInput) => request<Organization>("POST", "/organizations", input),
    rotate: (id: string, input: UpdateOrganizationInput) => request<Organization>("PATCH", `/organizations/${enc(id)}`, input),
    check: (id: string) => request<Organization>("POST", `/organizations/${enc(id)}/check`),
    remove: (id: string) => request<void>("DELETE", `/organizations/${enc(id)}`),
    repos: (id: string, q?: string) => request<RepoSummary[]>("GET", `/organizations/${enc(id)}/repos${qs({ q })}`),
  },

  sources: {
    list: () => request<Source[]>("GET", "/sources"),
    get: (id: string) => request<SourceDetail>("GET", `/sources/${enc(id)}`),
    create: (input: CreateSourceInput) => request<SourceDetail>("POST", "/sources", input),
    update: (id: string, input: UpdateSourceInput) => request<Source>("PATCH", `/sources/${enc(id)}`, input),
    installWebhook: (id: string) => request<SourceDetail>("POST", `/sources/${enc(id)}/install-webhook`),
    rotateSecret: (id: string) => request<SourceDetail>("POST", `/sources/${enc(id)}/rotate-secret`),
    remove: (id: string) => request<void>("DELETE", `/sources/${enc(id)}`),
  },

  sinks: {
    list: (sourceId?: string) => request<Sink[]>("GET", `/sinks${qs({ source_id: sourceId })}`),
    create: (input: CreateSinkInput) => request<Sink>("POST", "/sinks", input),
    update: (id: string, input: UpdateSinkInput) => request<Sink>("PATCH", `/sinks/${enc(id)}`, input),
    remove: (id: string) => request<void>("DELETE", `/sinks/${enc(id)}`),
    sync: (id: string, input: ManualSyncInput) => request<Delivery>("POST", `/sinks/${enc(id)}/sync`, input),
  },

  deliveries: {
    list: (query: DeliveryQuery) =>
      request<DeliveryPage>(
        "GET",
        `/deliveries${qs({
          source_id: query.source_id,
          sink_id: query.sink_id,
          status: query.status,
          limit: query.limit,
          cursor: query.cursor,
        })}`,
      ),
  },

  jobs: {
    retry: (id: string) => request<Job>("POST", `/jobs/${enc(id)}/retry`),
  },
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}
