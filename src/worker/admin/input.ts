import type { Context } from "hono";
import { z } from "zod";
import type { AppContext } from "../access";
import { validationError } from "../errors";

export async function jsonInput<T>(context: Context<AppContext>, schema: z.ZodType<T>, optional = false): Promise<T> {
  let decoded: unknown;
  try {
    const body = await context.req.text();
    decoded = optional && !body ? {} : JSON.parse(body);
  } catch {
    throw validationError("Request body must be valid JSON");
  }
  return parseInput(schema, decoded);
}

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message);
  throw validationError(issues.join("; "));
}

export const uuid = z.uuid();
export const login = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,38}$/i, "Enter a GitHub login");
export const token = z.string().trim().min(1).max(4096);
export const repoName = z.string().trim().regex(/^(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i, "Enter a repo name without an owner");

export const branchName = z.string().min(1).max(255).regex(/^\S+$/, "Branch names cannot contain whitespace");
export const branches = z.array(branchName).transform((values) => [...new Set(values)]);
