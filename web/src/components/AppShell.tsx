import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  BookOpen,
  ChevronsLeft,
  LayoutDashboard,
  ListChecks,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  Sun,
} from "lucide-react";

import { CommandPalette } from "@/components/CommandPalette";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatRelative, plural } from "@/lib/format";
import { useReload, useStatus } from "@/lib/queries";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const NAV = [
  {
    label: "Обзор",
    items: [
      { to: "/", title: "Дашборд", icon: LayoutDashboard, end: true },
      { to: "/tasks", title: "Задачи", icon: ListChecks },
    ],
  },
  {
    label: "Управление",
    items: [
      { to: "/clients", title: "Клиенты", icon: Server },
      { to: "/logs", title: "Логи", icon: ScrollText },
    ],
  },
  {
    label: "Система",
    items: [
      { to: "/docs", title: "Документация", icon: BookOpen },
      { to: "/settings", title: "Настройки", icon: Settings },
    ],
  },
];

export function AppShell() {
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("backup-sidebar") === "collapsed",
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { data } = useStatus();
  const reload = useReload();
  const { resolved, toggle } = useTheme();

  useEffect(() => {
    localStorage.setItem("backup-sidebar", collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const attention = new Set(
    (data?.jobs ?? [])
      .filter((job) => job.status === "given_up" || (job.lastError && job.status !== "done"))
      .map((job) => job.key),
  ).size;

  return (
    <div className="min-h-screen">
      <div className="ambient">
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <div className="orb orb-3" />
      </div>
      <div className="noise" />

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />

      <div className="mx-auto flex max-w-[1500px] gap-4 p-3 md:p-5">
        <aside
          className={cn(
            "glass sticky top-5 hidden h-[calc(100vh-2.5rem)] shrink-0 flex-col rounded-[20px] p-3 transition-[width] duration-200 md:flex",
            collapsed ? "w-[68px]" : "w-[248px]",
          )}
        >
          <div className={cn("flex items-center gap-2 px-1", collapsed && "justify-center")}>
            <div className="grid size-8 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">
              <Activity className="size-4" />
            </div>
            {!collapsed ? (
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">Бекапы</div>
                <div className="truncate text-[11px] text-faint">панель управления</div>
              </div>
            ) : null}
          </div>

          <nav className="mt-6 flex flex-1 flex-col gap-5 overflow-y-auto">
            {NAV.map((section) => (
              <div key={section.label}>
                {!collapsed ? (
                  <div className="mb-1.5 px-2 text-[10px] uppercase tracking-[0.16em] text-faint">
                    {section.label}
                  </div>
                ) : null}
                <div className="flex flex-col gap-0.5">
                  {section.items.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) =>
                        cn(
                          "group flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm transition-colors",
                          isActive
                            ? "bg-surface-2 text-text shadow-sm"
                            : "text-muted hover:bg-surface-2/60 hover:text-text",
                          collapsed && "justify-center px-0",
                        )
                      }
                    >
                      <item.icon className="size-4 shrink-0" />
                      {!collapsed ? <span className="flex-1 truncate">{item.title}</span> : null}
                      {!collapsed && item.to === "/tasks" && attention > 0 ? (
                        <span className="rounded-full bg-danger/15 px-1.5 py-0.5 text-[10px] text-danger">
                          {attention}
                        </span>
                      ) : null}
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
          </nav>

          <div className="mt-3">
            {!collapsed ? (
              <div className="rounded-[14px] border border-border bg-surface-2/50 p-3">
                <div className="flex items-center gap-2 text-xs">
                  <span className="pulse-dot size-1.5 rounded-full bg-success" />
                  <span className="font-medium">Демон работает</span>
                </div>
                <div className="mt-1.5 space-y-0.5 text-[11px] text-faint">
                  <div>
                    запущен {data ? formatRelative(data.daemon.startedAt) : "—"}
                  </div>
                  <div>
                    бекап {data?.lastBackup ? formatRelative(data.lastBackup) : "ещё не было"}
                  </div>
                  <div className="font-mono">v{data?.daemon.version ?? "—"}</div>
                </div>
              </div>
            ) : null}
            <button
              type="button"
              onClick={() => setCollapsed((value) => !value)}
              className={cn(
                "mt-2 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs text-faint transition-colors hover:bg-surface-2/60 hover:text-text",
                collapsed && "justify-center px-0",
              )}
            >
              {collapsed ? <PanelLeft className="size-4" /> : <ChevronsLeft className="size-4" />}
              {!collapsed ? "Свернуть" : null}
            </button>
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          <div className="glass sticky top-3 z-30 flex items-center gap-2 rounded-[16px] p-2 md:top-5">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-border bg-[var(--input-bg)] px-3 text-sm text-faint transition-colors hover:border-border-strong md:max-w-md"
            >
              <Search className="size-4 shrink-0" />
              <span className="truncate">Поиск и действия</span>
              <span className="ml-auto hidden rounded border border-border px-1.5 py-0.5 text-[10px] sm:block">
                ⌘K
              </span>
            </button>

            <div className="ml-auto flex items-center gap-1">
              <div className="mr-1 hidden text-right text-[11px] leading-tight text-faint xl:block">
                <div>последний бекап</div>
                <div className="text-muted">
                  {data?.lastBackup ? formatRelative(data.lastBackup) : "—"}
                </div>
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => reload.mutate()}
                    disabled={reload.isPending}
                  >
                    <RefreshCw className={cn(reload.isPending && "animate-spin")} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Перечитать конфиг</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" onClick={toggle}>
                    {resolved === "dark" ? <Sun /> : <Moon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Сменить тему</TooltipContent>
              </Tooltip>
              <Button asChild size="sm" className="ml-1">
                <NavLink to="/tasks/new">
                  <Plus />
                  <span className="hidden sm:inline">Задача</span>
                </NavLink>
              </Button>
            </div>
          </div>

          {data && attention > 0 ? (
            <div className="mt-3 text-xs text-faint">
              {attention} {plural(attention, "задача требует", "задачи требуют", "задач требуют")}{" "}
              внимания
            </div>
          ) : null}

          <div className="mt-4 pb-10">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
