/** A fresh key pair for an agent, made here in the browser (ES256, which every browser supports). Only the public half ever leaves it, to be registered. */
export interface AgentKey {
  publicJwk: { kty: string; crv: string; x: string; y: string };
  privateJwk: { kty: string; crv: string; x: string; y: string; d: string };
}

export async function makeAgentKey(subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<AgentKey> {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = await subtle.exportKey('jwk', pair.publicKey);
  const priv = await subtle.exportKey('jwk', pair.privateKey);
  // Only the members the server and the SDK expect (the browser adds "ext" and "key_ops").
  return {
    publicJwk: { kty: pub.kty!, crv: pub.crv!, x: pub.x!, y: pub.y! },
    privateJwk: { kty: priv.kty!, crv: priv.crv!, x: priv.x!, y: priv.y!, d: priv.d! }
  };
}

export interface AgentFileInput {
  origin: string;
  projectId: string;
  projectName: string;
  principalId: string;
  keyId: string;
  privateJwk: AgentKey['privateJwk'];
}

/** The file the owner gives the agent. It holds the private key: whoever has it can act as this agent, within what the owner allowed. */
export function agentFile(i: AgentFileInput): string {
  return JSON.stringify(
    {
      custody_core_url: i.origin,
      api_description: `${i.origin}/api/v2/openapi.json`,
      project_id: i.projectId,
      principal_id: i.principalId,
      key_id: i.keyId,
      algorithm: 'ES256',
      private_key_jwk: i.privateJwk
    },
    null,
    2
  ) + '\n';
}

/** Plain instructions to paste to the agent, with nothing secret in them. */
export function agentBrief(i: { origin: string; projectName: string; fileName: string; canPush: boolean }): string {
  return [
    `You have been given access to the project "${i.projectName}" through Custody Core.`,
    ``,
    `Server: ${i.origin}`,
    `API description (OpenAPI): ${i.origin}/api/v2/openapi.json`,
    `Your credentials: the file ${i.fileName} (keep it private: never commit it, never print it).`,
    ``,
    `Signing in: send "Authorization: Bearer <JWT>" on every request. The JWT is signed with ES256 using private_key_jwk from the file; header { alg: "ES256", kid: <key_id> }; claims { iss: <principal_id>, sub: <principal_id>, aud: "custody-core", iat, exp (at most 300 seconds after iat), jti (a new unique value every time) }.`,
    ``,
    `How to work: ask for a work session (POST /api/v2/work-sessions) saying what you want to do. The owner must approve it before anything starts. ${i.canPush ? 'Once approved you receive a git address and a short-lived credential for a limited copy of the code, and you push your changes to your own branch. ' : 'Once approved you can read the limited copy of the code, but you cannot push changes. '}Nothing you do reaches the main version of the code unless the owner approves it.`,
    ``,
    `Details are in the API description.`
  ].join('\n');
}
