import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";

import { cn } from "@/lib/utils";

export const DropdownMenu = MenuPrimitive.Root;

type TriggerProps = MenuPrimitive.Trigger.Props & { asChild?: boolean };

/** Триггер меню; `asChild` переносит разметку на дочерний элемент. */
export function DropdownMenuTrigger({ asChild, children, ...props }: TriggerProps) {
  const child = asChild
    ? (React.Children.only(children) as React.ReactElement)
    : undefined;

  return (
    <MenuPrimitive.Trigger render={child} {...props}>
      {asChild ? undefined : children}
    </MenuPrimitive.Trigger>
  );
}

type ContentProps = MenuPrimitive.Popup.Props &
  Pick<
    MenuPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >;

export function DropdownMenuContent({
  className,
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 6,
  ...props
}: ContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className="isolate z-50"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          className={cn(
            "z-50 min-w-40 overflow-hidden rounded-xl border border-border bg-surface-3 p-1 text-text shadow-xl backdrop-blur-2xl",
            className,
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export const DropdownMenuItem = React.forwardRef<
  HTMLElement,
  MenuPrimitive.Item.Props
>(({ className, ...props }, ref) => (
  <MenuPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none transition-colors data-highlighted:bg-surface-2 data-disabled:pointer-events-none data-disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = "DropdownMenuItem";

export function DropdownMenuSeparator({
  className,
  ...props
}: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      className={cn("my-1 h-px bg-border", className)}
      {...props}
    />
  );
}
