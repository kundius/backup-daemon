import * as React from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

import { cn } from "@/lib/utils";

type TriggerProps = TooltipPrimitive.Trigger.Props & { asChild?: boolean };

export function TooltipProvider({
  delay = 0,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider delay={delay} {...props} />;
}

export const Tooltip = TooltipPrimitive.Root;

/** Триггер тултипа; `asChild` переносит разметку на дочерний элемент. */
export function TooltipTrigger({ asChild, children, ...props }: TriggerProps) {
  const child = asChild
    ? (React.Children.only(children) as React.ReactElement)
    : undefined;

  return (
    <TooltipPrimitive.Trigger render={child} {...props}>
      {asChild ? undefined : children}
    </TooltipPrimitive.Trigger>
  );
}

type ContentProps = TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >;

export function TooltipContent({
  className,
  side = "top",
  sideOffset = 6,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: ContentProps) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        className="isolate z-50"
      >
        <TooltipPrimitive.Popup
          className={cn(
            "z-50 max-w-xs rounded-lg border border-border bg-surface-3 px-2.5 py-1.5 text-xs text-text shadow-xl backdrop-blur-xl",
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}
