import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  BookOpen,
  LayoutDashboard,
  ListChecks,
  Moon,
  Plus,
  RefreshCw,
  ScrollText,
  Server,
  Settings,
  Sun,
} from "lucide-react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { useReload, useRun, useStatus } from "@/lib/queries";
import { useTheme } from "@/lib/theme";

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

  useEffect(() => {
    if (!open) return;
  }, [open]);

  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Поиск и действия" />
      <CommandList>
        <CommandEmpty>Ничего не найдено</CommandEmpty>
        <CommandGroup heading="Действия">
          <CommandItem
            onSelect={() => {
              run.mutate({});
              onOpenChange(false);
            }}
          >
            <ListChecks /> Запустить все задачи
          </CommandItem>
          <CommandItem
            onSelect={() => {
              reload.mutate();
              onOpenChange(false);
            }}
          >
            <RefreshCw /> Перечитать конфиг
          </CommandItem>
          <CommandItem onSelect={() => go("/tasks/new")}>
            <Plus /> Добавить задачу
          </CommandItem>
          <CommandItem
            onSelect={() => {
              toggle();
              onOpenChange(false);
            }}
          >
            {resolved === "dark" ? <Sun /> : <Moon />} Переключить тему
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Перейти">
          <CommandItem onSelect={() => go("/")}>
            <LayoutDashboard /> Дашборд
          </CommandItem>
          <CommandItem onSelect={() => go("/tasks")}>
            <ListChecks /> Задачи
          </CommandItem>
          <CommandItem onSelect={() => go("/clients")}>
            <Server /> Клиенты
          </CommandItem>
          <CommandItem onSelect={() => go("/logs")}>
            <ScrollText /> Логи
          </CommandItem>
          <CommandItem onSelect={() => go("/docs")}>
            <BookOpen /> Документация
          </CommandItem>
          <CommandItem onSelect={() => go("/settings")}>
            <Settings /> Настройки
          </CommandItem>
        </CommandGroup>
        {data?.tasks?.length ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Задачи">
              {data.tasks.map((task) => (
                <CommandItem
                  key={task.name}
                  value={task.name}
                  onSelect={() => go(`/tasks/${encodeURIComponent(task.name)}`)}
                >
                  {task.name}
                  <CommandShortcut>{task.client}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
      <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[10px] text-faint">
        <span className="rounded border border-border px-1.5 py-0.5">↑↓</span>
        навигация
        <span className="rounded border border-border px-1.5 py-0.5">↵</span>
        выбрать
        <span className="rounded border border-border px-1.5 py-0.5">esc</span>
        закрыть
      </div>
    </CommandDialog>
  );
}
