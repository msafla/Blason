import { createInterface } from 'node:readline/promises';
import { defaultDataDir } from '../server/config';
import { readBackendInfo } from '../server/storage/runtime-files';
import { approveInTerminal } from './approve-terminal';

// Approves the AI's proposals from a terminal, for a client that shows no form.
// It holds no right of its own: it signs in like the browser, then calls the
// same routes. A pipe is refused: only a person types here.
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  process.stderr.write('Lancez cette commande vous-même, dans un terminal (docker exec -it).\n');
  process.exit(2);
}
const info = readBackendInfo(defaultDataDir(process.env));
if (!info) {
  process.stderr.write('BLASON ne tourne pas.\n');
  process.exit(1);
}

async function ask(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await lines.question(question)).trim();
  } finally {
    lines.close();
  }
}

/** Same, without showing what is typed. */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const { stdin } = process;
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve) => {
    let typed = '';
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (char === '\r' || char === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write('\n');
          resolve(typed);
          return;
        }
        typed = char === '\u007f' || char === '\b' ? typed.slice(0, -1) : typed + char;
      }
    };
    stdin.on('data', onData);
  });
}

process.exitCode = await approveInTerminal(info.origin, {
  ask,
  askHidden,
  say: (text) => process.stdout.write(`${text}\n`),
});
