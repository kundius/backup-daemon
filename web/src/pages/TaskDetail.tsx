import { Link, useParams } from "react-router-dom";
import { Pencil, Play } from "lucide-react";

import { EmptyState, PageHeader, SectionLabel } from "@/components/PageHeader";
import { LogList } from "@/components/LogList";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  FREQ_LABEL,
  SIDE_LABEL,
  TYPE_LABEL,
  formatDate,
  formatNextRun,
  formatRelative,
  nextRun,
} from "@/lib/format";
import { useLogs, useRun, useStatus, useTask } from "@/lib/queries";

export function TaskDetailPage() {
  const { name = "" } = useParams();
  const task = useTask(name);
  const status = useStatus();
  const run = useRun();
  const logs = useLogs({ task: name, lines: 400 });

  if (task.isLoading || status.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-1/2" />
        <Skeleton className="h-48" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (!task.data) {
    return (
      <EmptyState
        title="Задача не найдена"
        description="Возможно, её удалили или переименовали в конфиге."
        action={
          <Button asChild variant="secondary">
            <Link to="/tasks">К списку задач</Link>
          </Button>
        }
      />
    );
  }

  const item = task.data.task;
  const jobs = (status.data?.jobs ?? []).filter((job) => job.task === item.name);

  return (
    <div className="space-y-5">
      <PageHeader
        title={item.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{TYPE_LABEL[item.type]}</Badge>
            <span>клиент {item.client}</span>
            {!item.enabled ? <Badge variant="danger">отключена</Badge> : null}
          </span>
        }
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => run.mutate({ task: item.name })}
              disabled={run.isPending}
            >
              <Play /> Запустить всё
            </Button>
            <Button asChild variant="ghost">
              <Link to={`/tasks/${encodeURIComponent(item.name)}/edit`}>
                <Pencil /> Изменить
              </Link>
            </Button>
          </>
        }
      />

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Обзор</TabsTrigger>
          <TabsTrigger value="snapshots">
            Снимки <span className="ml-1.5 opacity-60">{task.data.snapshots.length}</span>
          </TabsTrigger>
          <TabsTrigger value="log">Лог</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <SectionLabel>Расписания</SectionLabel>
          {jobs.length === 0 ? (
            <EmptyState
              title="Задача отключена"
              description="Включите её в редакторе, чтобы вернуть в расписание."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {jobs.map((job) => (
                <Card key={job.key} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {SIDE_LABEL[job.side]}
                        <Badge variant="outline">{FREQ_LABEL[job.freq]}</Badge>
                      </div>
                      <div className="mt-1 text-xs text-faint">{job.at}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <StatusBadge status={job.status} />
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => run.mutate({ keys: [job.key] })}
                        disabled={run.isPending || job.status === "running"}
                      >
                        <Play />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-muted">
                    <div className="flex justify-between gap-3">
                      <span className="text-faint">Последний успех</span>
                      <span>{job.lastSuccessAt ? formatRelative(job.lastSuccessAt) : "—"}</span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-faint">Следующий запуск</span>
                      <span>{formatNextRun(nextRun(job.freq, job.at))}</span>
                    </div>
                    {job.keep ? (
                      <div className="flex justify-between gap-3">
                        <span className="text-faint">Хранить копий</span>
                        <span>{job.keep}</span>
                      </div>
                    ) : null}
                    {job.lastError ? (
                      <div className="mt-2 rounded-lg border border-danger/20 bg-danger/8 px-2 py-1.5 text-danger">
                        {job.lastError}
                      </div>
                    ) : null}
                  </div>
                </Card>
              ))}
            </div>
          )}

          <Card className="p-4">
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Параметры</div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div className="flex justify-between gap-3 sm:block">
                <dt className="text-xs text-faint">Клиент</dt>
                <dd>{item.client}</dd>
              </div>
              {item.path ? (
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-xs text-faint">Путь</dt>
                  <dd className="truncate font-mono text-xs">{item.path}</dd>
                </div>
              ) : null}
              {item.mysql ? (
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-xs text-faint">База</dt>
                  <dd className="font-mono text-xs">
                    {item.mysql.user}@{item.mysql.host}/{item.mysql.database}
                  </dd>
                </div>
              ) : null}
              {item.postgres ? (
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-xs text-faint">База</dt>
                  <dd className="font-mono text-xs">
                    {item.postgres.user}@{item.postgres.host}/{item.postgres.database}
                  </dd>
                </div>
              ) : null}
              {item.exclude.length ? (
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-xs text-faint">Исключения</dt>
                  <dd className="font-mono text-xs">{item.exclude.join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          </Card>
        </TabsContent>

        <TabsContent value="snapshots">
          <Card className="p-2 md:p-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Снимок</TableHead>
                  <TableHead>Создан</TableHead>
                  <TableHead>Тип</TableHead>
                  <TableHead>Источник</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {task.data.snapshots.map((snapshot) => (
                  <TableRow key={`${snapshot.freq}-${snapshot.stamp}`}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">{SIDE_LABEL.local}</Badge>
                        <span className="font-mono text-xs">{snapshot.stamp}</span>
                        <span className="text-xs text-faint">{snapshot.freq}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-muted">
                      {formatDate(snapshot.createdAt)}
                    </TableCell>
                    <TableCell className="text-xs">{snapshot.kind}</TableCell>
                    <TableCell className="max-w-64 truncate text-xs text-faint">
                      {snapshot.database ?? snapshot.source ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
                {task.data.snapshots.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-10 text-center text-sm text-faint">
                      Снимков пока нет
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        <TabsContent value="log">
          <LogList entries={logs.data?.entries ?? []} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
