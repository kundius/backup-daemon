import { X } from "lucide-react";

import { Button } from "@/components/ui/button";

type Props = {
  /** Слот под фильтры домена: поиск, селекты — свой набор у каждой страницы. */
  filters: React.ReactNode;
  isFiltered: boolean;
  onReset: () => void;
};

/** Тулбар списка: ряд фильтров и сброс, когда что-то выбрано. */
export function ListFilters({ filters, isFiltered, onReset }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {filters}
      {isFiltered ? (
        <Button variant="ghost" onClick={onReset}>
          Сбросить
          <X />
        </Button>
      ) : null}
    </div>
  );
}
