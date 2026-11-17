import {
  DEFAULT_AT,
  FREQS,
  PERIOD_DAYS,
  lastSlot,
  parseAt,
  type Freq,
} from "../../shared/schedule.ts";
import type { Task } from "../../shared/schemas.ts";
import type { LoadedConfig } from "../config/load.ts";
import { log } from "../log.ts";
import { execute, type Side, type Target } from "./jobs.ts";

export type { Side } from "./jobs.ts";
import { notify } from "./notify.ts";
import { parseDate, type JobState, type State } from "./state.ts";

const TICK_MS = 5000;
const RENOTIFY_MS = 12 * 3600 * 1000;

export interface Job {
  task: Task;
  side: Side;
  target: Target;
  key: string;
}

export type JobStatus = "done" | "due" | "waiting" | "given_up" | "running";

export interface RunningInfo {
  startedAt: Date;
  step: string;
}

export interface StatusRow {
  key: string;
  task: string;
  client: string;
  type: Task["type"];
  side: Side;
  freq: Freq;
  at: string;
  keep?: number;
  status: JobStatus;
  lastSuccess: string | null;
  lastSuccessAt: string | null;
  nextAttempt: string | null;
  attempts: number;
  lastError: string | null;
  runningSince: string | null;
  step: string | null;
}

export function buildJobs(config: LoadedConfig): Job[] {
  const jobs: Job[] = [];
  for (const task of config.tasks) {
    if (!task.enabled) continue;
    const mirror = task.type === "s3";
    for (const side of ["local", "s3"] as const) {
      for (const freq of FREQS) {
        const opts = task[side][freq];
        if (!opts) continue;
        const at = opts.at ?? DEFAULT_AT[freq];
        jobs.push({
          task,
          side,
          target: {
            freq,
            at,
            schedule: parseAt(freq, at),
            keep: mirror ? undefined : (opts.keep ?? config.settings.keep_defaults[freq]),
          },
          key: `${task.name}/${side}/${freq}`,
        });
      }
    }
  }
  return jobs;
}

export class Scheduler {
  config: LoadedConfig;
  readonly state: State;
  jobs: Job[];
  readonly startedAt = new Date();
  readonly running = new Map<string, RunningInfo>();
  private readonly forced = new Set<string>();
  private active = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopping = false;

  constructor(config: LoadedConfig, state: State) {
    this.config = config;
    this.state = state;
    this.jobs = buildJobs(config);
  }

  reload(config: LoadedConfig): void {
    this.config = config;
    const keys = new Set(buildJobs(config).map((job) => job.key));
    for (const key of this.forced) if (!keys.has(key)) this.forced.delete(key);
    this.jobs = buildJobs(config);
    log.info(`конфиг перечитан, задач в расписании: ${this.jobs.length}`);
  }

  private statusOf(job: Job, now: Date): { slot: Date; status: JobStatus } {
    const slot = lastSlot(job.target.schedule, now);
    const record = this.state.get(job.key);
    const lastOk = parseDate(record.last_success);
    if (lastOk && lastOk >= slot) return { slot, status: "done" };
    if (record.pending_slot === slot.toISOString()) {
      if ((record.attempts ?? 0) >= this.config.settings.max_attempts) {
        return { slot, status: "given_up" };
      }
      const retry = parseDate(record.next_attempt);
      if (retry && retry > now) return { slot, status: "waiting" };
    }
    return { slot, status: "due" };
  }

  private blocked(job: Job, now: Date): boolean {
    for (const [key] of this.running) {
      if (key.startsWith(`${job.task.name}/`)) return true;
    }
    if (job.side === "s3") {
      for (const other of this.jobs) {
        if (other.task.name !== job.task.name || other.side !== "local") continue;
        const { status } = this.statusOf(other, now);
        if (status === "due" || status === "waiting") return true;
      }
    }
    return false;
  }

  private due(now: Date): Array<{ job: Job; slot: Date }> {
    const items: Array<{ job: Job; slot: Date; forced: boolean }> = [];
    for (const job of this.jobs) {
      if (this.forced.has(job.key)) {
        items.push({
          job,
          slot: lastSlot(job.target.schedule, now),
          forced: true,
        });
        continue;
      }
      const { slot, status } = this.statusOf(job, now);
      if (status === "due") items.push({ job, slot, forced: false });
    }
    items.sort((a, b) => {
      const diff = a.slot.getTime() - b.slot.getTime();
      if (diff !== 0) return diff;
      return Number(a.job.side === "s3") - Number(b.job.side === "s3");
    });
    return items.map(({ job, slot }) => ({ job, slot }));
  }

  trigger(keys: string[]): string[] {
    const existing = new Set(this.jobs.map((job) => job.key));
    const queued = keys.filter((key) => existing.has(key));
    for (const key of queued) this.forced.add(key);
    if (queued.length) log.info(`поставлено в очередь: ${queued.join(", ")}`);
    return queued;
  }

  start(): void {
    if (this.timer) return;
    log.info(`демон запущен, задач в расписании: ${this.jobs.length}`);
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    log.info("демон остановлен");
  }

  private tick(): void {
    if (this.stopping) return;
    const now = new Date();
    this.checkStale(now);
    for (const { job, slot } of this.due(now)) {
      if (this.active >= this.config.settings.max_parallel) break;
      if (this.running.has(job.key)) continue;
      if (this.blocked(job, now)) continue;
      this.forced.delete(job.key);
      this.launch(job, slot);
    }
  }

  private launch(job: Job, slot: Date): void {
    this.active += 1;
    this.running.set(job.key, { startedAt: new Date(), step: "подготовка" });
    void this.execute(job, slot).finally(() => {
      this.active -= 1;
      this.running.delete(job.key);
    });
  }

  async execute(job: Job, slot: Date): Promise<boolean> {
    const key = job.key;
    const startedAt = new Date();
    const previous = this.state.get(key);
    let attempts =
      previous.pending_slot === slot.toISOString()
        ? (previous.attempts ?? 0)
        : 0;
    attempts += 1;
    this.state.update(key, {
      pending_slot: slot.toISOString(),
      attempts,
    });
    log.info(`запуск ${key}, слот ${slot.toISOString()}`);

    try {
      const result = await execute(
        this.config,
        job.task,
        job.side,
        job.target,
        slot,
        {
          progress: (step) => {
            const info = this.running.get(key);
            if (info) info.step = step;
          },
        },
      );
      const finishedAt = new Date();
      this.state.update(key, {
        last_success: slot.toISOString(),
        last_success_at: finishedAt.toISOString(),
        pending_slot: null,
        attempts: null,
        next_attempt: null,
        last_error: null,
      });
      this.state.addRun(key, {
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        result: "ok",
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      });
      log.info(`готово ${key}: ${result}`);
      return true;
    } catch (error) {
      const message = (error as Error).message;
      const finishedAt = new Date();
      const retryAt = new Date(
        finishedAt.getTime() + this.config.settings.retry_minutes * 60000,
      );
      this.state.update(key, {
        attempts,
        next_attempt: retryAt.toISOString(),
        last_error: message,
      });
      this.state.addRun(key, {
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        result: "error",
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        error: message,
      });
      log.error(`ошибка ${key} (попытка ${attempts}): ${message}`);
      if (attempts >= this.config.settings.max_attempts) {
        void notify(
          this.config.settings,
          `Бекап ${key} не выполнен после ${attempts} попыток:\n${message}`,
        );
      }
      return false;
    }
  }

  async waitIdle(timeoutMs = 30000): Promise<void> {
    const started = Date.now();
    while (this.active > 0 && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async runManual(selected: Job[]): Promise<boolean> {
    const now = new Date();
    const ordered = [...selected].sort(
      (a, b) => Number(a.side === "s3") - Number(b.side === "s3"),
    );
    let ok = true;
    for (const job of ordered) {
      const { slot } = this.statusOf(job, now);
      this.running.set(job.key, { startedAt: new Date(), step: "подготовка" });
      try {
        ok = (await this.execute(job, slot)) && ok;
      } finally {
        this.running.delete(job.key);
      }
    }
    return ok;
  }

  rows(): StatusRow[] {
    const now = new Date();
    return this.jobs.map((job) => {
      const record = this.state.get(job.key);
      const running = this.running.get(job.key);
      const { status } = this.statusOf(job, now);
      return {
        key: job.key,
        task: job.task.name,
        client: job.task.client,
        type: job.task.type,
        side: job.side,
        freq: job.target.freq,
        at: job.target.at,
        keep: job.target.keep,
        status: running ? "running" : status,
        lastSuccess: record.last_success ?? null,
        lastSuccessAt: record.last_success_at ?? null,
        nextAttempt: record.next_attempt ?? null,
        attempts: record.attempts ?? 0,
        lastError: record.last_error ?? null,
        runningSince: running ? running.startedAt.toISOString() : null,
        step: running?.step ?? null,
      };
    });
  }

  counts(): Record<string, number> {
    const counts: Record<string, number> = {
      total: 0,
      running: 0,
      done: 0,
      due: 0,
      waiting: 0,
      error: 0,
      given_up: 0,
    };
    for (const row of this.rows()) {
      counts.total += 1;
      counts[row.status] = (counts[row.status] ?? 0) + 1;
      if ((row.status === "due" || row.status === "given_up") && row.lastError) {
        counts.error += 1;
      }
    }
    return counts;
  }

  history(days = 14): Array<{ day: string; ok: number; error: number }> {
    const buckets = new Map<string, { ok: number; error: number }>();
    const now = new Date();
    for (let index = days - 1; index >= 0; index -= 1) {
      const date = new Date(now);
      date.setDate(date.getDate() - index);
      const key = date.toISOString().slice(0, 10);
      buckets.set(key, { ok: 0, error: 0 });
    }
    for (const record of Object.values(this.state.all())) {
      for (const run of record.runs ?? []) {
        const key = run.finishedAt.slice(0, 10);
        const bucket = buckets.get(key);
        if (!bucket) continue;
        bucket[run.result] += 1;
      }
    }
    return [...buckets].map(([day, value]) => ({ day, ...value }));
  }

  private checkStale(now: Date): void {
    const grace = this.config.settings.stale_grace_hours * 3600 * 1000;
    for (const job of this.jobs) {
      const record: JobState = this.state.get(job.key);
      const since = parseDate(record.last_success_at) ?? this.startedAt;
      const period = PERIOD_DAYS[job.target.freq] * 86400 * 1000;
      if (now.getTime() - since.getTime() <= period + grace) continue;
      const lastAlert = parseDate(record.last_alert);
      if (lastAlert && now.getTime() - lastAlert.getTime() < RENOTIFY_MS) continue;
      void notify(
        this.config.settings,
        `Бекап ${job.key}: нет успешной копии с ${since.toLocaleString("ru-RU")}`,
      );
      this.state.update(job.key, { last_alert: now.toISOString() });
    }
  }
}
