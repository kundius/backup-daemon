import fs from "node:fs";
import path from "node:path";

import { FREQS } from "../../shared/schedule.ts";

export interface RunRecord {
  startedAt: string;
  finishedAt: string;
  result: "ok" | "error";
  durationMs: number;
  error?: string;
}

export interface JobState {
  last_success?: string;
  last_success_at?: string;
  pending_slot?: string;
  attempts?: number;
  next_attempt?: string;
  last_error?: string;
  last_alert?: string;
  runs?: RunRecord[];
}

type Data = { jobs: Record<string, JobState> };

const RUNS_LIMIT = 50;
const FREQ_KEYS = new Set<string>(FREQS);

/** Старые ключи `задача/сторона/частота` → `задача/сторона`. */
function migrateFreqKeys(jobs: Record<string, JobState>): void {
  for (const key of Object.keys(jobs)) {
    const parts = key.split("/");
    if (parts.length !== 3 || !FREQ_KEYS.has(parts[2])) continue;
    const merged = `${parts[0]}/${parts[1]}`;
    const source = jobs[key];
    const target = (jobs[merged] ??= {});
    if (
      source.last_success &&
      (!target.last_success || source.last_success > target.last_success)
    ) {
      target.last_success = source.last_success;
      target.last_success_at = source.last_success_at ?? target.last_success_at;
    }
    if (source.runs?.length) {
      target.runs = [...(target.runs ?? []), ...source.runs]
        .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
        .slice(-RUNS_LIMIT);
    }
    delete jobs[key];
  }
}

export function parseDate(value: string | undefined): Date | null {
  return value ? new Date(value) : null;
}

export class State {
  readonly file: string;
  private data: Data = { jobs: {} };

  constructor(file: string) {
    this.file = file;
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Data;
        this.data = parsed?.jobs ? { jobs: parsed.jobs } : { jobs: {} };
        migrateFreqKeys(this.data.jobs);
      } catch {
        this.data = { jobs: {} };
      }
    }
  }

  get(key: string): JobState {
    return structuredClone(this.data.jobs[key] ?? {});
  }

  all(): Record<string, JobState> {
    return structuredClone(this.data.jobs);
  }

  update(key: string, fields: Record<string, unknown>): void {
    const record = (this.data.jobs[key] ??= {});
    for (const [name, value] of Object.entries(fields)) {
      if (value === null || value === undefined) {
        delete record[name as keyof JobState];
      } else {
        (record as Record<string, unknown>)[name] = value;
      }
    }
    this.persist();
  }

  addRun(key: string, run: RunRecord): void {
    const record = (this.data.jobs[key] ??= {});
    const runs = record.runs ?? [];
    runs.push(run);
    record.runs = runs.slice(-RUNS_LIMIT);
    this.persist();
  }

  recentRuns(limit = 10): Array<RunRecord & { key: string }> {
    const items: Array<RunRecord & { key: string }> = [];
    for (const [key, record] of Object.entries(this.data.jobs)) {
      for (const run of record.runs ?? []) items.push({ ...run, key });
    }
    return items
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
      .slice(0, limit);
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ jobs: this.data.jobs }, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
}
