import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Play } from "lucide-react";

import { PageHeader, SectionLabel, EmptyState } from "@/components/PageHeader";
import { RecentEvents } from "@/components/RecentEvents";
import { RunsChart } from "@/components/RunsChart";
import { StatusBadge, TaskLink } from "@/components/StatusBadge";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { JobRow } from "@/lib/api";
import {
  SIDE_LABEL,
  TYPE_LABEL,
  everyLabel,
  formatNextRun,
  formatRelative,
  nextRun,
  plural,
} from "@/lib/format";
import { useRun, useStatus } from "@/lib/queries";
import { cn } from "@/lib/utils";

type Filter = "all" | "problems" | "running" | "planned" | "done";

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "Все" },
  { key: "problems", label: "Проблемы" },
  { key: "running", label: "В работе" },
  { key: "planned", label: "Запланировано" },
  { key: "done", label: "Готово" },
];

function isProblem(job: JobRow): boolean {
  return job.status === "given_up" || (Boolean(job.lastError) && job.status !== "done");
}

export function Dashboard() {
  const { data, isLoading } = useStatus();
  const run = useRun();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");

  const jobs = useMemo(() => data?.jobs ?? [], [data]);
  const problems = jobs.filter(isProblem);

  const nextRuns = useMemo(
    () =>
      jobs
        .map((job) => ({ job, next: nextRun(job.every, job.at) }))
        .sort((a, b) => a.next.getTime() - b.next.getTime())
        .slice(0, 4),
    [jobs],
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (query && !`${job.project} ${job.task}`.toLowerCase().includes(query)) return false;
      if (filter === "problems") return isProblem(job);
      if (filter === "running") return job.status === "running";
      if (filter === "planned") return job.status === "due" || job.status === "waiting";
      if (filter === "done") return job.status === "done";
      return true;
    });
  }, [jobs, filter, search]);

  const groups = useMemo(() => {
    const map = new Map<string, JobRow[]>();
    for (const job of filtered) {
      map.set(job.project, [...(map.get(job.project) ?? []), job]);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered]);

  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-2/3" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
        <Skeleton className="h-72" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  const counts = data.counts;
  const summary = data.lastBackup
    ? `Последний успешный бекап ${formatRelative(data.lastBackup)}.`
    : "Успешных бекапов ещё не было.";
  const attentionText =
    problems.length > 0
      ? `${problems.length} ${plural(problems.length, "задача требует", "задачи требуют", "задач требуют")} внимания.`
      : "Все задачи в порядке.";

  return (
    <div className="space-y-7">
      <PageHeader title="Обзор бекапов" subtitle={`${summary} ${attentionText}`} />

      {data.configError ? (
        <Alert variant="danger">
          <div className="font-medium">Конфиг не загружен</div>
          <div className="mt-1 text-xs opacity-90">{data.configError.message}</div>
        </Alert>
      ) : null}

      <section>
        <SectionLabel>Требует внимания</SectionLabel>
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="relative overflow-hidden p-5">
            <div className="pointer-events-none absolute -right-20 -top-24 size-64 rounded-full bg-danger/10 blur-3xl" />
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
              Проблемы · {problems.length}
            </div>
            <div
              className={cn(
                "mt-1 font-serif text-5xl tabular-nums",
                problems.length ? "text-danger" : "text-success",
              )}
            >
              {problems.length}
            </div>
            <div className="mt-1 text-sm text-muted">
              {problems.length
                ? "Ошибки, исчерпанные попытки или просрочка"
                : "Ошибок и просрочек нет"}
            </div>

            {problems.length ? (
              <div className="mt-4 space-y-1.5">
                {problems.slice(0, 3).map((job) => (
                  <div key={job.key} className="flex items-center gap-2 text-xs">
                    <span className="size-1.5 shrink-0 rounded-full bg-danger" />
                    <TaskLink project={job.project} name={job.task} className="truncate text-xs" />
                    <span className="truncate text-faint" title={job.lastError ?? ""}>
                      {job.lastError ?? `${SIDE_LABEL[job.side]}/${job.every}`}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            {problems.length ? (
              <Button
                size="sm"
                className="mt-5"
                onClick={() => run.mutate({ keys: problems.map((job) => job.key) })}
                disabled={run.isPending}
              >
                <Play /> Запустить сейчас
              </Button>
            ) : null}
          </Card>

          <Card className="p-5">
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
              Ближайшие запуски
            </div>
            <div className="mt-3 space-y-2.5">
              {nextRuns.length === 0 ? (
                <div className="py-6 text-center text-sm text-faint">Задач нет</div>
              ) : (
                nextRuns.map(({ job, next }) => (
                  <div key={job.key} className="flex items-center gap-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <TaskLink project={job.project} name={job.task} />
                      <div className="text-[11px] text-faint">
                        {SIDE_LABEL[job.side]} · {everyLabel(job.every)}
                      </div>
                    </div>
                    <Badge variant="outline" className="shrink-0 tabular-nums">
                      {formatNextRun(next)}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </section>

      <section>
        <SectionLabel>Состояние</SectionLabel>
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="p-5">
            <RunsChart data={data.history} />
          </Card>
          <Card className="p-5">
            <RecentEvents runs={data.recentRuns} />
          </Card>
        </div>
      </section>

      <section>
        <SectionLabel>Задачи</SectionLabel>
        <Card className="p-4 md:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Поиск по задаче или проекту"
              className="h-9 w-full sm:max-w-64"
            />
            <div className="flex flex-wrap gap-1">
              {FILTERS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setFilter(item.key)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-xs transition-colors",
                    filter === item.key
                      ? "bg-primary text-primary-fg"
                      : "text-muted hover:bg-surface-2/70 hover:text-text",
                  )}
                >
                  {item.label}
                  {item.key === "problems" && problems.length ? (
                    <span className="ml-1.5 opacity-70">{problems.length}</span>
                  ) : null}
                </button>
              ))}
            </div>
            <div className="ml-auto text-xs text-faint">
              {counts.done ?? 0} готово · {counts.due ?? 0} в плане · {counts.running ?? 0} в работе
            </div>
          </div>

          <div className="mt-4">
            {groups.length === 0 ? (
              <EmptyState
                title="Ничего не найдено"
                description="Измените фильтр или поисковый запрос."
              />
            ) : (
              <Accordion type="multiple" defaultValue={groups.map(([project]) => project)}>
                {groups.map(([project, projectJobs]) => {
                  const projectProblems = projectJobs.filter(isProblem).length;
                  return (
                    <AccordionItem key={project} value={project}>
                      <AccordionTrigger className="px-1 text-sm">
                        <span className="flex items-center gap-2">
                          <span className="font-medium">{project}</span>
                          <span className="text-xs text-faint">
                            {projectJobs.length}{" "}
                            {plural(projectJobs.length, "задача", "задачи", "задач")}
                          </span>
                          {projectProblems ? (
                            <Badge variant="danger">{projectProblems}</Badge>
                          ) : null}
                        </span>
                      </AccordionTrigger>
                      <AccordionContent>
                        <div className="overflow-hidden rounded-[14px] border border-border">
                          {projectJobs.map((job, index) => (
                            <div
                              key={job.key}
                              className={cn(
                                "flex flex-wrap items-center gap-3 px-3 py-2.5 transition-colors hover:bg-surface-2/40",
                                index > 0 && "border-t border-border",
                              )}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <TaskLink project={job.project} name={job.task} />
                                  <Badge variant="outline">{TYPE_LABEL[job.type]}</Badge>
                                </div>
                                <div className="mt-0.5 text-[11px] text-faint">
                                  {SIDE_LABEL[job.side]} · {everyLabel(job.every)} · {job.at}
                                </div>
                                {job.lastError ? (
                                  <div className="mt-1 truncate text-[11px] text-danger" title={job.lastError}>
                                    {job.lastError}
                                  </div>
                                ) : null}
                              </div>
                              <StatusBadge status={job.status} />
                              <div className="w-32 text-right text-xs text-muted">
                                {job.lastSuccessAt ? formatRelative(job.lastSuccessAt) : "—"}
                                {job.step ? (
                                  <div className="text-[11px] text-accent">{job.step}</div>
                                ) : null}
                              </div>
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Запустить сейчас"
                                onClick={() => run.mutate({ keys: [job.key] })}
                                disabled={run.isPending || job.status === "running"}
                              >
                                <Play />
                              </Button>
                            </div>
                          ))}
                        </div>
                      </AccordionContent>
                    </AccordionItem>
                  );
                })}
              </Accordion>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between text-xs text-faint">
            <span>
              {counts.total ?? 0} {plural(counts.total ?? 0, "задача", "задачи", "задач")} в расписании
            </span>
            <Link to="/tasks" className="inline-flex items-center gap-1 hover:text-accent">
              Управление задачами <ChevronDown className="size-3 -rotate-90" />
            </Link>
          </div>
        </Card>
      </section>
    </div>
  );
}
