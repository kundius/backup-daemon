import { Link } from "react-router-dom";

import { cn } from "@/lib/utils";
import { statusMeta } from "@/lib/format";

export function StatusBadge({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const meta = statusMeta(status);
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", meta.color, className)}>
      <span
        className={cn(
          "size-1.5 rounded-full",
          meta.dot,
          status === "running" && "pulse-dot",
        )}
      />
      {meta.label}
    </span>
  );
}

export function TaskLink({
  project,
  name,
  className,
}: {
  project: string;
  name: string;
  className?: string;
}) {
  return (
    <Link
      to={`/tasks/${encodeURIComponent(project)}/${encodeURIComponent(name)}`}
      className={cn("font-medium transition-colors hover:text-accent", className)}
    >
      {name}
    </Link>
  );
}
