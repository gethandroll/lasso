/** Who sent a request, as Cloudflare Access vouches: the owner (a token with an email) or an agent (a service token). */
export type Caller = { kind: 'person'; email: string } | { kind: 'agent'; name: string };
