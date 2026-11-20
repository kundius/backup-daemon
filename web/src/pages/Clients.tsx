import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import type { Client, Issue } from "@shared/schemas";
import { ApiError, api, type SaveResult } from "@/lib/api";
import { useCheckClient, useClients, useSaveClients, useSecrets } from "@/lib/queries";
import { clientSecretName, secretIsSet } from "@/lib/secrets";

type Draft = { name: string; client: Client };

function blank(kind: "ssh" | "s3"): Client {
  return kind === "ssh"
    ? { type: "ssh", host: "", port: 22, user: "", ssh_key: "" }
    : {
        type: "s3",
        endpoint: "",
        bucket: "",
        access_key_env: "",
        secret_key_env: "",
      };
}

function validate(
  draft: Draft,
  clients: Record<string, Client>,
  editing: boolean,
  secretState: {
    keySet: boolean;
    secretSet: boolean;
    keyValue: string;
    secretValue: string;
  },
): Issue[] {
  const issues: Issue[] = [];
  const push = (path: string, message: string) => issues.push({ path, message });
  if (!draft.name.trim()) push("name", "укажите имя");
  else if (!/^[A-Za-z0-9_-]+$/.test(draft.name))
    push("name", "только латиница, цифры, - и _");
  else if (!editing && clients[draft.name]) push("name", "клиент с таким именем уже есть");

  const client = draft.client;
  if (client.type === "ssh") {
    if (!client.host.trim()) push("host", "укажите хост");
    if (!client.user.trim()) push("user", "укажите пользователя");
    if (!client.ssh_key.trim()) push("ssh_key", "укажите путь к ключу");
    if (!client.port || client.port < 1 || client.port > 65535) push("port", "неверный порт");
  } else {
    if (!client.endpoint.trim()) push("endpoint", "укажите endpoint");
    if (!client.bucket.trim()) push("bucket", "укажите bucket");
    if (!secretState.keySet && !secretState.keyValue.trim()) {
      push("access_key_env", "задайте ключ доступа");
    }
    if (!secretState.secretSet && !secretState.secretValue.trim()) {
      push("secret_key_env", "задайте секрет");
    }
  }
  return issues;
}

function mapIssues(issues: Issue[], name: string): Issue[] {
  const prefix = `clients.${name}.`;
  return issues
    .filter((issue) => issue.path.startsWith(prefix) || issue.path === `clients.${name}`)
    .map((issue) => ({
      path: issue.path === `clients.${name}` ? "" : issue.path.slice(prefix.length),
      message: issue.message,
    }));
}

function ClientForm({
  open,
  onClose,
  existing,
  clients,
  revision,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  existing: string | null;
  clients: Record<string, Client>;
  revision: string;
  onSaved: () => void;
}) {
  const save = useSaveClients();
  const secretsQuery = useSecrets();
  const [draft, setDraft] = useState<Draft>({ name: "", client: blank("ssh") });
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [keyValue, setKeyValue] = useState("");
  const [secretValue, setSecretValue] = useState("");

  useEffect(() => {
    if (!open) return;
    if (existing) {
      const client = clients[existing];
      if (client) setDraft({ name: existing, client: structuredClone(client) });
    } else {
      setDraft({ name: "", client: blank("ssh") });
    }
    setServerIssues([]);
    setKeyValue("");
    setSecretValue("");
  }, [open, existing, clients]);

  const keyName =
    draft.client.type === "s3"
      ? draft.client.access_key_env || clientSecretName(draft.name, "key")
      : "";
  const secretName =
    draft.client.type === "s3"
      ? draft.client.secret_key_env || clientSecretName(draft.name, "secret")
      : "";
  const keySet = secretsQuery.data
    ? secretIsSet(secretsQuery.data, keyName)
    : true;
  const secretSet = secretsQuery.data
    ? secretIsSet(secretsQuery.data, secretName)
    : true;

  const normalizedClient = useMemo<Client>(() => {
    if (draft.client.type !== "s3") return draft.client;
    return {
      ...draft.client,
      access_key_env: keyName,
      secret_key_env: secretName,
    };
  }, [draft.client, keyName, secretName]);

  const candidate = useMemo(() => {
    if (!draft.name.trim()) return null;
    return { ...clients, [draft.name]: normalizedClient };
  }, [clients, draft.name, normalizedClient]);

  const candidateKey = candidate ? JSON.stringify(candidate) : "";

  useEffect(() => {
    if (!open || !candidate) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await api.validate("clients", { clients: candidate });
        if (active) setServerIssues(mapIssues(result.issues, draft.name));
      } catch {
        // локальные проверки остаются
      }
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  // запрос только при смене содержимого (candidateKey), не при каждом новом объекте
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidateKey, draft.name]);

  const local = validate(draft, clients, Boolean(existing), {
    keySet,
    secretSet,
    keyValue,
    secretValue,
  });
  const issues = [...local, ...serverIssues].filter(
    (issue, index, list) =>
      list.findIndex((item) => item.path === issue.path && item.message === issue.message) === index,
  );
  const error = (path: string) => issues.find((issue) => issue.path === path)?.message;

  const submit = async () => {
    if (!candidate) return;
    try {
      const changes: Record<string, string> = {};
      if (draft.client.type === "s3") {
        if (keyValue.trim()) changes[keyName] = keyValue.trim();
        if (secretValue.trim()) changes[secretName] = secretValue.trim();
      }
      const result = await save.mutateAsync({
        clients: candidate,
        revision,
        secrets: changes,
        secretsRevision: secretsQuery.data?.revision,
      });
      if (result.ok) {
        setKeyValue("");
        setSecretValue("");
        toast.success(existing ? "Клиент сохранён" : "Клиент добавлен");
        onSaved();
        onClose();
      } else if (result.conflict) {
        toast.error("Файл изменён на диске", { description: "Перечитайте конфиг и повторите." });
      } else {
        setServerIssues(mapIssues(result.issues ?? [], draft.name));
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
          setServerIssues(mapIssues(payload.issues, draft.name));
          toast.error("Проверьте поля формы");
          return;
        }
      }
      toast.error("Не удалось сохранить клиента");
    }
  };

  const client = draft.client;

  return (
    <Sheet open={open} onOpenChange={(value) => !value && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{existing ? `Клиент ${existing}` : "Новый клиент"}</SheetTitle>
          <SheetDescription>
            Доступы хранятся в clients.yaml, секреты — в .env. Здесь указываются только имена
            переменных.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Имя" error={error("name")} hint="латиница, цифры, - и _">
              <Input
                value={draft.name}
                disabled={Boolean(existing)}
                onChange={(event) => {
                  const value = event.target.value;
                  if (draft.client.type === "s3") {
                    const oldKey = clientSecretName(draft.name, "key");
                    const oldSecret = clientSecretName(draft.name, "secret");
                    setDraft({
                      ...draft,
                      name: value,
                      client: {
                        ...draft.client,
                        access_key_env:
                          !draft.client.access_key_env ||
                          draft.client.access_key_env === oldKey
                            ? clientSecretName(value, "key")
                            : draft.client.access_key_env,
                        secret_key_env:
                          !draft.client.secret_key_env ||
                          draft.client.secret_key_env === oldSecret
                            ? clientSecretName(value, "secret")
                            : draft.client.secret_key_env,
                      },
                    });
                    return;
                  }
                  setDraft({ ...draft, name: value });
                }}
                placeholder="site1-host"
              />
            </Field>
            <Field label="Тип">
              <Select
                items={[
                  { value: "ssh", label: "Сервер по SSH" },
                  { value: "s3", label: "Облачное хранилище" },
                ]}
                value={client.type}
                onValueChange={(value) => {
                  const next = blank((value ?? "ssh") as "ssh" | "s3");
                  if (next.type === "s3") {
                    next.access_key_env = clientSecretName(draft.name, "key");
                    next.secret_key_env = clientSecretName(draft.name, "secret");
                  }
                  setDraft({ ...draft, client: next });
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ssh">Сервер по SSH</SelectItem>
                  <SelectItem value="s3">Облачное хранилище</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          {client.type === "ssh" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Хост" error={error("host")}>
                <Input
                  value={client.host}
                  onChange={(event) =>
                    setDraft({ ...draft, client: { ...client, host: event.target.value } })
                  }
                  placeholder="site1.example.com"
                />
              </Field>
              <Field label="Порт" error={error("port")}>
                <Input
                  type="number"
                  value={client.port}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      client: { ...client, port: Number(event.target.value) },
                    })
                  }
                />
              </Field>
              <Field label="Пользователь" error={error("user")}>
                <Input
                  value={client.user}
                  onChange={(event) =>
                    setDraft({ ...draft, client: { ...client, user: event.target.value } })
                  }
                  placeholder="u12345"
                />
              </Field>
              <Field
                label="Ключ SSH"
                error={error("ssh_key")}
                hint="путь на этой машине"
                className="sm:col-span-2"
              >
                <KeyField
                  value={client.ssh_key}
                  onChange={(value) =>
                    setDraft({ ...draft, client: { ...client, ssh_key: value } })
                  }
                  clientName={draft.name}
                />
              </Field>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Endpoint" error={error("endpoint")} className="sm:col-span-2">
                <Input
                  value={client.endpoint}
                  onChange={(event) =>
                    setDraft({ ...draft, client: { ...client, endpoint: event.target.value } })
                  }
                  placeholder="https://s3.example.com"
                />
              </Field>
              <Field label="Bucket" error={error("bucket")}>
                <Input
                  value={client.bucket}
                  onChange={(event) =>
                    setDraft({ ...draft, client: { ...client, bucket: event.target.value } })
                  }
                />
              </Field>
              <Field label="Регион">
                <Input
                  value={client.region ?? ""}
                  onChange={(event) =>
                    setDraft({ ...draft, client: { ...client, region: event.target.value } })
                  }
                  placeholder="например ru-1"
                />
              </Field>
              <Field
                label="Access key"
                error={error("access_key_env")}
                hint={`${keyName} · ${keySet ? "задана" : "не задана"}`}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={keyValue}
                  onChange={(event) => setKeyValue(event.target.value)}
                  placeholder={keySet ? "•••••••• (задана, оставьте пустым)" : "не задана"}
                />
              </Field>
              <Field
                label="Secret key"
                error={error("secret_key_env")}
                hint={`${secretName} · ${secretSet ? "задана" : "не задана"}`}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={secretValue}
                  onChange={(event) => setSecretValue(event.target.value)}
                  placeholder={secretSet ? "•••••••• (задана, оставьте пустым)" : "не задана"}
                />
              </Field>
            </div>
          )}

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

export function ClientsPage() {
  const { data, isLoading, refetch } = useClients();
  const check = useCheckClient();
  const [editing, setEditing] = useState<{ name: string | null } | null>(null);
  const [checkResult, setCheckResult] = useState<{
    name: string;
    items: Array<{ label: string; ok: boolean; detail: string }>;
  } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const save = useSaveClients();

  const runCheck = async (name: string) => {
    try {
      const result = await check.mutateAsync(name);
      setCheckResult({ name, items: result.items });
    } catch {
      toast.error("Проверка не удалась");
    }
  };

  const remove = async () => {
    if (!data || !deleting) return;
    const candidate = { ...data.clients };
    delete candidate[deleting];
    try {
      const result = await save.mutateAsync({
        clients: candidate,
        revision: data.revisions.clients,
      });
      if (result.ok) {
        toast.success("Клиент удалён");
        setDeleting(null);
        void refetch();
      } else {
        toast.error("Не удалось удалить", {
          description:
            result.issues?.[0]?.message ??
            "Возможно, на клиента ссылаются задачи.",
        });
      }
    } catch {
      toast.error("Не удалось удалить клиента");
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

  const entries = Object.entries(data.clients);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Клиенты"
        subtitle="Серверы по SSH и облачные хранилища. Доступы проверяются одной кнопкой."
        actions={
          <Button onClick={() => setEditing({ name: null })}>
            <Plus /> Добавить клиента
          </Button>
        }
      />

      {entries.length === 0 ? (
        <EmptyState
          title="Клиентов нет"
          description="Добавьте сервер или облачное хранилище, чтобы создать задачи."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {entries.map(([name, client]) => {
            const tasks = data.tasks.filter((task) => task.client === name);
            const pending = check.isPending && check.variables === name;
            return (
              <Card key={name} className="flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{name}</div>
                    <div className="mt-0.5 text-xs text-faint">
                      {client.type === "ssh"
                        ? `${client.user}@${client.host}:${client.port}`
                        : `${client.endpoint} · ${client.bucket}`}
                    </div>
                  </div>
                  <Badge variant="outline">{client.type === "ssh" ? "SSH" : "S3"}</Badge>
                </div>

                <div className="mt-3 text-xs text-muted">
                  {tasks.length} {tasks.length === 1 ? "задача" : tasks.length < 5 ? "задачи" : "задач"}
                </div>

                <div className="mt-4 flex items-center gap-1 border-t border-border pt-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void runCheck(name)}
                    disabled={pending}
                  >
                    {pending ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                    Проверить
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="Изменить"
                    onClick={() => setEditing({ name })}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="Удалить"
                    onClick={() => setDeleting(name)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <ClientForm
        open={Boolean(editing)}
        existing={editing?.name ?? null}
        clients={data.clients}
        revision={data.revisions.clients}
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
            <DialogTitle>Удалить клиента «{deleting}»?</DialogTitle>
            <DialogDescription>
              Если на клиента ссылаются задачи, сервер не даст сохранить конфиг и покажет, какие
              именно.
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
