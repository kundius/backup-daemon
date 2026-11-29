import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Save } from "lucide-react";
import { toast } from "sonner";

import { EmptyState, PageHeader, SectionLabel } from "@/components/PageHeader";
import { ErrorList, Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  DEFAULT_RETENTION,
  EVERY_PRESETS,
  parseCadence,
  type Retention,
  type RetentionKey,
} from "@shared/schedule";
import type { Issue, Project, Source, Task } from "@shared/schemas";
import { ApiError, api, type SaveResult } from "@/lib/api";
import {
  TYPE_LABEL,
  atHint,
  defaultAt,
  everyLabel,
  plural,
  retentionSpan,
} from "@/lib/format";
import { useProjects, useSaveProjects, useSecrets, useSettings } from "@/lib/queries";
import { secretIsSet, taskPasswordName } from "@/lib/secrets";

const RETENTION_FIELDS: Array<{ key: RetentionKey; label: string }> = [
  { key: "last", label: "Последних" },
  { key: "hours", label: "Часов" },
  { key: "days", label: "Дней" },
  { key: "weeks", label: "Недель" },
  { key: "months", label: "Месяцев" },
  { key: "quarters", label: "Кварталов" },
];

function firstSource(sources: Record<string, Source>, type: "ssh" | "s3"): string {
  return Object.entries(sources).find(([, source]) => source.type === type)?.[0] ?? "";
}

function blankTask(
  project: string,
  projectData: Project | undefined,
  defaults: Retention,
): Task {
  return {
    project,
    name: "",
    type: "files",
    source: projectData ? firstSource(projectData.sources, "ssh") : "",
    enabled: true,
    path: "",
    exclude: [],
    local: { every: "1d", at: "03:00", retention: { ...defaults } },
    s3: null,
  };
}

function validateDraft(
  draft: Task,
  project: Project,
  others: Task[],
  s3Available: boolean,
): Issue[] {
  const issues: Issue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });

  if (!draft.project) push("project", "выберите проект");

  if (!draft.name.trim()) push("name", "укажите имя");
  else if (!/^[A-Za-z0-9_-]+$/.test(draft.name))
    push("name", "только латиница, цифры, - и _");
  else if (others.some((task) => task.name === draft.name)) push("name", "имя повторяется");

  const source = project.sources[draft.source];
  if (!draft.source) push("source", "выберите источник");
  else if (!source) push("source", "источник не найден в проекте");
  else if (draft.type === "s3" && source.type !== "s3")
    push("source", "для облачного хранилища нужен источник типа s3");
  else if (draft.type !== "s3" && source.type !== "ssh")
    push("source", "для файлов и баз данных нужен источник типа ssh");

  if (draft.type === "files" && !draft.path?.trim()) push("path", "укажите путь на сервере");
  if (draft.type === "mysql" || draft.type === "postgres") {
    const key = draft.type;
    const db = draft[key];
    if (!db?.user.trim()) push(`${key}.user`, "укажите пользователя");
    if (!db?.database.trim()) push(`${key}.database`, "укажите базу");
    if (!db?.password_env.trim()) push(`${key}.password_env`, "укажите имя переменной");
  }

  if (!draft.local && !draft.s3) push("local", "включите HDD и/или S3");
  if (draft.s3 && !draft.local)
    push("s3", "сторона S3 требует HDD: копия в S3 загружается из локального снимка");
  if (draft.s3 && !s3Available) push("s3", "в settings.yaml не задан s3_target");

  for (const side of ["local", "s3"] as const) {
    const value = draft[side];
    if (!value) continue;
    try {
      parseCadence(value.every, value.at);
    } catch (error) {
      push(`${side}.at`, (error as Error).message);
    }
  }
  return issues;
}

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

function mapIssues(issues: Issue[], project: string, index: number): Issue[] {
  const prefix = `projects.${project}.tasks.${index}.`;
  return issues
    .filter((issue) => issue.path.startsWith(prefix))
    .map((issue) => ({ path: issue.path.slice(prefix.length), message: issue.message }));
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.path}|${issue.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function SideEditor({
  side,
  draft,
  onChange,
  errors,
  defaults,
}: {
  side: "local" | "s3";
  draft: Task;
  onChange: (task: Task) => void;
  errors: (path: string) => string | undefined;
  defaults: Retention;
}) {
  const value = draft[side];

  const toggle = (enabled: boolean) => {
    onChange({
      ...draft,
      [side]: enabled
        ? {
            every: side === "local" ? "1d" : "1w",
            at: side === "local" ? "03:00" : "sun 04:00",
            retention: { ...defaults },
          }
        : null,
    });
  };

  const update = (patch: Partial<{ every: string; at?: string; retention: Retention }>) => {
    if (!value) return;
    onChange({ ...draft, [side]: { ...value, ...patch } });
  };

  const updateRetention = (key: RetentionKey, amount: number) => {
    if (!value) return;
    update({ retention: { ...value.retention, [key]: amount } });
  };

  const presets = EVERY_PRESETS.includes(value?.every as never)
    ? [...EVERY_PRESETS]
    : [...EVERY_PRESETS, value?.every ?? "1d"];

  return (
    <div className="rounded-[14px] border border-border bg-surface-2/40 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{side === "local" ? "HDD" : "S3"}</div>
          <div className="text-xs text-faint">
            {side === "local" ? "копия на локальный диск" : "загрузка в холодное хранилище"}
          </div>
        </div>
        <Switch checked={Boolean(value)} onCheckedChange={toggle} />
      </div>

      {value ? (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Частота" error={errors(`${side}.every`)}>
              <Select
                items={presets.map((every) => ({ value: every, label: everyLabel(every) }))}
                value={value.every}
                onValueChange={(every) => {
                  if (!every) return;
                  update({ every, at: defaultAt(every) });
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {presets.map((every) => (
                    <SelectItem key={every} value={every}>
                      {everyLabel(every)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Время / якорь" error={errors(`${side}.at`)} hint={atHint(value.every)}>
              <Input
                value={value.at ?? defaultAt(value.every)}
                onChange={(event) => update({ at: event.target.value })}
              />
            </Field>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">
                Хранить
              </div>
              <div className="text-[11px] text-faint">
                охват ≈ {retentionSpan(value.retention)}
              </div>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {RETENTION_FIELDS.map((field) => (
                <label key={field.key} className="space-y-1">
                  <span className="block text-[11px] text-faint">{field.label}</span>
                  <Input
                    type="number"
                    min={0}
                    value={value.retention[field.key]}
                    onChange={(event) =>
                      updateRetention(
                        field.key,
                        Math.max(0, Number(event.target.value) || 0),
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <div className="mt-1 text-[11px] text-faint">
              По одному новейшему снимку за каждый час, день, неделю, месяц и квартал.
              Ноль отключает правило.
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-3 text-xs text-faint">
          {side === "local" ? "Копии не создаются" : "Загрузки в облако нет"}
        </div>
      )}

      {errors(side) ? <div className="mt-2 text-xs text-danger">{errors(side)}</div> : null}
    </div>
  );
}

export function TaskEditorPage() {
  const { project: routeProject = "", name = "" } = useParams();
  const [searchParams] = useSearchParams();
  const queryProject = searchParams.get("project") ?? "";
  const editing = Boolean(name);
  const navigate = useNavigate();
  const projectsQuery = useProjects();
  const settingsQuery = useSettings();
  const secretsQuery = useSecrets();
  const save = useSaveProjects();

  const [draft, setDraft] = useState<Task | null>(null);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [excludeText, setExcludeText] = useState("");
  const [password, setPassword] = useState("");

  const draftProject = draft?.project ?? routeProject;
  const projectData = projectsQuery.data?.projects.find(
    (item) => item.name === draftProject,
  );

  useEffect(() => {
    if (draft || !projectsQuery.data) return;
    if (editing) {
      const found = projectsQuery.data.projects
        .find((item) => item.name === routeProject)
        ?.tasks.find((task) => task.name === name);
      if (found) {
        setDraft(structuredClone(found));
        setExcludeText(found.exclude.join("\n"));
      }
      return;
    }
    const initial =
      projectsQuery.data.projects.find((item) => item.name === queryProject) ??
      projectsQuery.data.projects[0];
    if (!initial) return;
    setDraft(
      blankTask(
        initial.name,
        initial,
        settingsQuery.data?.retention_defaults ?? DEFAULT_RETENTION,
      ),
    );
  }, [draft, editing, name, routeProject, queryProject, projectsQuery.data, settingsQuery.data]);

  const index = useMemo(() => {
    if (!projectData) return -1;
    return editing
      ? projectData.tasks.findIndex((task) => task.name === name)
      : projectData.tasks.length;
  }, [projectData, editing, name]);

  const others = useMemo(
    () => (projectData ? projectData.tasks.filter((_, i) => i !== index) : []),
    [projectData, index],
  );

  const isDb = draft?.type === "mysql" || draft?.type === "postgres";
  const dbKey = draft?.type === "postgres" ? "postgres" : "mysql";
  const autoPassword = taskPasswordName(draftProject, draft?.name ?? "");

  const normalized = useMemo(() => {
    if (!draft) return null;
    if (!isDb) return draft;
    return {
      ...draft,
      [dbKey]: {
        host: "localhost",
        user: "",
        database: "",
        ...draft[dbKey],
        password_env: draft[dbKey]?.password_env || autoPassword,
      },
    };
  }, [draft, autoPassword, isDb, dbKey]);

  const candidate = useMemo(() => {
    if (!projectsQuery.data || !normalized || !projectData || index < 0) return null;
    const projects: Project[] = projectsQuery.data.projects.map((item) => {
      if (item.name !== draftProject) return item;
      const tasks = [...item.tasks];
      if (editing) tasks[index] = normalized;
      else tasks.push(normalized);
      return { ...item, tasks };
    });
    return toDoc(projects);
  }, [projectsQuery.data, normalized, projectData, index, editing, draftProject]);

  const localIssues = useMemo(
    () =>
      draft && projectData
        ? validateDraft(draft, projectData, others, Boolean(settingsQuery.data?.s3_target))
        : [],
    [draft, projectData, others, settingsQuery.data],
  );

  const candidateKey = candidate ? JSON.stringify(candidate) : "";

  useEffect(() => {
    if (!candidate || index < 0) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.validate("projects", { projects: candidate });
        if (active) setServerIssues(mapIssues(result.issues, draftProject, index));
      } catch {
        // сервер недоступен — остаются локальные проверки
      }
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  // запрос только при смене содержимого (candidateKey)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey, index]);

  const issues = useMemo(
    () => dedupe([...localIssues, ...serverIssues]),
    [localIssues, serverIssues],
  );
  const error = (path: string) => issues.find((issue) => issue.path === path)?.message;

  if (projectsQuery.data && !editing && projectsQuery.data.projects.length === 0) {
    return (
      <EmptyState
        title="Сначала создайте проект"
        description="Задача создаётся внутри проекта: у проекта есть источники и задачи."
        action={
          <Button asChild>
            <Link to="/projects/new">Добавить проект</Link>
          </Button>
        }
      />
    );
  }

  if (editing && projectsQuery.data && !projectData) {
    return (
      <EmptyState
        title="Проект не найден"
        description="Возможно, он был переименован или удалён."
        action={
          <Button asChild variant="secondary">
            <Link to="/projects">К проектам</Link>
          </Button>
        }
      />
    );
  }

  if (editing && projectData && !draft) {
    return (
      <EmptyState
        title="Задача не найдена"
        description="Возможно, она была переименована или удалена."
        action={
          <Button asChild variant="secondary">
            <Link to="/tasks">К списку задач</Link>
          </Button>
        }
      />
    );
  }

  if (
    !draft ||
    !projectsQuery.data ||
    !settingsQuery.data ||
    !secretsQuery.data ||
    !projectData
  ) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const defaults = settingsQuery.data.retention_defaults;
  const db = draft[dbKey];
  const passwordName = db?.password_env || autoPassword;
  const passwordSet = secretIsSet(secretsQuery.data, passwordName);
  const dbLabel = draft.type === "postgres" ? "PostgreSQL" : "MySQL";
  const expectedType = draft.type === "s3" ? "s3" : "ssh";
  const sourceOptions = Object.entries(projectData.sources).filter(
    ([, source]) => source.type === expectedType,
  );

  const changeProject = (value: string) => {
    const next = projectsQuery.data.projects.find((item) => item.name === value);
    if (!next) return;
    const wanted = draft.type === "s3" ? "s3" : "ssh";
    const current = next.sources[draft.source];
    const source =
      current?.type === wanted ? draft.source : firstSource(next.sources, wanted);
    const key = draft.type === "postgres" ? "postgres" : "mysql";
    const database = draft[key];
    const nextDb = database
      ? {
          ...database,
          password_env:
            !database.password_env ||
            database.password_env === taskPasswordName(draftProject, draft.name)
              ? taskPasswordName(value, draft.name)
              : database.password_env,
        }
      : undefined;
    setDraft({
      ...draft,
      project: value,
      source,
      ...(nextDb ? { [key]: nextDb } : {}),
    });
    setServerIssues([]);
  };

  const changeType = (type: Task["type"]) => {
    const wanted = type === "s3" ? "s3" : "ssh";
    const current = projectData.sources[draft.source];
    const source =
      current?.type === wanted
        ? draft.source
        : firstSource(projectData.sources, wanted);
    const key = type === "postgres" ? "postgres" : "mysql";
    const needsBlock = (type === "mysql" || type === "postgres") && !draft[key];
    setDraft({
      ...draft,
      type,
      source,
      ...(needsBlock
        ? {
            [key]: {
              host: "localhost",
              user: "",
              database: "",
              password_env: taskPasswordName(draftProject, draft.name),
            },
          }
        : {}),
    });
  };

  const onSubmit = async () => {
    if (!candidate) return;
    try {
      const changes: Record<string, string> = {};
      if (isDb && password.trim()) changes[passwordName] = password.trim();
      const result = await save.mutateAsync({
        projects: candidate as never,
        revision: projectsQuery.data.revisions.projects,
        secrets: changes,
        secretsRevision: secretsQuery.data.revision,
      });
      if (result.ok) {
        setPassword("");
        toast.success(editing ? "Задача сохранена" : "Задача добавлена");
        navigate(`/tasks/${encodeURIComponent(draftProject)}/${encodeURIComponent(draft.name)}`);
      } else if (result.conflict) {
        toast.error("Файл изменён на диске", {
          description: "Нажмите «Перечитать конфиг» в верхней панели и попробуйте снова.",
        });
      } else {
        setServerIssues(mapIssues(result.issues ?? [], draftProject, index));
        toast.error("Проверьте поля формы");
      }
    } catch (caught) {
      if (caught instanceof ApiError) {
        const payload = caught.payload as SaveResult;
        if (payload?.conflict) {
          toast.error("Файл изменён на диске", {
            description: "Нажмите «Перечитать конфиг» и попробуйте снова.",
          });
          return;
        }
        if (payload?.issues?.length) {
          setServerIssues(mapIssues(payload.issues, draftProject, index));
          toast.error("Проверьте поля формы");
          return;
        }
      }
      toast.error("Не удалось сохранить задачу");
    }
  };

  const backTo = editing
    ? `/tasks/${encodeURIComponent(draftProject)}/${encodeURIComponent(draft.name)}`
    : "/tasks";

  return (
    <div className="space-y-5">
      <PageHeader
        title={editing ? `Задача ${draft.name}` : "Новая задача"}
        subtitle={`Проект ${draftProject}. Изменения сохраняются в projects.yaml и сразу попадают в расписание.`}
        actions={
          <Button asChild variant="ghost">
            <Link to={backTo}>
              <ArrowLeft /> Назад
            </Link>
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Card className="p-5">
            <SectionLabel>Основное</SectionLabel>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Проект"
                error={error("project")}
                hint={editing ? "проект менять нельзя" : undefined}
              >
                <Select
                  disabled={editing}
                  items={projectsQuery.data.projects.map((item) => ({
                    value: item.name,
                    label: item.name,
                  }))}
                  value={draft.project}
                  onValueChange={(value) => changeProject(value ?? "")}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Выберите проект" />
                  </SelectTrigger>
                  <SelectContent>
                    {projectsQuery.data.projects.map((item) => (
                      <SelectItem key={item.name} value={item.name}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label="Имя"
                error={error("name")}
                hint={editing ? "имя менять нельзя" : "латиница, цифры, - и _"}
              >
                <Input
                  value={draft.name}
                  disabled={editing}
                  onChange={(event) => {
                    const value = event.target.value;
                    const key = draft.type === "postgres" ? "postgres" : "mysql";
                    setDraft({
                      ...draft,
                      name: value,
                      [key]:
                        draft[key] &&
                        (!draft[key].password_env ||
                          draft[key].password_env === taskPasswordName(draftProject, draft.name))
                          ? {
                              ...draft[key],
                              password_env: taskPasswordName(draftProject, value),
                            }
                          : draft[key],
                    });
                  }}
                  placeholder="files"
                />
              </Field>
              <Field
                label="Тип"
                error={error("type")}
                hint={editing ? "тип менять нельзя" : undefined}
              >
                <Select
                  disabled={editing}
                  items={[
                    { value: "files", label: "Файлы" },
                    { value: "mysql", label: "MySQL" },
                    { value: "postgres", label: "PostgreSQL" },
                    { value: "s3", label: "Облачное хранилище" },
                  ]}
                  value={draft.type}
                  onValueChange={(value) => changeType((value ?? "files") as Task["type"])}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="files">Файлы</SelectItem>
                    <SelectItem value="mysql">MySQL</SelectItem>
                    <SelectItem value="postgres">PostgreSQL</SelectItem>
                    <SelectItem value="s3">Облачное хранилище</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label="Источник"
                error={error("source")}
                hint={
                  editing
                    ? "источник менять нельзя"
                    : sourceOptions.length
                      ? undefined
                      : `нет источников типа ${expectedType}`
                }
              >
                <Select
                  disabled={editing}
                  items={sourceOptions.map(([key]) => ({ value: key, label: key }))}
                  value={draft.source}
                  onValueChange={(value) => setDraft({ ...draft, source: value ?? "" })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Выберите источник" />
                  </SelectTrigger>
                  <SelectContent>
                    {sourceOptions.map(([key]) => (
                      <SelectItem key={key} value={key}>
                        {key}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className="flex items-end justify-between gap-3 pb-1">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">
                    Включена
                  </div>
                  <div className="text-xs text-faint">задача в расписании</div>
                </div>
                <Switch
                  checked={draft.enabled}
                  onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                />
              </div>

              {draft.type === "files" ? (
                <Field label="Путь на сервере" error={error("path")} className="sm:col-span-2">
                  <Input
                    value={draft.path ?? ""}
                    onChange={(event) => setDraft({ ...draft, path: event.target.value })}
                    placeholder="/var/www/site1"
                  />
                </Field>
              ) : null}
            </div>
          </Card>

          {isDb ? (
            <Card className="p-5">
              <SectionLabel>{dbLabel}</SectionLabel>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Пользователь" error={error(`${dbKey}.user`)}>
                  <Input
                    value={db?.user ?? ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [dbKey]: {
                          ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }),
                          user: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
                <Field label="База" error={error(`${dbKey}.database`)}>
                  <Input
                    value={db?.database ?? ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [dbKey]: {
                          ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }),
                          database: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
                <Field label="Хост" error={error(`${dbKey}.host`)}>
                  <Input
                    value={db?.host ?? "localhost"}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [dbKey]: {
                          ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }),
                          host: event.target.value,
                        },
                      })
                    }
                  />
                </Field>
                <Field
                  label={`Пароль ${dbLabel}`}
                  error={error(`${dbKey}.password`)}
                  hint={`${passwordName} · ${passwordSet ? "задана" : "не задана"}`}
                  className="sm:col-span-2"
                >
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={passwordSet ? "•••••••• (задана, оставьте пустым)" : "не задана"}
                  />
                </Field>
              </div>
            </Card>
          ) : null}

          <Card className="p-5">
            <SectionLabel>Расписания</SectionLabel>
            <div className="grid gap-3 md:grid-cols-2">
              <SideEditor
                side="local"
                draft={draft}
                onChange={setDraft}
                errors={error}
                defaults={defaults}
              />
              <SideEditor
                side="s3"
                draft={draft}
                onChange={setDraft}
                errors={error}
                defaults={defaults}
              />
            </div>
          </Card>

          <Card className="p-5">
            <SectionLabel>Дополнительно</SectionLabel>
            <div className="grid gap-4">
              <Field
                label="Исключения"
                error={error("exclude")}
                hint={
                  isDb
                    ? "по одной таблице на строку: таблица или база.таблица, например sessions"
                    : "по одному шаблону на строку, например node_modules/"
                }
              >
                <Textarea
                  value={excludeText}
                  onChange={(event) => {
                    setExcludeText(event.target.value);
                    setDraft({
                      ...draft,
                      exclude: event.target.value
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean),
                    });
                  }}
                  placeholder={
                    isDb ? "sessions\nlogs\nshop.cache_items" : "node_modules/\nvendor/\ncache/"
                  }
                />
              </Field>
            </div>
          </Card>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:h-fit">
          <Card className="p-5">
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Итог</div>
            <div className="mt-2 space-y-1 text-sm">
              <div className="font-medium">{draft.name || "без имени"}</div>
              <div className="text-xs text-muted">
                {TYPE_LABEL[draft.type]} · {draft.source || "источник не выбран"}
              </div>
              <div className="text-xs text-faint">
                {Number(Boolean(draft.local)) + Number(Boolean(draft.s3))}{" "}
                {plural(
                  Number(Boolean(draft.local)) + Number(Boolean(draft.s3)),
                  "расписание",
                  "расписания",
                  "расписаний",
                )}
              </div>
            </div>

            <div className="mt-4">
              {issues.length ? (
                <ErrorList issues={issues} />
              ) : (
                <div className="text-xs text-success">Проверки пройдены</div>
              )}
            </div>

            <div className="mt-4 flex flex-col gap-2">
              <Button onClick={() => void onSubmit()} disabled={save.isPending}>
                <Save /> {save.isPending ? "Сохраняю…" : "Сохранить"}
              </Button>
              <Button asChild variant="ghost">
                <Link to={backTo}>Отмена</Link>
              </Button>
            </div>
          </Card>

          <div className="rounded-[14px] border border-border bg-surface-2/40 p-4 text-xs text-faint">
            Сервер проверяет конфиг целиком: источники проекта, уникальность имён и требование HDD
            для стороны S3.
          </div>
        </div>
      </div>
    </div>
  );
}
