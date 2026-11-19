import { useState } from "react";

import { LogList } from "@/components/LogList";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLogs, useStatus } from "@/lib/queries";
import { cn } from "@/lib/utils";

const LEVELS = [
  { key: "all", label: "Все" },
  { key: "info", label: "Info" },
  { key: "warn", label: "Warn" },
  { key: "error", label: "Error" },
];

export function LogsPage() {
  const status = useStatus();
  const [task, setTask] = useState("all");
  const [level, setLevel] = useState("all");
  const logs = useLogs({
    task: task === "all" ? undefined : task,
    level: level === "all" ? undefined : level,
    lines: 400,
  });

  const tasks = status.data?.tasks ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Логи"
        subtitle="Хвост журнала демона. Обновляется автоматически."
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={[
              { value: "all", label: "Все задачи" },
              ...tasks.map((item) => ({ value: item.name, label: item.name })),
            ]}
            value={task}
            onValueChange={(value) => setTask(value ?? "all")}
          >
            <SelectTrigger className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все задачи</SelectItem>
              {tasks.map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="flex flex-wrap gap-1">
            {LEVELS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setLevel(item.key)}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs transition-colors",
                  level === item.key
                    ? "bg-primary text-primary-fg"
                    : "text-muted hover:bg-surface-2/70 hover:text-text",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="ml-auto text-xs text-faint">
            {logs.data?.entries.length ?? 0} строк
          </div>
        </div>

        <div className="mt-3">
          <LogList entries={logs.data?.entries ?? []} />
        </div>
      </Card>
    </div>
  );
}
