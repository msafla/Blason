import { z } from 'zod';
import {
  BATCH,
  isEnabled,
  READ_OPERATIONS,
  type ReadOperation,
  WRITE_NAMES,
  WRITE_OPERATIONS,
} from '../server/mcp/operations';
import { MAX_BATCH_ITEMS } from '../shared/limits';
import { type McpPolicyDto, ProposalDtoSchema, requiredText } from '../shared/schemas';
import type { BackendClient } from './backend-client';
import type { AdapterLimitKind } from './rate-limit';
import { projectMcpOutput } from './sanitize';

export interface ToolOutput {
  status: string;
  data: unknown;
  sanitized_fields: string[];
}

/**
 * One operation of Code Mode. The backend validates the input; the output is
 * projected through `outputSchema` and cleaned before it reaches the host.
 */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  limit: AdapterLimitKind;
  readOnly: boolean;
  run(client: BackendClient, args: unknown): Promise<ToolOutput>;
}

function define(
  name: string,
  description: string,
  inputSchema: z.ZodType,
  outputSchema: z.ZodType,
  limit: AdapterLimitKind,
): ToolDef {
  return {
    name,
    description,
    inputSchema,
    outputSchema,
    limit,
    readOnly: limit !== 'write',
    async run(client, args) {
      const raw = (await client.dispatch(name, args)) as { status: string; data: unknown };
      const { data, sanitized_fields } = projectMcpOutput(raw.data, outputSchema);
      return { status: raw.status, data, sanitized_fields };
    },
  };
}

const APPROVAL =
  'Nothing changes until a person approves the proposal: this client asks them when the script ends.';

const CATALOG: ToolDef[] = [
  ...(Object.entries(READ_OPERATIONS) as [string, ReadOperation][]).map(([name, operation]) =>
    define(
      name,
      operation.description,
      operation.input,
      operation.output,
      operation.export ? 'export' : 'call',
    ),
  ),
  ...WRITE_NAMES.map((name) =>
    define(
      name,
      `${WRITE_OPERATIONS[name].description} ${APPROVAL}`,
      WRITE_OPERATIONS[name].input,
      ProposalDtoSchema,
      'write',
    ),
  ),
  define(
    BATCH,
    `Propose 1 to ${MAX_BATCH_ITEMS} writes in one approval. Prefer it for several changes. A line may use a short name created by an earlier line. The kept lines are applied together or not at all. ${APPROVAL}`,
    z
      .object({
        summary: requiredText(300).describe('One sentence for the person who approves'),
        items: z
          .array(
            z
              .object({
                operation: z.enum(WRITE_NAMES),
                input: z.unknown().describe('Input of that operation'),
              })
              .strict(),
          )
          .min(1)
          .max(MAX_BATCH_ITEMS),
      })
      .strict(),
    ProposalDtoSchema,
    'write',
  ),
];

/** Exactly the operations permitted by the persisted MCP policy, in a stable order. */
export function toolCatalog(policy: Omit<McpPolicyDto, 'updated_at'>): ToolDef[] {
  return CATALOG.filter((def) => isEnabled(policy, def.name));
}
