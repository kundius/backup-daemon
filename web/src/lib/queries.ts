import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Client, Task } from "@shared/schemas";
import { api } from "./api";
import { toast } from "sonner";

export function useStatus() {
  return useQuery({
    queryKey: ["status"],
    queryFn: api.status,
    refetchInterval: 2000,
  });
}

export function useTasks() {
  return useQuery({ queryKey: ["tasks"], queryFn: api.tasks, refetchInterval: 5000 });
}

export function useClients() {
  return useQuery({ queryKey: ["clients"], queryFn: api.clients, refetchInterval: 5000 });
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: api.settings, refetchInterval: 30000 });
}

export function useTask(name: string) {
  return useQuery({
    queryKey: ["task", name],
    queryFn: () => api.task(name),
    refetchInterval: 5000,
    enabled: Boolean(name),
  });
}

export function useLogs(params: { task?: string; level?: string; lines?: number }) {
  return useQuery({
    queryKey: ["logs", params],
    queryFn: () => api.logs(params),
    refetchInterval: 3000,
  });
}

export function useDocs() {
  return useQuery({ queryKey: ["docs"], queryFn: api.docs, staleTime: 60000 });
}

export function useDoc(name: string | null) {
  return useQuery({
    queryKey: ["doc", name],
    queryFn: () => api.doc(name!),
    enabled: Boolean(name),
    staleTime: 60000,
  });
}

export function useRun() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.run,
    onSuccess: (data) => {
      toast.success("Поставлено в очередь", {
        description: data.queued.join(", "),
      });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
    onError: (error) => toast.error("Не удалось запустить", { description: String(error) }),
  });
}

export function useReload() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.reload,
    onSuccess: (data) => {
      if (data.ok) toast.success("Конфиг перечитан");
      else toast.error("Ошибка конфига", { description: data.error?.message });
      void client.invalidateQueries();
    },
  });
}

export function useSaveTasks() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ tasks, revision }: { tasks: Task[]; revision: string }) =>
      api.saveTasks(tasks, revision),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["tasks"] });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

export function useSaveClients() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      clients,
      revision,
    }: {
      clients: Record<string, Client>;
      revision: string;
    }) => api.saveClients(clients, revision),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["clients"] });
      void client.invalidateQueries({ queryKey: ["tasks"] });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

export function useCheckClient() {
  return useMutation({ mutationFn: api.checkClient });
}
