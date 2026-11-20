import { describe, expect, it } from "vitest";

import {
  validateClientsDoc,
  validateSettingsDoc,
  validateTasksDoc,
  type Client,
  type Settings,
} from "../shared/schemas.ts";

const validSettings = {
  local_target: { root: "TARGET_LOCAL_ROOT" },
  keep_defaults: { daily: 7, weekly: 4, monthly: 12 },
};

const sshClient: Client = {
  type: "ssh",
  host: "h",
  port: 22,
  user: "u",
  ssh_key: "~/.ssh/key",
};

function settings(): Settings {
  return validateSettingsDoc(validSettings).value!;
}

describe("validateSettingsDoc", () => {
  it("принимает минимальный файл и проставляет значения по умолчанию", () => {
    const result = validateSettingsDoc(validSettings);
    expect(result.issues).toEqual([]);
    expect(result.value).toMatchObject({
      max_parallel: 1,
      max_delete: 200,
      retry_minutes: 60,
      max_attempts: 3,
      stale_grace_hours: 12,
      keep_defaults: { daily: 7, weekly: 4, monthly: 12, quarterly: 8 },
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
    });
  });

  it("пустой документ даёт ошибку обязательного поля", () => {
    const result = validateSettingsDoc({});
    expect(result.value).toBeUndefined();
    expect(result.issues).toContainEqual({ path: "local_target", message: "обязательное поле" });
  });

  it("пустая строка даёт «не может быть пустым»", () => {
    const result = validateSettingsDoc({
      ...validSettings,
      local_target: { root: "" },
    });
    expect(result.issues).toContainEqual({
      path: "local_target.root",
      message: "не может быть пустым",
    });
  });

  it("превышение порта даёт «максимум»", () => {
    const result = validateSettingsDoc({ ...validSettings, web: { port: 70000 } });
    expect(result.issues).toContainEqual({ path: "web.port", message: "максимум 65535" });
  });

  it("неизвестное поле даёт список полей", () => {
    const result = validateSettingsDoc({ ...validSettings, unknown: 1 });
    expect(result.issues[0].message).toBe("неизвестные поля: unknown");
  });

  it("неверный тип даёт «ожидается»", () => {
    const result = validateSettingsDoc({ ...validSettings, max_parallel: "два" });
    expect(result.issues).toContainEqual({ path: "max_parallel", message: "ожидается number" });
  });

  it("chat_id из числа приводится к строке", () => {
    const result = validateSettingsDoc({
      ...validSettings,
      telegram: { token_env: "TG", chat_id: 123 },
    });
    expect(result.value?.telegram?.chat_id).toBe("123");
  });
});

describe("validateClientsDoc", () => {
  it("принимает ssh и s3 клиентов", () => {
    const result = validateClientsDoc({
      clients: {
        site1: { type: "ssh", host: "h", user: "u", ssh_key: "~/k" },
        cloud: { type: "s3", endpoint: "https://s3", region: "ru-1" },
      },
    });
    expect(result.issues).toEqual([]);
    expect(result.value?.site1).toMatchObject({ type: "ssh", port: 22 });
  });

  it("клиент s3 не принимает bucket и ключи — они в задаче", () => {
    const result = validateClientsDoc({
      clients: {
        cloud: { type: "s3", endpoint: "https://s3", bucket: "b", access_key_env: "A" },
      },
    });
    expect(result.issues).toContainEqual({
      path: "clients.cloud",
      message: "неизвестные поля: bucket, access_key_env",
    });
  });

  it("имя клиента только из латиницы, цифр, - и _", () => {
    const result = validateClientsDoc({ clients: { "site 1": sshClient } });
    expect(result.issues).toContainEqual({
      path: "clients.site 1",
      message: "только латиница, цифры, - и _",
    });
  });

  it("пробельный ключ не проходит проверку пути", () => {
    const result = validateClientsDoc({
      clients: { site1: { ...sshClient, ssh_key: "   " } },
    });
    expect(result.issues).toContainEqual({
      path: "clients.site1.ssh_key",
      message: "укажите путь к ключу",
    });
  });

  it("неизвестный тип клиента отклоняется", () => {
    const result = validateClientsDoc({ clients: { x: { type: "ftp" } } });
    expect(result.value).toBeUndefined();
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe("validateTasksDoc", () => {
  const clients = { site1: sshClient };

  it("принимает корректную задачу с расписанием", () => {
    const result = validateTasksDoc(
      {
        tasks: [
          {
            name: "site1-files",
            type: "files",
            client: "site1",
            path: "/srv",
            local: { daily: { at: "03:30" } },
          },
        ],
      },
      settings(),
      clients,
    );
    expect(result.issues).toEqual([]);
    expect(result.value?.[0]).toMatchObject({ enabled: true, exclude: [] });
  });

  it("тип задачи ограничен списком значений", () => {
    const result = validateTasksDoc(
      { tasks: [{ name: "a", type: "ftp", client: "site1" }] },
      settings(),
      clients,
    );
    expect(result.issues).toContainEqual({
      path: "tasks.0.type",
      message: "допустимые значения: files, mysql, postgres, s3",
    });
  });

  it("пустое имя задачи даёт «не может быть пустым»", () => {
    const result = validateTasksDoc(
      { tasks: [{ name: "", type: "files", client: "site1" }] },
      settings(),
      clients,
    );
    expect(result.issues).toContainEqual({ path: "tasks.0.name", message: "не может быть пустым" });
  });

  it("повторяющееся имя задачи отклоняется", () => {
    const task = { name: "a", type: "files", client: "site1", path: "/x" };
    const result = validateTasksDoc({ tasks: [task, task] }, settings(), clients);
    expect(result.issues).toContainEqual({ path: "tasks.1.name", message: "имя повторяется" });
  });

  it("для type=postgres нужен блок postgres, он валидируется как mysql", () => {
    const base = { name: "blog-db", type: "postgres", client: "site1", local: { daily: {} } };
    expect(
      validateTasksDoc({ tasks: [base] }, settings(), clients).issues,
    ).toContainEqual({ path: "tasks.0.postgres", message: "для type=postgres нужен блок postgres" });

    const ok = validateTasksDoc(
      {
        tasks: [
          {
            ...base,
            postgres: { user: "blog", database: "blog", password_env: "BLOG_PWD" },
            exclude: ["sessions", "public.logs"],
          },
        ],
      },
      settings(),
      clients,
    );
    expect(ok.issues).toEqual([]);
    expect(ok.value?.[0].postgres).toMatchObject({ host: "localhost", database: "blog" });
  });

  it("exclude для mysql принимает таблицы, но не пути", () => {
    const mysql = { host: "localhost", user: "u", database: "shop", password_env: "P" };
    const result = validateTasksDoc(
      {
        tasks: [
          {
            name: "shop-db",
            type: "mysql",
            client: "site1",
            mysql,
            exclude: ["sessions", "other.logs", "node_modules/"],
            local: { daily: { at: "03:30" } },
          },
        ],
      },
      settings(),
      clients,
    );
    expect(result.issues).toEqual([
      { path: "tasks.0.exclude.2", message: "таблица: имя или база.таблица" },
    ]);
  });

  it("неизвестный клиент отклоняется", () => {
    const result = validateTasksDoc(
      { tasks: [{ name: "a", type: "files", client: "ghost", path: "/x" }] },
      settings(),
      clients,
    );
    expect(result.issues.map((issue) => issue.path)).toContain("tasks.0.client");
  });

  it("для type=s3 нужен блок source с bucket и ключами", () => {
    const s3Clients: Record<string, Client> = {
      cloud: { type: "s3", endpoint: "https://s3" },
    };
    const base = { name: "cloud-files", type: "s3", client: "cloud", local: { daily: {} } };
    expect(validateTasksDoc({ tasks: [base] }, settings(), s3Clients).issues).toContainEqual({
      path: "tasks.0.source",
      message: "для type=s3 нужен блок source",
    });

    const ok = validateTasksDoc(
      {
        tasks: [
          {
            ...base,
            source: { bucket: "blog", access_key_env: "BLOG_KEY", secret_key_env: "BLOG_SECRET" },
          },
        ],
      },
      settings(),
      s3Clients,
    );
    expect(ok.issues).toEqual([]);
    expect(ok.value?.[0].source).toMatchObject({ bucket: "blog" });
  });

  it("блок source не допускается у файлов и баз", () => {
    const result = validateTasksDoc(
      {
        tasks: [
          {
            name: "site1-files",
            type: "files",
            client: "site1",
            path: "/srv",
            source: { bucket: "b", access_key_env: "A", secret_key_env: "S" },
            local: { daily: {} },
          },
        ],
      },
      settings(),
      clients,
    );
    expect(result.issues).toContainEqual({
      path: "tasks.0.source",
      message: "блок source только для type=s3",
    });
  });
});
