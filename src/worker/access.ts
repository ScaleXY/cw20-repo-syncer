import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono";
import type { WorkerEnv } from "./env";
import { HttpError } from "./errors";

export type AppContext = { Bindings: WorkerEnv; Variables: { email: string } };
export type AccessKeys = (issuer: string) => JWTVerifyGetKey;

const remoteKeys = new Map<string, JWTVerifyGetKey>();

function accessKeys(issuer: string): JWTVerifyGetKey {
  const existing = remoteKeys.get(issuer);
  if (existing) return existing;
  const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
  remoteKeys.set(issuer, keys);
  return keys;
}

export function verifyAccess(getKeys: AccessKeys = accessKeys): MiddlewareHandler<AppContext> {
  return async (context, next) => {
    const hostname = new URL(context.req.url).hostname;
    if (context.env.ACCESS_DEV_BYPASS === "true" && (hostname === "localhost" || hostname === "127.0.0.1")) {
      context.set("email", "dev@localhost");
      return next();
    }

    const issuer = context.env.ACCESS_TEAM_DOMAIN?.trim().replace(/\/+$/, "");
    const audience = context.env.ACCESS_AUD?.trim();
    if (!issuer || !audience || !URL.canParse(issuer) || new URL(issuer).protocol !== "https:") {
      throw new HttpError(500, "access_config", "Cloudflare Access is not configured");
    }

    const token = context.req.header("Cf-Access-Jwt-Assertion") || getCookie(context, "CF_Authorization");
    const unauthorized = new HttpError(401, "unauthorized", "A valid Cloudflare Access token is required");
    if (!token) throw unauthorized;

    let email: unknown;
    try {
      const verified = await jwtVerify(token, getKeys(issuer), {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "email"],
      });
      email = verified.payload.email;
    } catch {
      throw unauthorized;
    }
    if (typeof email !== "string" || !email) throw unauthorized;
    context.set("email", email);
    return next();
  };
}
