import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown } from "lucide-react";

import type { RunRecord } from "@/lib/api";
import { formatRelative, statusMeta } from "@/lib/format";
import { cn } from "@/lib/utils";

export function RecentEvents({ runs }: { runs: RunRecord[] }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? runs : runs.slice(0, 6);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
          Последние события
        </div>
        <Link to="/logs" className="text-xs text-muted transition-colors hover:text-accent">
          Все логи
        </Link>
      </div>

      <div className="mt-3 flex-1 divide-y divide-border">
        {runs.length === 0 ? (
          <div className="py-8 text-center text-sm text-faint">Событий пока нет</div>
        ) : (
          visible.map((run, index) => {
            const meta = statusMeta(run.result === "ok" ? "done" : "error");
            const [project, task, side] = run.key.split("/");
            return (
              <div key={`${run.key}-${run.finishedAt}-${index}`} className="flex items-center gap-3 py-2.5 text-sm">
                <span className={cn("size-1.5 shrink-0 rounded-full", meta.dot)} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{task}</div>
                  <div className="text-xs text-faint">
                    {project} · {side === "local" ? "HDD" : "S3"}
                  </div>
                </div>
                <div className="shrink-0 text-xs text-muted">
                  {formatRelative(run.finishedAt)}
                </div>
              </div>
            );
          })
        )}
      </div>

      {runs.length > 6 ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-2 inline-flex items-center gap-1 text-xs text-muted transition-colors hover:text-accent"
        >
          <ChevronDown className={cn("size-3.5 transition-transform", expanded && "rotate-180")} />
          {expanded ? "Свернуть" : `Ещё ${runs.length - 6}`}
        </button>
      ) : null}
    </div>
  );
}
