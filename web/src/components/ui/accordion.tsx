import * as React from "react";
import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

type AccordionValue = string | string[];

export type AccordionProps = Omit<
  AccordionPrimitive.Root.Props,
  "multiple" | "value" | "defaultValue"
> & {
  type?: "single" | "multiple";
  value?: AccordionValue;
  defaultValue?: AccordionValue;
};

const toArray = (value?: AccordionValue) =>
  value === undefined ? undefined : Array.isArray(value) ? value : [value];

export function Accordion({
  type = "single",
  value,
  defaultValue,
  ...props
}: AccordionProps) {
  return (
    <AccordionPrimitive.Root
      multiple={type === "multiple"}
      value={toArray(value)}
      defaultValue={toArray(defaultValue)}
      {...props}
    />
  );
}

export const AccordionItem = React.forwardRef<
  HTMLDivElement,
  AccordionPrimitive.Item.Props
>(({ className, ...props }, ref) => (
  <AccordionPrimitive.Item
    ref={ref}
    className={cn("border-b border-border last:border-0", className)}
    {...props}
  />
));
AccordionItem.displayName = "AccordionItem";

export const AccordionTrigger = React.forwardRef<
  HTMLButtonElement,
  AccordionPrimitive.Trigger.Props
>(({ className, children, ...props }, ref) => (
  <AccordionPrimitive.Header className="flex">
    <AccordionPrimitive.Trigger
      ref={ref}
      className={cn(
        "group flex flex-1 items-center justify-between gap-3 py-3 text-left text-sm transition-colors hover:text-text focus:outline-none [&[data-panel-open]>svg]:rotate-180",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDown className="size-4 shrink-0 text-faint transition-transform duration-200" />
    </AccordionPrimitive.Trigger>
  </AccordionPrimitive.Header>
));
AccordionTrigger.displayName = "AccordionTrigger";

export const AccordionContent = React.forwardRef<
  HTMLDivElement,
  AccordionPrimitive.Panel.Props
>(({ className, children, ...props }, ref) => (
  <AccordionPrimitive.Panel ref={ref} className="overflow-hidden" {...props}>
    <div className={cn("pb-3", className)}>{children}</div>
  </AccordionPrimitive.Panel>
));
AccordionContent.displayName = "AccordionContent";
