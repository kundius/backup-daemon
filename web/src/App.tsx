import { Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "@/components/AppShell";
import { EmptyState } from "@/components/PageHeader";
import { Dashboard } from "@/pages/Dashboard";
import { ClientsPage } from "@/pages/Clients";
import { DocsPage } from "@/pages/Docs";
import { LogsPage } from "@/pages/Logs";
import { SettingsPage } from "@/pages/Settings";
import { TaskDetailPage } from "@/pages/TaskDetail";
import { TaskEditorPage } from "@/pages/TaskEditor";
import { TasksPage } from "@/pages/Tasks";

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Dashboard />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route path="tasks/new" element={<TaskEditorPage />} />
        <Route path="tasks/:name" element={<TaskDetailPage />} />
        <Route path="tasks/:name/edit" element={<TaskEditorPage />} />
        <Route path="clients" element={<ClientsPage />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="docs" element={<DocsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route
          path="*"
          element={
            <EmptyState
              title="Страница не найдена"
              description="Проверьте адрес или вернитесь на дашборд."
            />
          }
        />
      </Route>
      <Route path="/index.html" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
