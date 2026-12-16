/** Philippine Standard Time is UTC+8 all year (no daylight saving). */
const PHT_OFFSET_MS = 8 * 3600_000;

/** The next time the clock in the Philippines shows hour:minute, after `now`. */
export function nextDailyPht(hour: number, minute: number, now = new Date()): Date {
  const pht = new Date(now.getTime() + PHT_OFFSET_MS);
  let at =
    Date.UTC(pht.getUTCFullYear(), pht.getUTCMonth(), pht.getUTCDate(), hour, minute) -
    PHT_OFFSET_MS;
  if (at <= now.getTime()) at += 24 * 3600_000;
  return new Date(at);
}

export interface Job {
  name: string;
  /** Returns when the job should next run. */
  next(now: Date): Date;
  run(): Promise<void>;
}

/**
 * Runs each job at its time; a job never overlaps itself. In-process timers are enough for the
 * daily and hourly jobs of Step 1; the queued jobs of Step 5 use the database job table.
 */
export class Scheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<string>();
  private stopped = false;

  constructor(
    private readonly jobs: Job[],
    private readonly onError: (job: string, e: unknown) => void,
  ) {}

  start(): void {
    for (const j of this.jobs) this.plan(j);
  }

  private plan(j: Job): void {
    if (this.stopped) return;
    const wait = Math.max(0, j.next(new Date()).getTime() - Date.now());
    // Timers cannot wait longer than about 24.8 days; daily and hourly jobs never come close.
    this.timers.set(
      j.name,
      setTimeout(() => void this.fire(j), wait),
    );
  }

  private async fire(j: Job): Promise<void> {
    if (!this.running.has(j.name)) {
      this.running.add(j.name);
      try {
        await j.run();
      } catch (e) {
        this.onError(j.name, e);
      } finally {
        this.running.delete(j.name);
      }
    }
    this.plan(j);
  }

  /** Stops planning new runs and waits for running jobs to finish. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    while (this.running.size > 0) await new Promise((r) => setTimeout(r, 100));
  }
}
