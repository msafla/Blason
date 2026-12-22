import type { Transport } from '../../src/server/http/egress';

export type SlackCall = {
  url: string;
  token: string;
  body: { channel?: string; text?: string; blocks?: unknown[]; [key: string]: unknown };
};
export type Reply =
  | { status?: number; json?: unknown; text?: string; headers?: Record<string, string> }
  | 'network'
  /** Slack accepts the message, then the connection drops before the answer. */
  | 'lost';

/** Stands in for slack.com: records what would have left, answers what a test decides. */
export class FakeSlack {
  readonly calls: SlackCall[] = [];
  /** Messages that Slack accepted, whether or not BLASON saw the answer. */
  readonly delivered: SlackCall[] = [];
  reply: (call: SlackCall) => Reply = () => ({ json: { ok: true } });

  readonly transport: Transport = async (url, init) => {
    const headers = new Headers(init.headers);
    const call: SlackCall = {
      url,
      token: (headers.get('authorization') ?? '').replace('Bearer ', ''),
      body: JSON.parse(String(init.body)) as SlackCall['body'],
    };
    this.calls.push(call);
    const reply = this.reply(call);
    if (reply === 'network') throw new TypeError('fetch failed');
    if (reply === 'lost') {
      this.delivered.push(call);
      throw new TypeError('fetch failed');
    }
    const json = reply.json ?? { ok: false, error: 'not_json' };
    if ((json as { ok?: boolean }).ok === true && url.endsWith('chat.postMessage')) {
      this.delivered.push(call);
    }
    return new Response(reply.text ?? JSON.stringify(json), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json', ...reply.headers },
    });
  };

  get messages(): SlackCall[] {
    return this.calls.filter((call) => call.url.endsWith('chat.postMessage'));
  }

  clear(): void {
    this.calls.length = 0;
    this.delivered.length = 0;
  }
}
