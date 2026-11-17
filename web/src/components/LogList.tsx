import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

const LEVEL_STYLE: Record<string, string> = {
  info: "text-muted",
  warn: "text-warning",
  error: "text-danger",
};

const LEVEL_LABEL: Record<string, string> = {
  info: "INFO",
  warn: "WARN",
  error: "ERR",
};

export function LogList({
  entries,
  autoScroll = true,
  className,
}: {
  entries: Array<{ line: string; level: string }>;
  autoScroll?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!autoScroll || paused || !ref.current) return;
    ref.current.scrollTop = ref.current.scrollHeight;
  }, [entries, autoScroll, paused]);

  return (
    <div
      ref={ref}
      onScroll={(event) => {
        const element = event.currentTarget;
        const atBottom =
          element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        setPaused(!atBottom);
      }}
      className={cn(
        "max-h-[520px] overflow-y-auto rounded-[14px] border border-border bg-black/15 p-3 font-mono text-[12px] leading-relaxed",
        className,
      )}
    >
      {entries.length === 0 ? (
        <div className="py-6 text-center text-sm text-faint">Записей нет</div>
      ) : (
        entries.map((entry, index) => <LogLine key={index} entry={entry} />)
      )}
    </div>
  );
}

function LogLine({ entry }: { entry: { line: string; level: string } }) {
  const match = /^(\S+) (INFO|WARN|ERROR) (.*)$/.exec(entry.line);
  if (!match) {
    return <div className="whitespace-pre-wrap text-muted">{entry.line}</div>;
  }
  const [, timestamp, level, message] = match;
  const time = new Date(timestamp).toLocaleTimeString("ru-RU");
  return (
    <div className="flex gap-2 whitespace-pre-wrap py-0.5">
      <span className="shrink-0 text-faint">{time}</span>
      <span className={cn("w-8 shrink-0", LEVEL_STYLE[entry.level])}>
        {LEVEL_LABEL[entry.level]}
      </span>
      <span className="min-w-0 flex-1 text-text/90">{message}</span>
    </div>
  );
}


