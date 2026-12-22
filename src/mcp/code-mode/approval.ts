import { randomUUID } from 'node:crypto';
import {
  type InputRequiredResult,
  inputRequired,
  inputResponse,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server';
import { changesOf, numberedLines, operationText, targetOf } from '../../shared/proposal-text';
import { type AssistantDecision, type ProposalDto, ProposalDtoSchema } from '../../shared/schemas';
import type { BackendClient } from '../backend-client';
import { projectMcpOutput, sanitizeText } from '../sanitize';
import { errorCode } from '../tools';
import { approvalForm, type FormChange, lineKey } from './form';

/** What a person types to answer outside the assistant and outside the browser. */
export const APPROVE_COMMAND = 'docker exec -it blason /nodejs/bin/node dist/mcp/approve.js';
/** A person must read everything that they accept: a longer list is not asked here. */
export const MAX_FORM_LINES = 10;
/** The person may be away; the proposals themselves live longer. */
export const FORM_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_WAITING = 50;
const KEY = 'approval';

type ElicitForm = Parameters<typeof inputRequired.elicit>[0];
type Outcome = { status: string; [key: string]: unknown };
type Waiting = { proposals: ProposalDto[]; at: number; finish: (approval: Outcome) => unknown };

type Meta = {
  'io.modelcontextprotocol/clientCapabilities'?: { elicitation?: Record<string, unknown> };
  'io.modelcontextprotocol/clientInfo'?: { name?: string };
};
const metaOf = (context: ServerContext): Meta => (context.mcpReq.envelope ?? {}) as Meta;

function canAsk(server: McpServer, context: ServerContext): boolean {
  const { elicitation } =
    metaOf(context)['io.modelcontextprotocol/clientCapabilities'] ??
    server.server.getClientCapabilities() ??
    {};
  // An empty object means forms; `url` alone does not.
  return elicitation !== undefined && ('form' in elicitation || !('url' in elicitation));
}

function clientName(server: McpServer, context: ServerContext): string {
  const name =
    metaOf(context)['io.modelcontextprotocol/clientInfo']?.name ??
    server.server.getClientVersion()?.name ??
    '';
  return sanitizeText(name).trim().slice(0, 80) || 'client inconnu';
}

/** The lines of the proposals, in the words of the interface. */
export function formChanges(proposals: ProposalDto[]): FormChange[] {
  return numberedLines(proposals).map(({ operation, before, after, depends_on }) => {
    const target = targetOf(before);
    return {
      title: operationText(operation),
      rows: [
        ...(target ? [{ label: 'Fiche', text: target }] : []),
        ...changesOf(before, after).flatMap(({ label, before: old, after: next }) =>
          before
            ? [
                { label: `${label}, avant`, text: old },
                { label: `${label}, après`, text: next },
              ]
            : [{ label, text: next }],
        ),
        ...(depends_on.length > 0
          ? [{ label: 'Dépend de la ligne', text: depends_on.join(', ') }]
          : []),
      ],
    };
  });
}

/** One answer for lines numbered across all the proposals of a script. */
export function decisionsFor(
  proposals: ProposalDto[],
  decision: 'approve' | 'reject',
  except: number[],
): Omit<AssistantDecision, 'client'>[] {
  let first = 0;
  return proposals.map(({ id, items }) => {
    const kept = items
      .filter((_, index) => !except.includes(first + index + 1))
      .map((item) => item.item_no);
    first += items.length;
    if (decision === 'reject' || kept.length === 0) return { proposal_id: id, decision: 'reject' };
    return {
      proposal_id: id,
      decision: 'approve',
      ...(kept.length < items.length ? { items: kept } : {}),
    };
  });
}

const pending = (reason: string): Outcome => ({
  status: 'pending',
  reason,
  next: `Nothing was applied. Do not approve it yourself and do not work around it. Tell the person that they can answer in their own terminal with: ${APPROVE_COMMAND}`,
});

/**
 * Asks the person who runs the assistant, in that assistant. The question comes
 * after the script, so its time limit does not run while the person reads, and
 * the script never runs twice.
 */
export class ApprovalDesk {
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly client: BackendClient) {}

  /** The final result, or the form to show first. */
  ask<T>(
    server: McpServer,
    context: ServerContext,
    proposals: ProposalDto[],
    finish: (approval: Outcome) => T,
  ): T | InputRequiredResult {
    if (!this.client.policy().assistant_approval) return finish(pending('disabled'));
    if (!canAsk(server, context)) return finish(pending('client_without_forms'));
    const changes = formChanges(proposals);
    const form = changes.length > MAX_FORM_LINES ? null : approvalForm('BLASON', changes);
    if (!form) {
      return finish(pending('too_long_for_a_form'));
    }

    const now = Date.now();
    for (const [key, entry] of this.waiting) {
      if (this.waiting.size >= MAX_WAITING || entry.at + FORM_TIMEOUT_MS < now) {
        this.waiting.delete(key);
      }
    }
    const ticket = randomUUID();
    this.waiting.set(ticket, { proposals, at: now, finish });
    return inputRequired({
      inputRequests: { [KEY]: inputRequired.elicit(form as ElicitForm) },
      requestState: ticket,
    });
  }

  /** The person answered: null when this call is not an answer. */
  async answer(server: McpServer, context: ServerContext): Promise<{ result: unknown } | null> {
    const ticket = context.mcpReq.requestState<unknown>();
    if (ticket === undefined) return null;
    const entry = typeof ticket === 'string' ? this.waiting.get(ticket) : undefined;
    if (!entry) throw new Error('approval_expired');
    // Once only: a repeated answer finds nothing.
    this.waiting.delete(ticket as string);
    const { proposals, finish } = entry;

    const response = inputResponse(context.mcpReq.inputResponses, KEY);
    if (response.kind !== 'elicit' || response.action !== 'accept') {
      return { result: finish(pending('form_closed')) };
    }
    const { decision, ...lines } = response.content ?? {};
    if (decision !== 'approve' && decision !== 'reject') {
      return { result: finish(pending('unreadable_answer')) };
    }
    const excluded = numberedLines(proposals)
      .map((line) => line.item_no)
      .filter((no) => lines[lineKey(no)] === false);
    const client = clientName(server, context);
    const settled: unknown[] = [];
    for (const each of decisionsFor(proposals, decision, excluded)) {
      try {
        const raw = await this.client.decide({ ...each, client });
        const { data } = projectMcpOutput(raw, ProposalDtoSchema);
        const { id, state, items } = data as ProposalDto;
        settled.push({
          proposal_id: id,
          state,
          items: items.map(({ item_no, operation, state: line, result }) => ({
            item_no,
            operation,
            state: line,
            result,
          })),
        });
      } catch (error) {
        settled.push({ proposal_id: each.proposal_id, error: errorCode(error) });
      }
    }
    return { result: finish({ status: 'answered', decision, proposals: settled }) };
  }
}
