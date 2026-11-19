import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { FilterOption } from "@/lib/task-filters";
import { cn } from "@/lib/utils";

type Props = {
  /** Доступное имя селекта: видимой подписи у фильтра нет. */
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  /** Пункт «без фильтра»; его значение — пустая строка. */
  allLabel?: string;
  className?: string;
};

/** Служебное значение пункта «все»: Radix не принимает пустую строку как value. */
const ALL_VALUE = "__all__";

/** Одиночный селект-фильтр списка: «все» + набор опций. */
export function SelectFilter({
  label,
  value,
  options,
  onChange,
  allLabel = "Все",
  className,
}: Props) {
  const items: FilterOption[] = [{ value: ALL_VALUE, label: allLabel }, ...options];

  return (
    <Select
      items={items}
      value={value === "" ? ALL_VALUE : value}
      onValueChange={(next) => onChange(!next || next === ALL_VALUE ? "" : next)}
    >
      <SelectTrigger aria-label={label} className={cn("w-48", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
