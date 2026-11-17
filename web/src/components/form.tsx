import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function Field({
  label,
  error,
  hint,
  children,
  className,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted">
        {label}
      </div>
      {children}
      {error ? (
        <div className="text-xs text-danger">{error}</div>
      ) : hint ? (
        <div className="text-xs text-faint">{hint}</div>
      ) : null}
    </div>
  );
}

export function ErrorList({ issues }: { issues: Array<{ path: string; message: string }> }) {
  if (!issues.length) return null;
  return (
    <ul className="space-y-1 rounded-xl border border-danger/25 bg-danger/8 p-3 text-xs text-danger">
      {issues.map((issue, index) => (
        <li key={`${issue.path}-${index}`}>
          {issue.path ? <span className="font-mono text-[11px] opacity-80">{issue.path}: </span> : null}
          {issue.message}
        </li>
      ))}
    </ul>
  );
}
