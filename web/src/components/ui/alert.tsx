import * as React from "react";
import { AlertTriangle, Info } from "lucide-react";

import { cn } from "@/lib/utils";

export function Alert({
  className,
  variant = "default",
  children,
}: {
  className?: string;
  variant?: "default" | "danger";
  children: React.ReactNode;
}) {
  const Icon = variant === "danger" ? AlertTriangle : Info;
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-[14px] border px-4 py-3 text-sm",
        variant === "danger"
          ? "border-danger/25 bg-danger/10 text-danger"
          : "border-border bg-surface-2/70 text-muted",
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
