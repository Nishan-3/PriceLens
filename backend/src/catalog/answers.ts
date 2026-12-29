/** A finished reply: its JSON is written once, however many visitors receive it. */
export interface Answer {
  status: number;
  text: string;
}

/**
 * Identical requests that overlap share one piece of work, and good answers can be kept for a short while.
 * Bounded by count and by size; the oldest answer leaves first.
 */
export class AnswerStore {
  private kept = new Map<string, Answer & { at: number }>();
  private running = new Map<string, Promise<Answer>>();
  private chars = 0;

  constructor(private keepMs: () => number, private maxEntries = 2_000, private maxChars = 32_000_000) {}

  get size(): number {
    return this.kept.size;
  }

  async get(key: string, keep: boolean, work: () => Promise<{ status: number; body: unknown }>): Promise<Answer> {
    const hit = this.kept.get(key);
    if (hit && Date.now() - hit.at < this.keepMs()) return hit;
    const busy = this.running.get(key);
    if (busy) return busy;
    let task: Promise<Answer> | null = null;
    task = (async () => {
      try {
        const { status, body } = await work();
        const answer = { status, text: JSON.stringify(body) };
        // Work begun before `clear` still answers its callers but is not remembered.
        if (keep && status === 200 && this.running.get(key) === task) this.remember(key, answer);
        return answer;
      } finally {
        if (this.running.get(key) === task) this.running.delete(key);
      }
    })();
    this.running.set(key, task);
    return task;
  }

  clear(): void {
    this.kept.clear();
    this.running.clear();
    this.chars = 0;
  }

  private remember(key: string, answer: Answer): void {
    this.drop(key);
    this.kept.set(key, { ...answer, at: Date.now() });
    this.chars += answer.text.length;
    while (this.kept.size > this.maxEntries || this.chars > this.maxChars) this.drop(this.kept.keys().next().value!);
  }

  private drop(key: string): void {
    this.chars -= this.kept.get(key)?.text.length ?? 0;
    this.kept.delete(key);
  }
}
