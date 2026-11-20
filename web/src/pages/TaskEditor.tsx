import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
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
import { DEFAULT_AT, FREQS, type Freq } from "@shared/schedule";
import type { Client, Issue, Task } from "@shared/schemas";
import { ApiError, api, type SaveResult } from "@/lib/api";
import { FREQ_LABEL, TYPE_LABEL, plural } from "@/lib/format";
import { useClients, useSaveTasks, useSecrets, useSettings, useTasks } from "@/lib/queries";
import { secretIsSet, taskPasswordName, taskS3SecretName } from "@/lib/secrets";
import { cn } from "@/lib/utils";

const AT_HINT: Record<Freq, string> = {
  daily: '"03:30"',
  weekly: '"sun 04:00"',
  monthly: '"1 05:00"',
  quarterly: '"1 05:00"',
};

function blankTask(clients: Record<string, Client>): Task {
  const ssh = Object.entries(clients).find(([, client]) => client.type === "ssh")?.[0] ?? "";
  return {
    name: "",
    type: "files",
    client: ssh,
    enabled: true,
    path: "",
    exclude: [],
    local: { daily: { at: DEFAULT_AT.daily } },
    s3: {},
  };
}

function validateDraft(
  draft: Task,
  others: Task[],
  clients: Record<string, Client>,
  s3Available: boolean,
): Issue[] {
  const issues: Issue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });

  if (!draft.name.trim()) push("name", "укажите имя");
  else if (!/^[A-Za-z0-9_-]+$/.test(draft.name))
    push("name", "только латиница, цифры, - и _");
  else if (others.some((task) => task.name === draft.name)) push("name", "имя повторяется");

  const client = clients[draft.client];
  if (!draft.client) push("client", "выберите клиента");
  else if (!client) push("client", "клиент не найден в clients.yaml");
  else if (draft.type === "s3" && client.type !== "s3")
    push("client", "для облачного хранилища нужен клиент типа s3");
  else if (draft.type !== "s3" && client.type !== "ssh")
    push("client", "для файлов и баз данных нужен клиент типа ssh");

  if (draft.type === "files" && !draft.path?.trim()) push("path", "укажите путь на сервере");
  if (draft.type === "mysql" || draft.type === "postgres") {
    const key = draft.type;
    const db = draft[key];
    if (!db?.user.trim()) push(`${key}.user`, "укажите пользователя");
    if (!db?.database.trim()) push(`${key}.database`, "укажите базу");
    if (!db?.password_env.trim()) push(`${key}.password_env`, "укажите имя переменной");
  }
  if (draft.type === "s3" && !draft.source?.bucket.trim()) push("source.bucket", "укажите bucket");

  const localFreqs = Object.keys(draft.local) as Freq[];
  const s3Freqs = Object.keys(draft.s3) as Freq[];
  if (!localFreqs.length && !s3Freqs.length) push("local", "включите хотя бы одну частоту");
  if (s3Freqs.length && !localFreqs.length)
    push("s3", "сторона S3 требует HDD: копия в S3 загружается из локального снимка");
  if (s3Freqs.length && !s3Available) push("s3", "в settings.yaml не задан s3_target");

  for (const side of ["local", "s3"] as const) {
    for (const freq of FREQS) {
      const opts = draft[side][freq];
      if (!opts) continue;
      if (opts.keep !== undefined && opts.keep < 1) {
        push(`${side}.${freq}.keep`, "минимум 1 копия");
      }
      const at = opts.at ?? DEFAULT_AT[freq];
      try {
        // проверка формата времени без побочных эффектов
        const parts = at.trim().split(/\s+/);
        const time = parts.length === 1 ? parts[0] : parts[1];
        if (!/^\d{1,2}:\d{2}$/.test(time ?? "")) throw new Error("format");
      } catch {
        push(`${side}.${freq}.at`, `неверный формат, например ${AT_HINT[freq]}`);
      }
    }
  }
  return issues;
}

function mapIssues(issues: Issue[], index: number): Issue[] {
  const prefix = `tasks.${index}.`;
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
  defaults: Record<Freq, number>;
}) {
  const value = draft[side];

  const toggle = (freq: Freq, enabled: boolean) => {
    const next = { ...value };
    if (enabled) next[freq] = { at: DEFAULT_AT[freq] };
    else delete next[freq];
    onChange({ ...draft, [side]: next });
  };

  const update = (freq: Freq, patch: Record<string, unknown>) => {
    onChange({
      ...draft,
      [side]: { ...value, [freq]: { ...value[freq], ...patch } },
    });
  };

  return (
    <div className="rounded-[14px] border border-border bg-surface-2/40 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">{side === "local" ? "HDD" : "S3"}</div>
          <div className="text-xs text-faint">
            {side === "local" ? "копия на локальный диск" : "загрузка в холодное хранилище"}
          </div>
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {FREQS.map((freq) => {
          const opts = value[freq];
          return (
            <div
              key={freq}
              className={cn(
                "rounded-xl border px-3 py-2 transition-colors",
                opts ? "border-border bg-surface-3/50" : "border-transparent",
              )}
            >
              <div className="flex items-center gap-3">
                <Switch checked={Boolean(opts)} onCheckedChange={(checked) => toggle(freq, checked)} />
                <span className="text-sm">{FREQ_LABEL[freq]}</span>
              </div>
              {opts ? (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Field label="Время" error={errors(`${side}.${freq}.at`)} hint={AT_HINT[freq]}>
                    <Input
                      value={opts.at ?? DEFAULT_AT[freq]}
                      onChange={(event) => update(freq, { at: event.target.value })}
                    />
                  </Field>
                  <Field
                    label="Хранить копий"
                    error={errors(`${side}.${freq}.keep`)}
                    hint={`по умолчанию ${defaults[freq]}`}
                  >
                    <Input
                      type="number"
                      min={1}
                      value={opts.keep ?? ""}
                      placeholder={String(defaults[freq])}
                      onChange={(event) =>
                        update(freq, {
                          keep: event.target.value ? Number(event.target.value) : undefined,
                        })
                      }
                    />
                  </Field>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {errors(side) ? <div className="mt-2 text-xs text-danger">{errors(side)}</div> : null}
    </div>
  );
}

export function TaskEditorPage() {
  const { name = "" } = useParams();
  const editing = Boolean(name);
  const navigate = useNavigate();
  const tasksQuery = useTasks();
  const clientsQuery = useClients();
  const settingsQuery = useSettings();
  const save = useSaveTasks();
  const secretsQuery = useSecrets();

  const [draft, setDraft] = useState<Task | null>(null);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [password, setPassword] = useState("");
  const [s3Key, setS3Key] = useState("");
  const [s3Secret, setS3Secret] = useState("");
  const [excludeText, setExcludeText] = useState("");

  useEffect(() => {
    if (draft || !tasksQuery.data || !clientsQuery.data) return;
    if (editing) {
      const found = tasksQuery.data.tasks.find((task) => task.name === name);
      if (found) {
        setDraft(structuredClone(found));
        setExcludeText(found.exclude.join("\n"));
      }
    } else {
      setDraft(blankTask(clientsQuery.data.clients));
    }
  }, [draft, editing, name, tasksQuery.data, clientsQuery.data]);

  const index = useMemo(() => {
    if (!tasksQuery.data) return -1;
    return editing
      ? tasksQuery.data.tasks.findIndex((task) => task.name === name)
      : tasksQuery.data.tasks.length;
  }, [tasksQuery.data, editing, name]);

  const others = useMemo(
    () => (tasksQuery.data ? tasksQuery.data.tasks.filter((_, i) => i !== index) : []),
    [tasksQuery.data, index],
  );

  const isDb = draft?.type === "mysql" || draft?.type === "postgres";
  const dbKey = draft?.type === "postgres" ? "postgres" : "mysql";

  const passwordName =
    (draft && draft[dbKey]?.password_env) || (draft ? taskPasswordName(draft.name) : "");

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
        password_env: passwordName,
      },
    };
  }, [draft, passwordName, isDb, dbKey]);

  const candidate = useMemo(() => {
    if (!tasksQuery.data || !normalized || index < 0) return null;
    const list = [...tasksQuery.data.tasks];
    if (editing) list[index] = normalized;
    else list.push(normalized);
    return list;
  }, [tasksQuery.data, normalized, index, editing]);

  const localIssues = useMemo(
    () =>
      draft
        ? validateDraft(
            draft,
            others,
            clientsQuery.data?.clients ?? {},
            Boolean(settingsQuery.data?.s3_target),
          )
        : [],
    [draft, others, clientsQuery.data, settingsQuery.data],
  );

  const candidateKey = candidate ? JSON.stringify(candidate) : "";

  useEffect(() => {
    if (!candidate || index < 0) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.validate("tasks", { tasks: candidate });
        if (active) setServerIssues(mapIssues(result.issues, index));
      } catch {
        // сервер недоступен — остаются локальные проверки
      }
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  // запрос только при смене содержимого (candidateKey), не при каждом новом объекте
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey, index]);

  const passwordSet = secretIsSet(secretsQuery.data, passwordName);
  const keySet = secretIsSet(secretsQuery.data, draft?.source?.access_key_env ?? "");
  const secretSet = secretIsSet(secretsQuery.data, draft?.source?.secret_key_env ?? "");
  const secretIssues = useMemo<Issue[]>(() => {
    if (!draft) return [];
    if (draft.type === "s3") {
      const found: Issue[] = [];
      if (!keySet && !s3Key.trim()) found.push({ path: "source.access_key_env", message: "задайте ключ доступа" });
      if (!secretSet && !s3Secret.trim()) found.push({ path: "source.secret_key_env", message: "задайте секрет" });
      return found;
    }
    if (!isDb) return [];
    if (passwordSet || password.trim()) return [];
    return [{ path: `${dbKey}.password_env`, message: "задайте пароль" }];
  }, [draft, isDb, dbKey, passwordSet, password, keySet, secretSet, s3Key, s3Secret]);

  const issues = useMemo(
    () => dedupe([...localIssues, ...secretIssues, ...serverIssues]),
    [localIssues, secretIssues, serverIssues],
  );
  const error = (path: string) => issues.find((issue) => issue.path === path)?.message;

  if (editing && tasksQuery.data && !draft) {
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
    !tasksQuery.data ||
    !clientsQuery.data ||
    !settingsQuery.data ||
    !secretsQuery.data
  ) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const clients = clientsQuery.data.clients;
  const defaults = settingsQuery.data.keep_defaults;
  const db = draft[dbKey];
  const dbLabel = draft.type === "postgres" ? "PostgreSQL" : "MySQL";
  const mirror = draft.type === "s3";
  const expectedType = mirror ? "s3" : "ssh";
  const clientOptions = Object.entries(clients).filter(([, client]) => client.type === expectedType);

  const changeType = (type: Task["type"]) => {
    const wanted = type === "s3" ? "s3" : "ssh";
    const current = clients[draft.client];
    const client =
      current?.type === wanted
        ? draft.client
        : (Object.entries(clients).find(([, item]) => item.type === wanted)?.[0] ?? "");
    const key = type === "postgres" ? "postgres" : "mysql";
    const needsBlock = (type === "mysql" || type === "postgres") && !draft[key];
    const next: Task = {
      ...draft,
      type,
      client,
      ...(needsBlock
        ? {
            [key]: {
              host: "localhost",
              user: "",
              database: "",
              password_env: taskPasswordName(draft.name),
            },
          }
        : {}),
    };
    if (type === "s3") {
      next.source = draft.source ?? {
        bucket: "",
        access_key_env: taskS3SecretName(draft.name, "key"),
        secret_key_env: taskS3SecretName(draft.name, "secret"),
      };
    } else {
      delete next.source;
    }
    setDraft(next);
  };

  const onSubmit = async () => {
    if (!candidate) return;
    try {
      const changes: Record<string, string> = {};
      if (isDb && password.trim()) {
        changes[passwordName] = password.trim();
      }
      if (draft.type === "s3" && draft.source) {
        if (s3Key.trim()) changes[draft.source.access_key_env] = s3Key.trim();
        if (s3Secret.trim()) changes[draft.source.secret_key_env] = s3Secret.trim();
      }
      const result = await save.mutateAsync({
        tasks: candidate,
        revision: tasksQuery.data.revisions.tasks,
        secrets: changes,
        secretsRevision: secretsQuery.data.revision,
      });
      if (result.ok) {
        setPassword("");
        setS3Key("");
        setS3Secret("");
        toast.success(editing ? "Задача сохранена" : "Задача добавлена");
        navigate(`/tasks/${encodeURIComponent(draft.name)}`);
      } else if (result.conflict) {
        toast.error("Файл изменён на диске", {
          description: "Нажмите «Перечитать конфиг» в верхней панели и попробуйте снова.",
        });
      } else {
        setServerIssues(mapIssues(result.issues ?? [], index));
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
          setServerIssues(mapIssues(payload.issues, index));
          toast.error("Проверьте поля формы");
          return;
        }
      }
      toast.error("Не удалось сохранить задачу");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={editing ? `Задача ${draft.name}` : "Новая задача"}
        subtitle="Изменения сохраняются в tasks.yaml и сразу попадают в расписание."
        actions={
          <Button asChild variant="ghost">
            <Link to={editing ? `/tasks/${encodeURIComponent(draft.name)}` : "/tasks"}>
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
              <Field label="Имя" error={error("name")} hint={editing ? "имя менять нельзя" : "латиница, цифры, - и _"}>
                <Input
                  value={draft.name}
                  disabled={editing}
                  onChange={(event) => {
                    const value = event.target.value;
                    const auto = taskPasswordName(draft.name);
                    const source = draft.source;
                    setDraft({
                      ...draft,
                      name: value,
                      [dbKey]:
                        draft[dbKey] &&
                        (!draft[dbKey].password_env ||
                          draft[dbKey].password_env === auto)
                          ? { ...draft[dbKey], password_env: taskPasswordName(value) }
                          : draft[dbKey],
                      ...(source
                        ? {
                            source: {
                              ...source,
                              access_key_env:
                                !source.access_key_env ||
                                source.access_key_env === taskS3SecretName(draft.name, "key")
                                  ? taskS3SecretName(value, "key")
                                  : source.access_key_env,
                              secret_key_env:
                                !source.secret_key_env ||
                                source.secret_key_env === taskS3SecretName(draft.name, "secret")
                                  ? taskS3SecretName(value, "secret")
                                  : source.secret_key_env,
                            },
                          }
                        : {}),
                    });
                  }}
                  placeholder="site1-files"
                />
              </Field>
              <Field label="Тип" error={error("type")}>
                <Select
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
                label="Клиент"
                error={error("client")}
                hint={clientOptions.length ? undefined : `нет клиентов типа ${expectedType}`}
              >
                <Select
                  items={clientOptions.map(([key]) => ({ value: key, label: key }))}
                  value={draft.client}
                  onValueChange={(value) => setDraft({ ...draft, client: value ?? "" })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Выберите клиента" />
                  </SelectTrigger>
                  <SelectContent>
                    {clientOptions.map(([key]) => (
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
                        [dbKey]: { ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }), user: event.target.value },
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
                        [dbKey]: { ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }), database: event.target.value },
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
                        [dbKey]: { ...(db ?? { host: "localhost", user: "", database: "", password_env: "" }), host: event.target.value },
                      })
                    }
                  />
                </Field>
                <Field
                  label={`Пароль ${dbLabel}`}
                  error={error(`${dbKey}.password_env`)}
                  hint={`${passwordName} · ${passwordSet ? "задана" : "не задана"}`}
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

          {draft.type === "s3" ? (
            <Card className="p-5">
              <SectionLabel>Облачное хранилище</SectionLabel>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Bucket" error={error("source.bucket")} className="sm:col-span-2">
                  <Input
                    value={draft.source?.bucket ?? ""}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        source: {
                          bucket: event.target.value,
                          access_key_env: draft.source?.access_key_env ?? "",
                          secret_key_env: draft.source?.secret_key_env ?? "",
                        },
                      })
                    }
                  />
                </Field>
                <Field
                  label="Access key"
                  error={error("source.access_key_env")}
                  hint={`${draft.source?.access_key_env ?? ""} · ${keySet ? "задана" : "не задана"}`}
                >
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={s3Key}
                    onChange={(event) => setS3Key(event.target.value)}
                    placeholder={keySet ? "•••••••• (задана, оставьте пустым)" : "не задана"}
                  />
                </Field>
                <Field
                  label="Secret key"
                  error={error("source.secret_key_env")}
                  hint={`${draft.source?.secret_key_env ?? ""} · ${secretSet ? "задана" : "не задана"}`}
                >
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={s3Secret}
                    onChange={(event) => setS3Secret(event.target.value)}
                    placeholder={secretSet ? "•••••••• (задана, оставьте пустым)" : "не задана"}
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
                    isDb
                      ? "sessions\nlogs\nshop.cache_items"
                      : "node_modules/\nvendor/\ncache/"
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
                {TYPE_LABEL[draft.type]} · {draft.client || "клиент не выбран"}
              </div>
              <div className="text-xs text-faint">
                {Object.keys(draft.local).length + Object.keys(draft.s3).length}{" "}
                {plural(
                  Object.keys(draft.local).length + Object.keys(draft.s3).length,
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
                <Link to={editing ? `/tasks/${encodeURIComponent(draft.name)}` : "/tasks"}>
                  Отмена
                </Link>
              </Button>
            </div>
          </Card>

          <div className="rounded-[14px] border border-border bg-surface-2/40 p-4 text-xs text-faint">
            Сервер проверяет конфиг целиком: ссылки на клиентов, уникальность имён и требование
            HDD для стороны S3.
          </div>
        </div>
      </div>
    </div>
  );
}
