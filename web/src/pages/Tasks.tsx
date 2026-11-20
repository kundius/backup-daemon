import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ListFilters } from "@/components/filters/ListFilters";
import { SearchFilter } from "@/components/filters/SearchFilter";
import { SelectFilter } from "@/components/filters/SelectFilter";
import { FacetedFilter } from "@/components/filters/FacetedFilter";
import { PageHeader } from "@/components/PageHeader";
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
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FREQS } from "@shared/schedule";
import type { Task } from "@shared/schemas";
import { FREQ_LABEL, SIDE_LABEL, TYPE_LABEL } from "@/lib/format";
import { useSaveTasks, useTasks } from "@/lib/queries";
import { ApiError, type SaveResult } from "@/lib/api";
import {
  TYPE_OPTIONS,
  clientOptions,
  filterTasks,
  hasActiveFilters,
  type TaskFilters,
} from "@/lib/task-filters";

function scheduleText(task: Task): string[] {
  const lines: string[] = [];
  for (const side of ["local", "s3"] as const) {
    for (const freq of FREQS) {
      const value = task[side][freq];
      if (value) {
        lines.push(`${SIDE_LABEL[side]}: ${FREQ_LABEL[freq]}${value.at ? ` · ${value.at}` : ""}`);
      }
    }
  }
  return lines;
}

export function TasksPage() {
  const { data, isLoading } = useTasks();
  const save = useSaveTasks();
  const [deleting, setDeleting] = useState<Task | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo<TaskFilters>(
    () => ({
      query: searchParams.get("q") ?? "",
      types: searchParams.getAll("type"),
      client: searchParams.get("client") ?? "",
    }),
    [searchParams],
  );

  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const filtered = useMemo(() => filterTasks(tasks, filters), [tasks, filters]);
  const clients = useMemo(() => clientOptions(tasks), [tasks]);
  const filtersActive = hasActiveFilters(filters);

  const setFilter = (key: "query" | "client", value: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        const param = key === "query" ? "q" : key;
        if (value.trim()) next.set(param, value);
        else next.delete(param);
        return next;
      },
      { replace: true },
    );
  };

  const setTypes = (types: string[]) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("type");
        for (const type of types) next.append("type", type);
        return next;
      },
      { replace: true },
    );
  };

  const resetFilters = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const param of ["q", "type", "client"]) next.delete(param);
        return next;
      },
      { replace: true },
    );
  };

  const persist = async (tasks: Task[]) => {
    if (!data) return;
    try {
      const result = await save.mutateAsync({ tasks, revision: data.revisions.tasks });
      if (result.ok) toast.success("Сохранено");
      else if (result.conflict) toast.error("Файл изменён на диске — перечитайте конфиг");
      else toast.error("Конфиг не сохранён", { description: result.issues?.[0]?.message });
    } catch (error) {
      if (error instanceof ApiError) {
        const payload = error.payload as SaveResult;
        toast.error(
          payload?.conflict ? "Файл изменён на диске" : "Ошибка сохранения",
          { description: payload?.issues?.[0]?.message },
        );
      } else {
        toast.error("Ошибка сохранения");
      }
    }
  };

  const toggle = (task: Task) => {
    if (!data) return;
    void persist(
      data.tasks.map((item) =>
        item.name === task.name ? { ...item, enabled: !item.enabled } : item,
      ),
    );
  };

  const remove = async () => {
    if (!data || !deleting) return;
    await persist(data.tasks.filter((item) => item.name !== deleting.name));
    setDeleting(null);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Задачи"
        subtitle="Что бекапить, куда и по какому расписанию."
        actions={
          <Button asChild>
            <Link to="/tasks/new">
              <Plus /> Добавить задачу
            </Link>
          </Button>
        }
      />

      {isLoading || !data ? (
        <Skeleton className="h-72" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ListFilters
              isFiltered={filtersActive}
              onReset={resetFilters}
              filters={
                <>
                  <SearchFilter
                    value={filters.query}
                    onChange={(query) => setFilter("query", query)}
                    placeholder="Поиск по названию"
                    label="Поиск задач по названию"
                  />
                  <FacetedFilter
                    title="Типы"
                    options={TYPE_OPTIONS}
                    value={filters.types}
                    onChange={setTypes}
                  />
                  <SelectFilter
                    label="Клиент"
                    value={filters.client}
                    options={clients}
                    allLabel="Все клиенты"
                    onChange={(client) => setFilter("client", client)}
                  />
                </>
              }
            />
            <div className="text-xs text-faint">
              {filtersActive
                ? `Найдено ${filtered.length} из ${tasks.length}`
                : `Всего задач: ${tasks.length}`}
            </div>
          </div>

          <Card className="p-2 md:p-3">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Задача</TableHead>
                  <TableHead>Тип</TableHead>
                  <TableHead>Клиент</TableHead>
                  <TableHead>Расписания</TableHead>
                  <TableHead>Вкл.</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((task) => (
                  <TableRow key={task.name}>
                    <TableCell>
                      <Link
                        to={`/tasks/${encodeURIComponent(task.name)}`}
                        className="font-medium hover:text-accent"
                      >
                        {task.name}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{TYPE_LABEL[task.type]}</Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted">{task.client}</TableCell>
                    <TableCell>
                      <div className="space-y-0.5 text-xs text-muted">
                        {scheduleText(task).map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={task.enabled}
                        onCheckedChange={() => toggle(task)}
                        disabled={save.isPending}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="icon" asChild title="Изменить">
                          <Link to={`/tasks/${encodeURIComponent(task.name)}/edit`}>
                            <Pencil />
                          </Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Удалить"
                          onClick={() => setDeleting(task)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-sm text-faint">
                      {filtersActive ? (
                        <div className="flex flex-col items-center gap-2">
                          <span>Ничего не найдено</span>
                          <Button variant="ghost" onClick={resetFilters}>
                            Сбросить фильтры
                          </Button>
                        </div>
                      ) : (
                        "Задач пока нет"
                      )}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </Card>
        </div>
      )}

      <Dialog open={Boolean(deleting)} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Удалить задачу «{deleting?.name}»?</DialogTitle>
            <DialogDescription>
              Из конфига задача исчезнет. Уже сделанные снимки на HDD и в S3 останутся.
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
