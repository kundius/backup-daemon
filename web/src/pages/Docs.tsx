import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDoc, useDocs } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function DocsPage() {
  const docs = useDocs();
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    if (!selected && docs.data?.docs.length) setSelected(docs.data.docs[0].name);
  }, [docs.data, selected]);

  const doc = useDoc(selected);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Документация"
        subtitle="Справочник по конфигам и настройке серверов. Файлы лежат в docs/."
      />

      <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <Card className="h-fit p-2">
          <nav className="flex flex-col gap-0.5">
            {docs.data?.docs.map((item) => (
              <button
                key={item.name}
                type="button"
                onClick={() => setSelected(item.name)}
                className={cn(
                  "rounded-xl px-3 py-2 text-left text-sm transition-colors",
                  selected === item.name
                    ? "bg-surface-2 text-text"
                    : "text-muted hover:bg-surface-2/60 hover:text-text",
                )}
              >
                {item.title}
              </button>
            ))}
            {docs.data?.docs.length === 0 ? (
              <div className="px-3 py-4 text-sm text-faint">Документов нет</div>
            ) : null}
          </nav>
        </Card>

        <Card className="min-w-0 p-6 md:p-8">
          {doc.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-8 w-1/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-48" />
            </div>
          ) : doc.data ? (
            <div className="docs max-w-3xl">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.data}</ReactMarkdown>
            </div>
          ) : (
            <div className="text-sm text-faint">Выберите документ</div>
          )}
        </Card>
      </div>
    </div>
  );
}
