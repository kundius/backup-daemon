import { useState, type ReactNode } from "react";
import { KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/PageHeader";
import { Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useCleanupSecrets,
  useSecrets,
  useSetSecret,
  useSettings,
} from "@/lib/queries";

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border py-2 last:border-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-right text-sm">{value}</dd>
    </div>
  );
}

export function SettingsPage() {
  const { data, isLoading } = useSettings();
  const secretsQuery = useSecrets();
  const setSecret = useSetSecret();
  const cleanup = useCleanupSecrets();
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-52" />
          <Skeleton className="h-52" />
        </div>
      </div>
    );
  }

  const globalSecrets = [
    ...(data.s3_target
      ? [
          { name: data.s3_target.access_key_env, label: "Access key хранилища" },
          { name: data.s3_target.secret_key_env, label: "Secret key хранилища" },
        ]
      : []),
    ...(data.telegram
      ? [{ name: data.telegram.token_env, label: "Токен Telegram" }]
      : []),
  ];

  const isSet = (name: string) =>
    Boolean(secretsQuery.data?.items.find((item) => item.name === name)?.set);

  const saveSecrets = async () => {
    const entries = Object.entries(values).filter(([, value]) => value.trim());
    if (!entries.length) return;
    setSaving(true);
    try {
      for (const [name, value] of entries) {
        await setSecret.mutateAsync({ name, value: value.trim() });
      }
      setValues({});
      toast.success("Секреты сохранены");
    } catch (error) {
      toast.error("Не удалось сохранить секрет", {
        description: (error as Error).message,
      });
    } finally {
      setSaving(false);
    }
  };

  const hasInput = Object.values(values).some((value) => value.trim());

  return (
    <div className="space-y-5">
      <PageHeader
        title="Настройки"
        subtitle="Параметры только для чтения. Секреты можно задать здесь, они сохраняются в .env."
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Хранилище</div>
          <dl className="mt-2">
            <Row
              label="HDD"
              value={
                <span className="font-mono text-xs">
                  {data.paths?.localRoot ?? "переменная не задана"}
                </span>
              }
            />
            <Row
              label="Временные архивы"
              value={
                <span className="font-mono text-xs">
                  {data.paths?.tmpDir ?? "переменная не задана"}
                </span>
              }
            />
            <Row
              label="Состояние"
              value={
                <span className="font-mono text-xs">
                  {data.paths?.stateDir ?? "переменная не задана"}
                </span>
              }
            />
            <Row
              label="S3"
              value={
                data.s3_target ? (
                  <span className="font-mono text-xs">
                    {data.s3_target.bucket ?? "переменная не задана"}
                  </span>
                ) : (
                  "не настроен"
                )
              }
            />
            {data.s3_target ? (
              <Row
                label="Endpoint"
                value={
                  <span className="font-mono text-xs">
                    {data.s3_target.endpoint ?? "переменная не задана"}
                  </span>
                }
              />
            ) : null}
            {data.s3_target?.region ? (
              <Row
                label="Регион"
                value={<span className="font-mono text-xs">{data.s3_target.region}</span>}
              />
            ) : null}
          </dl>
        </Card>

        <Card className="p-5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Сеть и очередь</div>
          <dl className="mt-2">
            <Row
              label="Лимит скорости"
              value={data.bandwidth_limit_mbit ? `${data.bandwidth_limit_mbit} Мбит/с` : "без лимита"}
            />
            <Row label="Параллельных задач" value={data.max_parallel} />
            <Row label="Максимум удалений" value={data.max_delete} />
            <Row label="Повтор через" value={`${data.retry_minutes} мин`} />
            <Row label="Попыток" value={data.max_attempts} />
            <Row label="Тревога о пропуске" value={`${data.stale_grace_hours} ч`} />
          </dl>
        </Card>

        <Card className="p-5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
            Ротация по умолчанию
          </div>
          <dl className="mt-2">
            <Row label="Ежедневно" value={`${data.keep_defaults.daily} копий`} />
            <Row label="Еженедельно" value={`${data.keep_defaults.weekly} копий`} />
            <Row label="Ежемесячно" value={`${data.keep_defaults.monthly} копий`} />
            <Row label="Ежеквартально" value={`${data.keep_defaults.quarterly} копий`} />
          </dl>
        </Card>

        <Card className="p-5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Интерфейс</div>
          <dl className="mt-2">
            <Row
              label="Адрес"
              value={
                <span className="font-mono text-xs">
                  http://{data.web.host}:{data.web.port}
                </span>
              }
            />
            <Row label="Задач" value={data.counts.tasks} />
            <Row label="Клиентов" value={data.counts.clients} />
          </dl>
        </Card>
      </div>

      {globalSecrets.length ? (
        <Card className="p-5">
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 text-accent" />
            <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
              Секреты хранилища и уведомлений
            </div>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {globalSecrets.map((item) => (
              <Field
                key={item.name}
                label={item.label}
                hint={`${item.name} · ${isSet(item.name) ? "задана" : "не задана"}`}
              >
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={values[item.name] ?? ""}
                  onChange={(event) =>
                    setValues({ ...values, [item.name]: event.target.value })
                  }
                  placeholder={isSet(item.name) ? "•••••••• (задана)" : "не задана"}
                />
              </Field>
            ))}
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button onClick={() => void saveSecrets()} disabled={!hasInput || saving}>
              {saving ? "Сохраняю…" : "Сохранить секреты"}
            </Button>
            <span className="text-xs text-faint">
              Пустое поле не меняет текущее значение.
            </span>
          </div>
        </Card>
      ) : null}

      {secretsQuery.data?.unused.length ? (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
                Неиспользуемые секреты
              </div>
              <div className="mt-1 text-sm text-muted">
                {secretsQuery.data.unused.join(", ")}
              </div>
            </div>
            <Button
              variant="secondary"
              onClick={() => cleanup.mutate()}
              disabled={cleanup.isPending}
            >
              <Trash2 /> Удалить неиспользуемые
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
