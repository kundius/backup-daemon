import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Cloud, Plus, Save, Server, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { EmptyState, PageHeader, SectionLabel } from "@/components/PageHeader";
import { ErrorList, Field } from "@/components/form";
import { KeyField } from "@/components/KeyField";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { Issue, Project, Source } from "@shared/schemas";
import { ApiError, api, type SaveResult } from "@/lib/api";
import { useProjects, useSaveProjects, useSecrets } from "@/lib/queries";
import { secretIsSet, sourceS3SecretName, sourceSshPasswordName } from "@/lib/secrets";

type SourceDraft = { key: string; source: Source };

function blankSource(
  kind: "ssh" | "s3",
  project: string,
  sourceName = "s3",
): Source {
  return kind === "ssh"
    ? { type: "ssh", host: "", port: 22, user: "", ssh_key: "" }
    : {
        type: "s3",
        endpoint: "",
        bucket: "",
        access_key_env: sourceS3SecretName(project, sourceName, "key"),
        secret_key_env: sourceS3SecretName(project, sourceName, "secret"),
      };
}

/** Имя переменной выглядит автоматически созданным для этого источника. */
function isAutoEnvName(
  value: string,
  project: string,
  sourceName: string,
  kind: "key" | "secret",
): boolean {
  const fallbacks =
    kind === "key"
      ? ["S3_KEY", `${sourceName.toUpperCase()}_KEY`]
      : ["S3_SECRET", `${sourceName.toUpperCase()}_SECRET`];
  return (
    value === sourceS3SecretName(project, sourceName, kind) ||
    value === sourceS3SecretName("", sourceName, kind) ||
    fallbacks.includes(value)
  );
}

/** Имя переменной выглядит автоматически созданным для SSH-пароля источника. */
function isAutoSshPasswordName(
  value: string,
  project: string,
  sourceName: string,
): boolean {
  return (
    value === sourceSshPasswordName(project, sourceName) ||
    value === sourceSshPasswordName("", sourceName)
  );
}

function withoutProject(task: Project["tasks"][number]): Record<string, unknown> {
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

function validateDraft(
  draft: { name: string; sources: SourceDraft[] },
  existing: boolean,
  projects: Project[],
): Issue[] {
  const issues: Issue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });
  if (!draft.name.trim()) push("name", "укажите имя");
  else if (!/^[A-Za-z0-9_-]+$/.test(draft.name))
    push("name", "только латиница, цифры, - и _");
  else if (!existing && projects.some((project) => project.name === draft.name))
    push("name", "проект с таким именем уже есть");

  if (!draft.sources.length) push("sources", "добавьте хотя бы один источник");

  draft.sources.forEach(({ key, source }, index) => {
    const base = `sources.${index}`;
    if (!key.trim()) push(`${base}.key`, "укажите имя источника");
    else if (!/^[A-Za-z0-9_-]+$/.test(key))
      push(`${base}.key`, "только латиница, цифры, - и _");
    else if (draft.sources.some((other, i) => i !== index && other.key === key))
      push(`${base}.key`, "имя повторяется");

    if (source.type === "ssh") {
      if (!source.host.trim()) push(`${base}.host`, "укажите хост");
      if (!source.user.trim()) push(`${base}.user`, "укажите пользователя");
      if (source.password_env !== undefined) {
        if (!source.password_env.trim())
          push(`${base}.password_env`, "укажите имя переменной");
      } else if (!source.ssh_key?.trim()) {
        push(`${base}.ssh_key`, "укажите путь к ключу или выберите вход по паролю");
      }
      if (!source.port || source.port < 1 || source.port > 65535)
        push(`${base}.port`, "неверный порт");
    } else {
      if (!source.endpoint.trim()) push(`${base}.endpoint`, "укажите endpoint");
      if (!source.bucket.trim()) push(`${base}.bucket`, "укажите bucket");
      if (!source.access_key_env.trim())
        push(`${base}.access_key_env`, "укажите имя переменной");
      if (!source.secret_key_env.trim())
        push(`${base}.secret_key_env`, "укажите имя переменной");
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

export function ProjectEditorPage() {
  const { name = "" } = useParams();
  const editing = Boolean(name);
  const navigate = useNavigate();
  const projectsQuery = useProjects();
  const secretsQuery = useSecrets();
  const save = useSaveProjects();

  const [draftName, setDraftName] = useState("");
  const [sources, setSources] = useState<SourceDraft[]>([]);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [initialized, setInitialized] = useState(false);
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});

  const data = projectsQuery.data;
  const project = data?.projects.find((item) => item.name === name);

  useEffect(() => {
    if (!data || initialized) return;
    if (editing) {
      setDraftName(name);
      setSources(
        project
          ? Object.entries(project.sources).map(([key, source]) => ({
              key,
              source: structuredClone(source),
            }))
          : [],
      );
    } else {
      setDraftName("");
      setSources([{ key: "vps", source: blankSource("ssh", "") }]);
    }
    setInitialized(true);
  }, [data, initialized, editing, name, project]);

  const candidate = useMemo(() => {
    if (!data || !draftName.trim()) return null;
    const doc = toDoc(data.projects);
    const sourcesRecord: Record<string, Source> = {};
    for (const item of sources) {
      if (item.key.trim()) sourcesRecord[item.key] = item.source;
    }
    doc[draftName] = {
      sources: sourcesRecord,
      tasks: editing ? doc[name]?.tasks ?? [] : [],
    };
    return doc;
  }, [data, draftName, sources, editing, name]);

  const candidateKey = candidate ? JSON.stringify(candidate) : "";

  useEffect(() => {
    if (!candidate || !initialized) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.validate("projects", { projects: candidate });
        if (active) setServerIssues(mapIssues(result.issues, draftName, sources));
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
  }, [candidateKey, draftName, initialized]);

  const local = validateDraft(
    { name: draftName, sources },
    editing,
    data?.projects ?? [],
  );
  const issues = [...local, ...serverIssues].filter(
    (issue, index, list) =>
      list.findIndex((item) => item.path === issue.path && item.message === issue.message) ===
      index,
  );
  const error = (path: string) => issues.find((issue) => issue.path === path)?.message;

  const updateSource = (index: number, source: Source) => {
    setSources(sources.map((item, i) => (i === index ? { ...item, source } : item)));
  };

  const renameProject = (value: string) => {
    setSources(
      sources.map(({ key, source }) => {
        if (source.type === "s3") {
          return {
            key,
            source: {
              ...source,
              access_key_env: isAutoEnvName(source.access_key_env, draftName, key, "key")
                ? sourceS3SecretName(value, key, "key")
                : source.access_key_env,
              secret_key_env: isAutoEnvName(source.secret_key_env, draftName, key, "secret")
                ? sourceS3SecretName(value, key, "secret")
                : source.secret_key_env,
            },
          };
        }
        if (
          source.type === "ssh" &&
          source.password_env &&
          isAutoSshPasswordName(source.password_env, draftName, key)
        ) {
          return {
            key,
            source: {
              ...source,
              password_env: sourceSshPasswordName(value, key),
            },
          };
        }
        return { key, source };
      }),
    );
    setDraftName(value);
  };

  const renameSource = (index: number, value: string) => {
    setSources(
      sources.map((item, i) => {
        if (i !== index) return item;
        if (item.source.type === "s3") {
          return {
            key: value,
            source: {
              ...item.source,
              access_key_env: isAutoEnvName(
                item.source.access_key_env,
                draftName,
                item.key,
                "key",
              )
                ? sourceS3SecretName(draftName, value, "key")
                : item.source.access_key_env,
              secret_key_env: isAutoEnvName(
                item.source.secret_key_env,
                draftName,
                item.key,
                "secret",
              )
                ? sourceS3SecretName(draftName, value, "secret")
                : item.source.secret_key_env,
            },
          };
        }
        if (
          item.source.type === "ssh" &&
          item.source.password_env &&
          isAutoSshPasswordName(item.source.password_env, draftName, item.key)
        ) {
          return {
            key: value,
            source: {
              ...item.source,
              password_env: sourceSshPasswordName(draftName, value),
            },
          };
        }
        return { ...item, key: value };
      }),
    );
  };

  const submit = async () => {
    if (!candidate || !data || !secretsQuery.data) return;
    try {
      const changes: Record<string, string> = {};
      sources.forEach(({ source }, index) => {
        if (source.type === "ssh") {
          const password = secretValues[`${index}:ssh`]?.trim();
          if (password && source.password_env) {
            changes[source.password_env] = password;
          }
          return;
        }
        const key = secretValues[`${index}:key`]?.trim();
        const secret = secretValues[`${index}:secret`]?.trim();
        if (key) changes[source.access_key_env] = key;
        if (secret) changes[source.secret_key_env] = secret;
      });
      const result = await save.mutateAsync({
        projects: candidate as never,
        revision: data.revisions.projects,
        secrets: changes,
        secretsRevision: secretsQuery.data.revision,
      });
      if (result.ok) {
        setSecretValues({});
        toast.success(editing ? "Проект сохранён" : "Проект добавлен");
        navigate("/projects");
      } else if (result.conflict) {
        toast.error("Файл изменён на диске", {
          description: "Перечитайте конфиг и повторите.",
        });
      } else {
        setServerIssues(mapIssues(result.issues ?? [], draftName, sources));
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
          setServerIssues(mapIssues(payload.issues, draftName, sources));
          toast.error("Проверьте поля формы");
          return;
        }
      }
      toast.error("Не удалось сохранить проект");
    }
  };

  if (editing && data && !project) {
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

  if (!data || !secretsQuery.data || !initialized) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={editing ? `Проект ${name}` : "Новый проект"}
        subtitle="Источники входят в проект: сервер по SSH и облачное хранилище. Ключи S3 сохраняются в .env под автоматически созданными именами."
        actions={
          <Button asChild variant="ghost">
            <Link to="/projects">
              <ArrowLeft /> Назад
            </Link>
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Card className="p-5">
            <SectionLabel>Основное</SectionLabel>
            <Field label="Имя проекта" error={error("name")} hint="латиница, цифры, - и _">
              <Input
                value={draftName}
                disabled={editing}
                onChange={(event) => renameProject(event.target.value)}
                placeholder="site1"
              />
            </Field>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-medium uppercase tracking-[0.16em] text-faint">Источники</div>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const key = sources.some((item) => item.key === "s3")
                      ? `s3-${sources.length + 1}`
                      : "s3";
                    setSources([
                      ...sources,
                      { key, source: blankSource("s3", draftName, key) },
                    ]);
                  }}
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
                        key: sources.some((item) => item.key === "vps")
                          ? `vps-${sources.length + 1}`
                          : "vps",
                        source: blankSource("ssh", draftName),
                      },
                    ])
                  }
                >
                  <Plus /> SSH
                </Button>
              </div>
            </div>

            <div className="mt-3 space-y-3">
              {sources.length === 0 ? (
                <div className="rounded-xl border border-border px-3 py-4 text-center text-xs text-faint">
                  Источников нет
                </div>
              ) : null}

              {sources.map(({ key, source }, index) => {
                const base = `sources.${index}`;
                const passwordAuth =
                  source.type === "ssh" && source.password_env !== undefined;
                return (
                  <div
                    key={index}
                    className="rounded-[14px] border border-border bg-surface-2/40 p-4"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex shrink-0 items-center gap-2 text-xs text-faint">
                        <span className="grid size-9 place-items-center rounded-xl bg-surface-3 text-muted">
                          {source.type === "s3" ? (
                            <Cloud className="size-4" />
                          ) : (
                            <Server className="size-4" />
                          )}
                        </span>
                        {source.type === "s3" ? "S3" : "SSH"}
                      </span>
                      <Input
                        value={key}
                        aria-label="Имя источника"
                        className="min-w-0 flex-1"
                        onChange={(event) =>
                          renameSource(index, event.target.value)
                        }
                        placeholder={source.type === "s3" ? "s3" : "vps"}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Убрать источник"
                        onClick={() =>
                          setSources(sources.filter((_, i) => i !== index))
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    {error(`${base}.key`) ? (
                      <div className="mt-1 text-xs text-danger">
                        {error(`${base}.key`)}
                      </div>
                    ) : null}

                    {source.type === "ssh" ? (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <Field label="Хост" error={error(`${base}.host`)}>
                          <Input
                            value={source.host}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                host: event.target.value,
                              })
                            }
                            placeholder="site1.example.com"
                          />
                        </Field>
                        <Field label="Порт" error={error(`${base}.port`)}>
                          <Input
                            type="number"
                            value={source.port}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                port: Number(event.target.value),
                              })
                            }
                          />
                        </Field>
                        <Field label="Пользователь" error={error(`${base}.user`)}>
                          <Input
                            value={source.user}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                user: event.target.value,
                              })
                            }
                            placeholder="deploy"
                          />
                        </Field>
                        <div className="flex items-center gap-1 sm:col-span-2">
                          <Button
                            size="sm"
                            variant={passwordAuth ? "ghost" : "secondary"}
                            onClick={() =>
                              updateSource(index, {
                                type: "ssh",
                                host: source.host,
                                port: source.port,
                                user: source.user,
                                ssh_key: "",
                              })
                            }
                          >
                            Ключ SSH
                          </Button>
                          <Button
                            size="sm"
                            variant={passwordAuth ? "secondary" : "ghost"}
                            onClick={() =>
                              updateSource(index, {
                                type: "ssh",
                                host: source.host,
                                port: source.port,
                                user: source.user,
                                password_env: sourceSshPasswordName(draftName, key),
                              })
                            }
                          >
                            Пароль
                          </Button>
                        </div>
                        {source.password_env !== undefined ? (
                          <Field
                            label="Пароль SSH"
                            error={error(`${base}.password_env`)}
                            className="sm:col-span-2"
                            hint={`${source.password_env} · ${
                              secretIsSet(secretsQuery.data, source.password_env)
                                ? "задан"
                                : "не задан"
                            }`}
                          >
                            <Input
                              type="password"
                              autoComplete="new-password"
                              value={secretValues[`${index}:ssh`] ?? ""}
                              onChange={(event) =>
                                setSecretValues({
                                  ...secretValues,
                                  [`${index}:ssh`]: event.target.value,
                                })
                              }
                              placeholder={
                                secretIsSet(secretsQuery.data, source.password_env)
                                  ? "•••••••• (задан, оставьте пустым)"
                                  : "не задан"
                              }
                            />
                          </Field>
                        ) : (
                          <Field
                            label="Ключ SSH"
                            error={error(`${base}.ssh_key`)}
                            className="sm:col-span-2"
                          >
                            <KeyField
                              value={source.ssh_key ?? ""}
                              onChange={(value) =>
                                updateSource(index, { ...source, ssh_key: value })
                              }
                              clientName={`${draftName || "project"}-${key || index}`}
                            />
                          </Field>
                        )}
                      </div>
                    ) : (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <Field
                          label="Endpoint"
                          error={error(`${base}.endpoint`)}
                          className="sm:col-span-2"
                        >
                          <Input
                            value={source.endpoint}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                endpoint: event.target.value,
                              })
                            }
                            placeholder="https://s3.example.com"
                          />
                        </Field>
                        <Field label="Регион">
                          <Input
                            value={source.region ?? ""}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                region: event.target.value,
                              })
                            }
                            placeholder="ru-1"
                          />
                        </Field>
                        <Field label="Bucket" error={error(`${base}.bucket`)}>
                          <Input
                            value={source.bucket}
                            onChange={(event) =>
                              updateSource(index, {
                                ...source,
                                bucket: event.target.value,
                              })
                            }
                          />
                        </Field>
                        <Field
                          label="Access key"
                          hint={`${source.access_key_env} · ${
                            secretIsSet(secretsQuery.data, source.access_key_env)
                              ? "задана"
                              : "не задана"
                          }`}
                        >
                          <Input
                            type="password"
                            autoComplete="new-password"
                            value={secretValues[`${index}:key`] ?? ""}
                            onChange={(event) =>
                              setSecretValues({
                                ...secretValues,
                                [`${index}:key`]: event.target.value,
                              })
                            }
                            placeholder={
                              secretIsSet(secretsQuery.data, source.access_key_env)
                                ? "•••••••• (задана, оставьте пустым)"
                                : "не задана"
                            }
                          />
                        </Field>
                        <Field
                          label="Secret key"
                          hint={`${source.secret_key_env} · ${
                            secretIsSet(secretsQuery.data, source.secret_key_env)
                              ? "задана"
                              : "не задана"
                          }`}
                        >
                          <Input
                            type="password"
                            autoComplete="new-password"
                            value={secretValues[`${index}:secret`] ?? ""}
                            onChange={(event) =>
                              setSecretValues({
                                ...secretValues,
                                [`${index}:secret`]: event.target.value,
                              })
                            }
                            placeholder={
                              secretIsSet(secretsQuery.data, source.secret_key_env)
                                ? "•••••••• (задана, оставьте пустым)"
                                : "не задана"
                            }
                          />
                        </Field>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          <div className="rounded-[14px] border border-border bg-surface-2/40 p-4 text-xs text-faint">
            Сервер проверяет конфиг целиком: имена источников, их уникальность и обязательные поля.
          </div>
        </div>

        <div className="space-y-4 lg:sticky lg:top-6 lg:h-fit">
          <Card className="p-5">
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Итог</div>
            <div className="mt-2 space-y-1 text-sm">
              <div className="font-medium">{draftName || "без имени"}</div>
              <div className="text-xs text-faint">
                {sources.length} {sources.length === 1 ? "источник" : "источников"}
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
              <Button onClick={() => void submit()} disabled={save.isPending}>
                <Save /> {save.isPending ? "Сохраняю…" : "Сохранить"}
              </Button>
              <Button asChild variant="ghost">
                <Link to="/projects">Отмена</Link>
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
