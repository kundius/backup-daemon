import { Check, CirclePlus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { FilterOption } from "@/lib/task-filters";
import { cn } from "@/lib/utils";

type Props = {
  title: string;
  options: FilterOption[];
  value: string[];
  onChange: (value: string[]) => void;
};

/** Фасет списка: мультивыбор значений в выпадающем меню. */
export function FacetedFilter({ title, options, value, onChange }: Props) {
  const selected = options.filter((option) => value.includes(option.value));

  const toggle = (optionValue: string) => {
    onChange(
      value.includes(optionValue)
        ? value.filter((item) => item !== optionValue)
        : [...value, optionValue],
    );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="rounded-xl border-dashed bg-surface-3 hover:bg-surface-2"
        >
          <CirclePlus />
          {title}
          {selected.length > 0 ? (
            <>
              <span className="mx-1 h-4 w-px bg-border" />
              <Badge
                variant="accent"
                className="rounded-sm border-accent/40 bg-accent/20 px-1 font-normal lg:hidden"
              >
                {selected.length}
              </Badge>
              <div className="hidden gap-1 lg:flex">
                {selected.length > 2 ? (
                  <Badge
                    variant="accent"
                    className="rounded-sm border-accent/40 bg-accent/20 px-1 font-normal"
                  >
                    {selected.length} выбрано
                  </Badge>
                ) : (
                  selected.map((option) => (
                    <Badge
                      key={option.value}
                      variant="accent"
                      className="rounded-sm border-accent/40 bg-accent/20 px-1 font-normal"
                    >
                      {option.label}
                    </Badge>
                  ))
                )}
              </div>
            </>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        {options.map((option) => {
          const checked = value.includes(option.value);
          return (
            <DropdownMenuItem
              key={option.value}
              closeOnClick={false}
              onClick={() => toggle(option.value)}
            >
              <span
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  checked ? "border-accent bg-accent text-primary-fg" : "border-border",
                )}
              >
                {checked ? <Check className="size-3" /> : null}
              </span>
              {option.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
