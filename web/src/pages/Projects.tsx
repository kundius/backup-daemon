import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { EmptyState, PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { Project, Source, Task } from "@shared/schemas";
import { useCheckSource, useProjects, useSaveProjects } from "@/lib/queries";

function withoutProject(task: Task): Record<string, unknown> {
  return {
    name: task.name,
    type: task.type,
    source: task.source,
    enabled: task.enabled,
    ...(task.path !== undefined ? { path: task.path } : {}),
    exclude: task.exclude,
    ...(task.mysql ? { mysql: task.mysql } : {}),
    ...(task.postgres ? { postgres: task.postgres } : {}),
    local: task.local,
    s3: task.s3,
  };
}

function toDoc(projects: Project[]) {
  const doc: Record<string, { sources: Record<string, Source>; tasks: unknown[] }> = {};
  for (const project of projects) {
    doc[project.name] = {
      sources: project.sources,
      tasks: project.tasks.map(withoutProject),
    };
  }
  return doc;
}

function sourceSummary(source: Source): string {
  return source.type === "ssh"
    ? `${source.user}@${source.host}:${source.port}`
    : `${source.endpoint} · ${source.bucket}`;
}

export function ProjectsPage() {
  const { data, isLoading, refetch } = useProjects();
  const check = useCheckSource();
  const save = useSaveProjects();
  const [checkResult, setCheckResult] = useState<{
    name: string;
    items: Array<{ label: string; ok: boolean; detail: string }>;
  } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const runCheck = async (project: string, source: string) => {
    try {
      const result = await check.mutateAsync({ project, source });
      setCheckResult({ name: `${project}/${source}`, items: result.items });
    } catch {
      toast.error("Проверка не удалась");
    }
  };

  const remove = async () => {
    if (!data || !deleting) return;
    const doc = toDoc(data.projects);
    delete doc[deleting];
    try {
      const result = await save.mutateAsync({
        projects: doc as never,
        revision: data.revisions.projects,
      });
      if (result.ok) {
        toast.success("Проект удалён");
        setDeleting(null);
        void refetch();
      } else {
        toast.error("Не удалось удалить", {
          description: result.issues?.[0]?.message,
        });
      }
    } catch {
      toast.error("Не удалось удалить проект");
    }
  };

  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Проекты"
        subtitle="Проект объединяет источники и задачи: файлы, базы, облачное хранилище."
        actions={
          <Button asChild>
            <Link to="/projects/new">
              <Plus /> Добавить проект
            </Link>
          </Button>
        }
      />

      {data.projects.length === 0 ? (
        <EmptyState
          title="Проектов нет"
          description="Добавьте проект, опишите источник и создайте задачи."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.projects.map((project) => {
            const sources = Object.entries(project.sources);
            return (
              <Card key={project.name} className="flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{project.name}</div>
                    <div className="mt-0.5 text-xs text-faint">
                      {project.tasks.length}{" "}
                      {project.tasks.length === 1
                        ? "задача"
                        : project.tasks.length < 5
                          ? "задачи"
                          : "задач"}
                    </div>
                  </div>
                  <Badge variant="outline">{sources.length} ист.</Badge>
                </div>

                <div className="mt-3">
                  {sources.map(([name, source]) => {
                    const pending = check.isPending && check.variables?.source === name;
                    return (
                      <div key={name} className="flex items-center gap-2 text-xs">
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-medium">{name}</span>
                          <span className="text-faint"> · {sourceSummary(source)}</span>
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Проверить источник"
                          onClick={() => void runCheck(project.name, name)}
                          disabled={pending}
                        >
                          {pending ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                        </Button>
                      </div>
                    );
                  })}
                  {sources.length === 0 ? (
                    <div className="text-xs text-faint">Источников нет</div>
                  ) : null}
                </div>

                <div className="mt-4 flex items-center gap-1 border-t border-border pt-3">
                  <Button variant="secondary" size="sm" asChild>
                    <Link to={`/tasks/new?project=${encodeURIComponent(project.name)}`}>
                      <Plus /> Задача
                    </Link>
                  </Button>
                  <div className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="icon" title="Изменить" asChild>
                      <Link to={`/projects/${encodeURIComponent(project.name)}/edit`}>
                        <Pencil />
                      </Link>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      title="Удалить"
                      onClick={() => setDeleting(project.name)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={Boolean(checkResult)} onOpenChange={(open) => !open && setCheckResult(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Проверка «{checkResult?.name}»</DialogTitle>
            <DialogDescription>SSH, инструменты, MySQL и доступ к хранилищу.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {checkResult?.items.map((item) => (
              <div
                key={item.label}
                className="flex items-start gap-3 rounded-xl border border-border bg-surface-2/50 px-3 py-2"
              >
                <span
                  className={
                    item.ok
                      ? "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-success/15 text-success"
                      : "mt-0.5 size-4 shrink-0 rounded-full bg-danger/15"
                  }
                >
                  {item.ok ? <Check className="size-3" /> : null}
                </span>
                <div className="min-w-0">
                  <div className="text-sm">{item.label}</div>
                  <div className="text-xs text-faint">{item.detail}</div>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCheckResult(null)}>
              Закрыть
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deleting)} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Удалить проект «{deleting}»?</DialogTitle>
            <DialogDescription>
              Вместе с проектом из конфига исчезнут его источники и задачи. Снимки на HDD и в S3
              останутся.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Отмена
            </Button>
            <Button variant="danger" onClick={() => void remove()} disabled={save.isPending}>
              Удалить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
