import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2, Pencil, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { EmptyState, PageHeader } from "@/components/PageHeader";
import { ErrorList, Field } from "@/components/form";
import { KeyField } from "@/components/KeyField";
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
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import type { Issue, Project, Source, Task } from "@shared/schemas";
import { ApiError, api, type SaveResult } from "@/lib/api";
import { useCheckSource, useProjects, useSaveProjects } from "@/lib/queries";
import { sourceS3SecretName } from "@/lib/secrets";

type SourceDraft = { key: string; source: Source };

function blankSource(kind: "ssh" | "s3", project: string): Source {
  return kind === "ssh"
    ? { type: "ssh", host: "", port: 22, user: "", ssh_key: "" }
    : {
        type: "s3",
        endpoint: "",
        bucket: "",
        access_key_env: sourceS3SecretName(project, "s3", "key"),
        secret_key_env: sourceS3SecretName(project, "s3", "secret"),
      };
}

/** Запись задачи без вычисляемого поля `project`. */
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

/** Записи проектов без вычисляемого поля `project` в задачах. */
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

function validateDraft(draft: { name: string; sources: SourceDraft[] }, existing: boolean, projects: Project[]): Issue[] {
  const issues: Issue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });
  if (!draft.name.trim()) push("name", "укажите имя");
  else if (!/^[A-Za-z0-9_-]+$/.test(draft.name)) push("name", "только латиница, цифры, - и _");
  else if (!existing && projects.some((project) => project.name === draft.name))
    push("name", "проект с таким именем уже есть");

  if (!draft.sources.length) push("sources", "добавьте хотя бы один источник");

  draft.sources.forEach(({ key, source }, index) => {
    const base = `sources.${index}`;
    if (!key.trim()) push(`${base}.key`, "укажите имя источника");
    else if (!/^[A-Za-z0-9_-]+$/.test(key)) push(`${base}.key`, "только латиница, цифры, - и _");
    else if (draft.sources.some((other, i) => i !== index && other.key === key))
      push(`${base}.key`, "имя повторяется");

    if (source.type === "ssh") {
      if (!source.host.trim()) push(`${base}.host`, "укажите хост");
      if (!source.user.trim()) push(`${base}.user`, "укажите пользователя");
      if (!source.ssh_key.trim()) push(`${base}.ssh_key`, "укажите путь к ключу");
      if (!source.port || source.port < 1 || source.port > 65535)
        push(`${base}.port`, "неверный порт");
    } else {
      if (!source.endpoint.trim()) push(`${base}.endpoint`, "укажите endpoint");
      if (!source.bucket.trim()) push(`${base}.bucket`, "укажите bucket");
      if (!source.access_key_env.trim()) push(`${base}.access_key_env`, "укажите имя переменной");
      if (!source.secret_key_env.trim()) push(`${base}.secret_key_env`, "укажите имя переменной");
    }
  });
  return issues;
}

function mapIssues(issues: Issue[], name: string, sources: SourceDraft[]): Issue[] {
  const prefix = `projects.${name}.`;
  return issues
    .filter((issue) => issue.path.startsWith(prefix) || issue.path === `projects.${name}`)
    .map((issue) => {
      let path = issue.path === `projects.${name}` ? "" : issue.path.slice(prefix.length);
      const match = /^sources\.([^.]+)\.(.+)$/.exec(path);
      if (match) {
        const index = sources.findIndex((item) => item.key === match[1]);
        if (index >= 0) path = `sources.${index}.${match[2]}`;
      }
      return { path, message: issue.message };
    });
}

function ProjectForm({
  open,
  onClose,
  existing,
  projects,
  revision,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  existing: string | null;
  projects: Project[];
  revision: string;
  onSaved: () => void;
}) {
  const save = useSaveProjects();
  const [name, setName] = useState("");
  const [sources, setSources] = useState<SourceDraft[]>([]);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);

  useEffect(() => {
    if (!open) return;
    if (existing) {
      const project = projects.find((item) => item.name === existing);
      setName(existing);
      setSources(
        project
          ? Object.entries(project.sources).map(([key, source]) => ({
              key,
              source: structuredClone(source),
            }))
          : [],
      );
    } else {
      setName("");
      setSources([{ key: "vps", source: blankSource("ssh", "") }]);
    }
    setServerIssues([]);
  }, [open, existing, projects]);

  const candidate = useMemo(() => {
    if (!name.trim()) return null;
    const doc = toDoc(projects);
    const sourcesRecord: Record<string, Source> = {};
    for (const item of sources) {
      if (item.key.trim()) sourcesRecord[item.key] = item.source;
    }
    doc[name] = { sources: sourcesRecord, tasks: existing ? doc[existing]?.tasks ?? [] : [] };
    if (existing && existing !== name) delete doc[existing];
    return doc;
  }, [projects, name, sources, existing]);

  const candidateKey = candidate ? JSON.stringify(candidate) : "";

  useEffect(() => {
    if (!open || !candidate) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.validate("projects", { projects: candidate });
        if (active) setServerIssues(mapIssues(result.issues, name, sources));
      } catch {
        // остаются локальные проверки
      }
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  // запрос только при смене содержимого (candidateKey)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidateKey, name]);

  const local = validateDraft({ name, sources }, Boolean(existing), projects);
  const issues = [...local, ...serverIssues].filter(
    (issue, index, list) =>
      list.findIndex((item) => item.path === issue.path && item.message === issue.message) === index,
  );
  const error = (path: string) => issues.find((issue) => issue.path === path)?.message;

  const updateSource = (index: number, source: Source) => {
    setSources(sources.map((item, i) => (i === index ? { ...item, source } : item)));
  };

  const submit = async () => {
    if (!candidate) return;
    try {
      const result = await save.mutateAsync({ projects: candidate as never, revision });
      if (result.ok) {
        toast.success(existing ? "Проект сохранён" : "Проект добавлен");
        onSaved();
        onClose();
      } else if (result.conflict) {
        toast.error("Файл изменён на диске", { description: "Перечитайте конфиг и повторите." });
      } else {
        setServerIssues(mapIssues(result.issues ?? [], name, sources));
        toast.error("Проверьте поля формы");
      }
    } catch (caught) {
      if (caught instanceof ApiError) {
        const payload = caught.payload as SaveResult;
        if (payload?.conflict) {
          toast.error("Файл изменён на диске");
          return;
        }
        if (payload?.issues?.length) {
          setServerIssues(mapIssues(payload.issues, name, sources));
          toast.error("Проверьте поля формы");
          return;
        }
      }
      toast.error("Не удалось сохранить проект");
    }
  };

  return (
    <Sheet open={open} onOpenChange={(value) => !value && onClose()}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{existing ? `Проект ${existing}` : "Новый проект"}</SheetTitle>
          <SheetDescription>
            Источники входят в проект: сервер по SSH и облачное хранилище. Секреты задаются в
            настройках по именам переменных.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-5">
          <Field label="Имя проекта" error={error("name")} hint="латиница, цифры, - и _">
            <Input
              value={name}
              disabled={Boolean(existing)}
              onChange={(event) => setName(event.target.value)}
              placeholder="site1"
            />
          </Field>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">
                Источники
              </div>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setSources([
                      ...sources,
                      {
                        key: sources.some((item) => item.key === "s3") ? `s3-${sources.length + 1}` : "s3",
                        source: blankSource("s3", name),
                      },
                    ])
                  }
                >
                  <Plus /> S3
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setSources([
                      ...sources,
                      {
                        key: sources.some((item) => item.key === "vps") ? `vps-${sources.length + 1}` : "vps",
                        source: blankSource("ssh", name),
                      },
                    ])
                  }
                >
                  <Plus /> SSH
                </Button>
              </div>
            </div>

            {sources.length === 0 ? (
              <div className="rounded-xl border border-border px-3 py-4 text-center text-xs text-faint">
                Источников нет
              </div>
            ) : null}

            {sources.map(({ key, source }, index) => {
              const base = `sources.${index}`;
              return (
                <div key={index} className="rounded-[14px] border border-border bg-surface-2/40 p-4">
                  <div className="flex items-start gap-2">
                    <Field label="Имя источника" error={error(`${base}.key`)} className="flex-1">
                      <Input
                        value={key}
                        onChange={(event) =>
                          setSources(
                            sources.map((item, i) =>
                              i === index ? { ...item, key: event.target.value } : item,
                            ),
                          )
                        }
                        placeholder={source.type === "s3" ? "s3" : "vps"}
                      />
                    </Field>
                    <Badge variant="outline" className="mt-6">
                      {source.type === "s3" ? "S3" : "SSH"}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mt-4"
                      title="Убрать источник"
                      onClick={() => setSources(sources.filter((_, i) => i !== index))}
                    >
                      <X />
                    </Button>
                  </div>

                  {source.type === "ssh" ? (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <Field label="Хост" error={error(`${base}.host`)}>
                        <Input
                          value={source.host}
                          onChange={(event) => updateSource(index, { ...source, host: event.target.value })}
                          placeholder="site1.example.com"
                        />
                      </Field>
                      <Field label="Порт" error={error(`${base}.port`)}>
                        <Input
                          type="number"
                          value={source.port}
                          onChange={(event) =>
                            updateSource(index, { ...source, port: Number(event.target.value) })
                          }
                        />
                      </Field>
                      <Field label="Пользователь" error={error(`${base}.user`)}>
                        <Input
                          value={source.user}
                          onChange={(event) => updateSource(index, { ...source, user: event.target.value })}
                          placeholder="deploy"
                        />
                      </Field>
                      <Field label="Ключ SSH" error={error(`${base}.ssh_key`)} className="sm:col-span-2">
                        <KeyField
                          value={source.ssh_key}
                          onChange={(value) => updateSource(index, { ...source, ssh_key: value })}
                          clientName={`${name || "project"}-${key || index}`}
                        />
                      </Field>
                    </div>
                  ) : (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <Field label="Endpoint" error={error(`${base}.endpoint`)} className="sm:col-span-2">
                        <Input
                          value={source.endpoint}
                          onChange={(event) =>
                            updateSource(index, { ...source, endpoint: event.target.value })
                          }
                          placeholder="https://s3.example.com"
                        />
                      </Field>
                      <Field label="Регион">
                        <Input
                          value={source.region ?? ""}
                          onChange={(event) => updateSource(index, { ...source, region: event.target.value })}
                          placeholder="ru-1"
                        />
                      </Field>
                      <Field label="Bucket" error={error(`${base}.bucket`)}>
                        <Input
                          value={source.bucket}
                          onChange={(event) => updateSource(index, { ...source, bucket: event.target.value })}
                        />
                      </Field>
                      <Field label="Access key (имя переменной)" error={error(`${base}.access_key_env`)}>
                        <Input
                          value={source.access_key_env}
                          onChange={(event) =>
                            updateSource(index, { ...source, access_key_env: event.target.value })
                          }
                        />
                      </Field>
                      <Field label="Secret key (имя переменной)" error={error(`${base}.secret_key_env`)}>
                        <Input
                          value={source.secret_key_env}
                          onChange={(event) =>
                            updateSource(index, { ...source, secret_key_env: event.target.value })
                          }
                        />
                      </Field>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {issues.length ? <ErrorList issues={issues} /> : null}
        </div>

        <SheetFooter>
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button onClick={() => void submit()} disabled={save.isPending}>
            {save.isPending ? "Сохраняю…" : "Сохранить"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function ProjectsPage() {
  const { data, isLoading, refetch } = useProjects();
  const check = useCheckSource();
  const save = useSaveProjects();
  const [editing, setEditing] = useState<{ name: string | null } | null>(null);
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
          <Button onClick={() => setEditing({ name: null })}>
            <Plus /> Добавить проект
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

                <div className="mt-3 space-y-1.5">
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

                <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-border pt-3">
                  <Button variant="secondary" size="sm" asChild>
                    <Link to={`/projects/${encodeURIComponent(project.name)}/tasks/new`}>
                      <Plus /> Задача
                    </Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="Изменить"
                    onClick={() => setEditing({ name: project.name })}
                  >
                    <Pencil />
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
              </Card>
            );
          })}
        </div>
      )}

      <ProjectForm
        open={Boolean(editing)}
        existing={editing?.name ?? null}
        projects={data.projects}
        revision={data.revisions.projects}
        onClose={() => setEditing(null)}
        onSaved={() => void refetch()}
      />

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
