/** Terminal questions (one readline per question, so the runner never holds stdin). */
import { createInterface } from 'readline/promises';

export async function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY && process.env.POINTWISE_SYNC_ANSWERS === undefined) return '';
  // tests and scripted runs: answers separated by "|"
  if (process.env.POINTWISE_SYNC_ANSWERS !== undefined) {
    const all = process.env.POINTWISE_SYNC_ANSWERS.split('|');
    const a = all.shift() ?? '';
    process.env.POINTWISE_SYNC_ANSWERS = all.join('|');
    process.stdout.write(`${question}${a}\n`);
    return a;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

export async function yes(question: string, dflt = false): Promise<boolean> {
  const a = (await ask(`${question} ${dflt ? '[Y/n]' : '[y/N]'} `)).toLowerCase();
  return a ? a === 'y' || a === 'yes' : dflt;
}
