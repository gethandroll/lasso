import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Caller } from '../shared/caller';

export type AccessClaims = JWTPayload & { email?: string; common_name?: string };
/** The claims of a request's token, when it was minted for this Access app. */
export type Verify = (request: Request, audience: string) => Promise<AccessClaims | null>;

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Checks the token Cloudflare Access puts on every request it lets through.
 * Access already blocks anyone it doesn't let in; this guards against requests that reach the Worker another way.
 */
export function accessVerifier(teamDomain: string): Verify {
  const issuer = `https://${teamDomain}`;
  if (!jwks.has(issuer)) jwks.set(issuer, createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)));
  const keys = jwks.get(issuer)!;
  return async (request, audience) => {
    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token || !audience) return null;
    try {
      const { payload } = await jwtVerify(token, keys, { issuer, audience });
      return payload as AccessClaims;
    } catch {
      return null;
    }
  };
}

/** Who Access says is calling: a person has an email, an agent's service token has a common name and none. */
export async function callerOf(request: Request, env: Env, verify: Verify): Promise<Caller | null> {
  const claims = await verify(request, env.ACCESS_AUD);
  if (!claims) return null;
  if (claims.email) return { kind: 'person', email: claims.email };
  if (claims.common_name) return { kind: 'agent', name: claims.common_name };
  return null;
}
