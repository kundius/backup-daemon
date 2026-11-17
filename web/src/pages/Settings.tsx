import type { ReactNode } from "react";

import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useSettings } from "@/lib/queries";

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

  return (
    <div className="space-y-5">
      <PageHeader
        title="Настройки"
        subtitle="Только чтение. Меняются в settings.yaml, демон подхватит изменения сам."
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">Хранилище</div>
          <dl className="mt-2">
            <Row label="HDD" value={<span className="font-mono text-xs">{data.paths.localRoot}</span>} />
            <Row label="Временные архивы" value={<span className="font-mono text-xs">{data.paths.tmpDir}</span>} />
            <Row label="Состояние" value={<span className="font-mono text-xs">{data.paths.stateDir}</span>} />
            <Row
              label="S3"
              value={
                data.s3_target ? (
                  <span className="font-mono text-xs">
                    {data.s3_target.bucket}/{data.s3_target.prefix || "—"}
                  </span>
                ) : (
                  "не настроен"
                )
              }
            />
            {data.s3_target ? (
              <Row
                label="Endpoint"
                value={<span className="font-mono text-xs">{data.s3_target.endpoint}</span>}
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
    </div>
  );
}
