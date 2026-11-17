import { Toaster as Sonner } from "sonner";

import { useTheme } from "@/lib/theme";

export function Toaster() {
  const { resolved } = useTheme();
  return (
    <Sonner
      theme={resolved}
      position="bottom-right"
      toastOptions={{
        className: "glass !bg-surface-3 !text-text !border-border !rounded-xl",
      }}
    />
  );
}
