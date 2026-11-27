import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BookOpen,
  LayoutDashboard,
  ListChecks,
  Moon,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  Sun,
  type LucideIcon,
} from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useReload, useRun, useStatus } from "@/lib/queries";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

type Command = {
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon?: LucideIcon;
  run: () => void;
};

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { data } = useStatus();
  const run = useRun();
  const reload = useReload();
  const { resolved, toggle } = useTheme();

  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  const actions: Command[] = [
    {
      group: "Действия",
      label: "Запустить все задачи",
      icon: ListChecks,
      run: () => {
        run.mutate({});
        onOpenChange(false);
      },
    },
    {
      group: "Действия",
      label: "Перечитать конфиг",
      icon: RefreshCw,
      run: () => {
        reload.mutate();
        onOpenChange(false);
      },
    },
    {
      group: "Действия",
      label: "Добавить задачу",
      icon: Plus,
      run: () => go("/tasks/new"),
    },
    {
      group: "Действия",
      label: "Переключить тему",
      icon: resolved === "dark" ? Sun : Moon,
      run: () => {
        toggle();
        onOpenChange(false);
      },
    },
  ];

  const navigation: Command[] = [
    { group: "Перейти", label: "Дашборд", icon: LayoutDashboard, run: () => go("/") },
    { group: "Перейти", label: "Задачи", icon: ListChecks, run: () => go("/tasks") },
    { group: "Перейти", label: "Проекты", icon: Server, run: () => go("/projects") },
    { group: "Перейти", label: "Логи", icon: ScrollText, run: () => go("/logs") },
    { group: "Перейти", label: "Документация", icon: BookOpen, run: () => go("/docs") },
    { group: "Перейти", label: "Настройки", icon: Settings, run: () => go("/settings") },
  ];

  const tasks: Command[] = (data?.tasks ?? []).map((task) => ({
    group: "Задачи",
    label: task.name,
    hint: task.project,
    keywords: `${task.project} ${task.source}`,
    run: () =>
      go(`/tasks/${encodeURIComponent(task.project)}/${encodeURIComponent(task.name)}`),
  }));

  const commands: Command[] = [
    ...actions,
    ...navigation,
    ...tasks,
  ];

  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? commands.filter(
        (command) =>
          command.label.toLowerCase().includes(needle) ||
          (command.keywords ?? "").toLowerCase().includes(needle),
      )
    : commands;

  const groups: { label: string; items: Command[] }[] = [];
  for (const command of filtered) {
    const group = groups.find((item) => item.label === command.group);
    if (group) group.items.push(command);
    else groups.push({ label: command.group, items: [command] });
  }

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open]);

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(filtered.length - 1, 0)));
  }, [filtered.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(current + 1, Math.max(filtered.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      filtered[active]?.run();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onKeyDown={onKeyDown}
        className="overflow-hidden p-0 [&>button]:hidden"
      >
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search className="size-4 shrink-0 text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Поиск и действия"
            aria-label="Поиск и действия"
            className="h-12 w-full bg-transparent text-sm text-text outline-none placeholder:text-faint"
          />
        </div>

        <div ref={listRef} className="max-h-80 overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted">Ничего не найдено</div>
          ) : (
            groups.map((group) => (
              <div key={group.label} className="pb-1">
                <div className="px-3 py-2 text-[10px] uppercase tracking-[0.14em] text-faint">
                  {group.label}
                </div>
                {group.items.map((command) => {
                  const index = filtered.indexOf(command);
                  const Icon = command.icon;
                  return (
                    <button
                      key={`${command.group}:${command.label}`}
                      type="button"
                      data-index={index}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => command.run()}
                      className={cn(
                        "mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none transition-colors",
                        index === active
                          ? "bg-accent/12 text-accent"
                          : "text-text hover:bg-surface-2/70",
                      )}
                    >
                      {Icon ? <Icon className="size-4 shrink-0" /> : null}
                      <span className="truncate">{command.label}</span>
                      {command.hint ? (
                        <span className="ml-auto rounded border border-border px-1.5 py-0.5 text-[10px] text-faint">
                          {command.hint}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[10px] text-faint">
          <span className="rounded border border-border px-1.5 py-0.5">↑↓</span>
          навигация
          <span className="rounded border border-border px-1.5 py-0.5">↵</span>
          выбрать
          <span className="rounded border border-border px-1.5 py-0.5">esc</span>
          закрыть
        </div>
      </DialogContent>
    </Dialog>
  );
}
