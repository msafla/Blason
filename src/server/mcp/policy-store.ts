import { MCP_PERMISSIONS, type McpPolicyDto } from '../../shared/schemas';
import { withRegistryMutation } from '../db/database';
import type { Runtime } from '../runtime';
import { writeBackendInfo } from '../storage/runtime-files';

export function getMcpPolicy(rt: Runtime): McpPolicyDto {
  const row = rt.db.db.prepare('SELECT * FROM mcp_policy WHERE id = 1').get() as Record<
    string,
    number | string
  >;
  return {
    ...Object.fromEntries(MCP_PERMISSIONS.map((key) => [key, row[key] === 1])),
    updated_at: String(row.updated_at),
  } as McpPolicyDto;
}

/** What the AI may really do: without a sign-in nobody can be asked to approve, so no write. */
export function effectivePolicy(rt: Runtime): McpPolicyDto {
  const policy = getMcpPolicy(rt);
  if (rt.config.auth.mode === 'code') return policy;
  // The client cannot say who answers: a team approves with a named account.
  if (rt.config.auth.mode === 'team') return { ...policy, assistant_approval: false };
  return {
    ...policy,
    assistant_approval: false,
    directory_enabled: false,
    credentials_enabled: false,
    rotation_enabled: false,
    alerts_enabled: false,
  };
}

/** Tells the adapter where the backend is and which operations to show. */
export function publishBackendInfo(rt: Runtime): void {
  writeBackendInfo(rt.dataDir, {
    origin: rt.config.localOrigin,
    epoch: rt.engineEpoch,
    policy: effectivePolicy(rt),
  });
}

export function updateMcpPolicy(
  rt: Runtime,
  patch: { [key in (typeof MCP_PERMISSIONS)[number]]?: boolean | undefined },
): McpPolicyDto {
  const after = withRegistryMutation(rt, (tx) => {
    const before = getMcpPolicy(rt);
    for (const key of MCP_PERMISSIONS) {
      const value = patch[key];
      if (value === undefined) continue;
      tx.db
        .prepare(`UPDATE mcp_policy SET ${key} = ?, updated_at = ? WHERE id = 1`)
        .run(value ? 1 : 0, tx.nowUtc);
    }
    const next = getMcpPolicy(rt);
    tx.audit({ entity_type: 'mcp_policy', entity_id: '1', action: 'updated', before, after: next });
    return next;
  });
  publishBackendInfo(rt);
  return after;
}
