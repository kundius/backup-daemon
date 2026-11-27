import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Source, Task } from "@shared/schemas";
import { api } from "./api";
import { toast } from "sonner";

export function useStatus() {
  return useQuery({
    queryKey: ["status"],
    queryFn: api.status,
    refetchInterval: 2000,
  });
}

export function useProjects() {
  return useQuery({
    queryKey: ["projects"],
    queryFn: api.projects,
    refetchInterval: 5000,
  });
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: api.settings, refetchInterval: 30000 });
}

export function useTask(project: string, name: string) {
  return useQuery({
    queryKey: ["task", project, name],
    queryFn: () => api.task(project, name),
    refetchInterval: 5000,
    enabled: Boolean(project && name),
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

export function useSaveProjects() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      projects,
      revision,
      secrets,
      secretsRevision,
    }: {
      projects: Record<string, { sources: Record<string, Source>; tasks: Task[] }>;
      revision: string;
      secrets?: Record<string, string>;
      secretsRevision?: string;
    }) => api.saveProjects(projects, revision, secrets, secretsRevision),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["projects"] });
      void client.invalidateQueries({ queryKey: ["status"] });
      void client.invalidateQueries({ queryKey: ["secrets"] });
      void client.invalidateQueries({ queryKey: ["task"] });
    },
  });
}

export function useCheckSource() {
  return useMutation({
    mutationFn: ({ project, source }: { project: string; source: string }) =>
      api.checkSource(project, source),
  });
}

export function useSecrets() {
  return useQuery({
    queryKey: ["secrets"],
    queryFn: api.secrets,
    refetchInterval: 5000,
  });
}

export function useSshKeys() {
  return useQuery({
    queryKey: ["keys"],
    queryFn: api.keys,
    staleTime: 30000,
  });
}

export function useCreateSshKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { name?: string; client?: string }) => api.createKey(input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["keys"] });
    },
  });
}

export function useSetSecret() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      name,
      value,
      revision,
    }: {
      name: string;
      value: string;
      revision?: string;
    }) => api.setSecret(name, value, revision),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["secrets"] });
      void client.invalidateQueries({ queryKey: ["status"] });
      void client.invalidateQueries({ queryKey: ["settings"] });
    },
  });
}

export function useDeleteSecret() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.deleteSecret(name),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["secrets"] });
    },
  });
}

export function useCleanupSecrets() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.cleanupSecrets,
    onSuccess: (data) => {
      toast.success(
        data.removed.length
          ? `Удалено: ${data.removed.join(", ")}`
          : "Неиспользуемых секретов нет",
      );
      void client.invalidateQueries({ queryKey: ["secrets"] });
    },
  });
}
