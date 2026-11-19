import { Search, X } from "lucide-react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Доступное имя: у поля нет видимой подписи. */
  label?: string;
  className?: string;
};

/** Текстовый фильтр списка: всегда видимый инпут в ряду фильтров. */
export function SearchFilter({
  value,
  onChange,
  placeholder,
  label = "Поиск",
  className,
}: Props) {
  return (
    <div className={cn("relative w-64", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
      <Input
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="pl-9 pr-9"
      />
      {value.length > 0 ? (
        <button
          type="button"
          aria-label="Очистить поиск"
          onClick={() => onChange("")}
          className="absolute right-2 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-full text-faint transition-colors hover:bg-surface-2/70 hover:text-text"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
