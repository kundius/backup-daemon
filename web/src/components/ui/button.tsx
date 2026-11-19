import * as React from "react";
import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium transition-all duration-150 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg [&_svg]:size-4 [&_svg]:shrink-0 active:scale-[0.98]",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-fg shadow-sm hover:opacity-90",
        secondary: "glass-soft text-text hover:bg-surface-2",
        ghost: "text-muted hover:bg-surface-2/70 hover:text-text",
        outline: "border border-border bg-transparent text-text hover:bg-surface-2/60",
        danger:
          "border border-danger/25 bg-danger/12 text-danger hover:bg-danger/20",
      },
      size: {
        default: "h-9 px-4",
        sm: "h-8 px-3 text-xs",
        lg: "h-11 px-6",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends ButtonPrimitive.Props,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLElement, ButtonProps>(
  ({ className, variant, size, asChild = false, children, ...props }, ref) => {
    const child = asChild
      ? (React.Children.only(children) as React.ReactElement)
      : undefined;

    return (
      <ButtonPrimitive
        ref={ref}
        render={child}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        {asChild ? undefined : children}
      </ButtonPrimitive>
    );
  },
);
Button.displayName = "Button";

export { buttonVariants };
