export interface JobMessage {
  jobId: string;
}

// Secrets are omitted from the generated Env: `wrangler types` only lists them when .dev.vars exists.
export interface WorkerEnv extends Omit<Env, "JOBS" | "ENCRYPTION_KEY" | "ACCESS_DEV_BYPASS"> {
  JOBS: Queue<JobMessage>;
  ENCRYPTION_KEY?: string;
  ACCESS_DEV_BYPASS?: string;
}

export const MAX_QUEUE_RETRIES = 6;
