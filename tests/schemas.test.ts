import { describe, expect, it } from "vitest";

import {
  validateProjectsDoc,
  validateSettingsDoc,
  type Settings,
  type Source,
} from "../shared/schemas.ts";

const validSettings = {
  local_target: { root: "TARGET_LOCAL_ROOT" },
  keep_defaults: { daily: 7, weekly: 4, monthly: 12 },
  s3_target: {
    endpoint_env: "TARGET_ENDPOINT",
    bucket_env: "TARGET_BUCKET",
    access_key_env: "TARGET_KEY",
    secret_key_env: "TARGET_SECRET",
  },
};

const sshSource: Source = {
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
      retention_defaults: { last: 0, hours: 0, days: 7, weeks: 4, months: 12, quarters: 8 },
      web: { enabled: true, host: "127.0.0.1", port: 8787 },
    });
  });

  it("частичный retention_defaults дополняется значениями по умолчанию", () => {
    const result = validateSettingsDoc({
      ...validSettings,
      retention_defaults: { days: 14 },
    });
    expect(result.value?.retention_defaults).toEqual({
      last: 0,
      hours: 0,
      days: 14,
      weeks: 4,
      months: 12,
      quarters: 8,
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

describe("validateProjectsDoc", () => {
  const ssh = { ...sshSource };
  const s3 = {
    type: "s3",
    endpoint: "https://s3",
    bucket: "blog",
    access_key_env: "BLOG_KEY",
    secret_key_env: "BLOG_SECRET",
  } as const;

  function doc(tasks: unknown[], sources: Record<string, unknown> = { vps: ssh }) {
    return { projects: { site1: { sources, tasks } } };
  }

  it("принимает ssh и s3 источники и задачи", () => {
    const result = validateProjectsDoc(
      doc(
        [
          { name: "files", type: "files", source: "vps", path: "/srv", local: { every: "1d" } },
          { name: "s3", type: "s3", source: "cloud", local: { every: "1d" } },
        ],
        { vps: ssh, cloud: s3 },
      ),
      settings(),
    );
    expect(result.issues).toEqual([]);
    expect(result.value?.site1?.sources.vps).toMatchObject({ type: "ssh", port: 22 });
    expect(result.value?.site1?.tasks[0]).toMatchObject({
      project: "site1",
      enabled: true,
      exclude: [],
    });
  });

  it("неизвестные поля источника отклоняются", () => {
    const result = validateProjectsDoc(
      doc([], { cloud: { ...s3, prefix: "x" } }),
      settings(),
    );
    expect(result.issues).toContainEqual({
      path: "projects.site1.sources.cloud",
      message: "неизвестные поля: prefix",
    });
  });

  it("SSH-источник принимает пароль вместо ключа", () => {
    const result = validateProjectsDoc(
      doc([], {
        vps: {
          type: "ssh",
          host: "h",
          port: 22,
          user: "u",
          password_env: "SSH_PWD",
        },
      }),
      settings(),
    );
    expect(result.issues).toEqual([]);
    expect(result.value?.site1?.sources.vps).toMatchObject({
      password_env: "SSH_PWD",
    });
    expect(result.value?.site1?.sources.vps).not.toHaveProperty("ssh_key");
  });

  it("SSH-источнику нужен ровно один способ входа", () => {
    const none = validateProjectsDoc(
      doc([], { vps: { type: "ssh", host: "h", user: "u" } }),
      settings(),
    );
    expect(none.issues).toContainEqual({
      path: "projects.site1.sources.vps.ssh_key",
      message: "укажите ssh_key или password_env",
    });

    const both = validateProjectsDoc(
      doc([], { vps: { ...ssh, password_env: "SSH_PWD" } }),
      settings(),
    );
    expect(both.issues).toContainEqual({
      path: "projects.site1.sources.vps.password_env",
      message: "укажите что-то одно: ssh_key или password_env",
    });
  });

  it("имя проекта и источника — латиница, цифры, - и _", () => {
    const badProject = validateProjectsDoc(
      { projects: { "site 1": { sources: {}, tasks: [] } } },
      settings(),
    );
    expect(badProject.issues).toContainEqual({
      path: "projects.site 1",
      message: "только латиница, цифры, - и _",
    });

    const badSource = validateProjectsDoc(
      doc([], { "vps 1": ssh }),
      settings(),
    );
    expect(badSource.issues).toContainEqual({
      path: "projects.site1.sources.vps 1",
      message: "имя источника: только латиница, цифры, - и _",
    });
  });

  it("пустое имя задачи даёт «не может быть пустым»", () => {
    const result = validateProjectsDoc(
      doc([{ name: "", type: "files", source: "vps" }]),
      settings(),
    );
    expect(result.issues).toContainEqual({
      path: "projects.site1.tasks.0.name",
      message: "не может быть пустым",
    });
  });

  it("повторяющееся имя задачи в проекте отклоняется", () => {
    const task = { name: "files", type: "files", source: "vps", path: "/x" };
    const result = validateProjectsDoc(doc([task, task]), settings());
    expect(result.issues).toContainEqual({
      path: "projects.site1.tasks.1.name",
      message: "имя повторяется",
    });
  });

  it("одинаковые имена задач в разных проектах допустимы", () => {
    const result = validateProjectsDoc(
      {
        projects: {
          a: {
            sources: { vps: ssh },
            tasks: [{ name: "files", type: "files", source: "vps", path: "/x", local: { every: "1d" } }],
          },
          b: {
            sources: { vps: ssh },
            tasks: [{ name: "files", type: "files", source: "vps", path: "/y", local: { every: "1d" } }],
          },
        },
      },
      settings(),
    );
    expect(result.issues).toEqual([]);
  });

  it("тип задачи ограничен списком значений", () => {
    const result = validateProjectsDoc(
      doc([{ name: "a", type: "ftp", source: "vps" }]),
      settings(),
    );
    expect(result.issues).toContainEqual({
      path: "projects.site1.tasks.0.type",
      message: "допустимые значения: files, mysql, postgres, s3",
    });
  });

  it("для type=postgres нужен блок postgres, он валидируется как mysql", () => {
    const base = { name: "db", type: "postgres", source: "vps", local: { every: "1d" } };
    expect(validateProjectsDoc(doc([base]), settings()).issues).toContainEqual({
      path: "projects.site1.tasks.0.postgres",
      message: "для type=postgres нужен блок postgres",
    });

    const ok = validateProjectsDoc(
      {
        ...doc([
          {
            ...base,
            postgres: { user: "blog", database: "blog", password_env: "BLOG_PWD" },
            exclude: ["sessions", "public.logs"],
          },
        ]),
      },
      settings(),
    );
    expect(ok.issues).toEqual([]);
    expect(ok.value?.site1?.tasks[0].postgres).toMatchObject({
      host: "localhost",
      database: "blog",
    });
  });

  it("exclude для mysql принимает таблицы, но не пути", () => {
    const mysql = { host: "localhost", user: "u", database: "shop", password_env: "P" };
    const result = validateProjectsDoc(
      doc([
        {
          name: "db",
          type: "mysql",
          source: "vps",
          mysql,
          exclude: ["sessions", "other.logs", "node_modules/"],
          local: { every: "1d" },
        },
      ]),
      settings(),
    );
    expect(result.issues).toEqual([
      { path: "projects.site1.tasks.0.exclude.2", message: "таблица: имя или база.таблица" },
    ]);
  });

  it("неизвестный источник отклоняется", () => {
    const result = validateProjectsDoc(
      doc([{ name: "a", type: "files", source: "ghost", path: "/x" }]),
      settings(),
    );
    expect(result.issues.map((issue) => issue.path)).toContain(
      "projects.site1.tasks.0.source",
    );
  });

  it("для type=s3 нужен источник типа s3", () => {
    const result = validateProjectsDoc(
      doc([{ name: "cloud", type: "s3", source: "vps", local: { every: "1d" } }]),
      settings(),
    );
    expect(result.issues).toContainEqual({
      path: "projects.site1.tasks.0.source",
      message: "для type=s3 нужен источник типа s3",
    });
  });

  it("принимает новый формат стороны и подставляет retention", () => {
    const result = validateProjectsDoc(
      doc([
        {
          name: "files",
          type: "files",
          source: "vps",
          path: "/srv",
          local: { every: "6h", at: "00:00" },
          s3: { every: "1w", at: "sun 04:00", retention: { weeks: 4 } },
        },
      ]),
      settings(),
    );
    expect(result.issues).toEqual([]);
    expect(result.value?.site1?.tasks[0].local).toMatchObject({
      every: "6h",
      retention: { days: 7, quarters: 8 },
    });
    expect(result.value?.site1?.tasks[0].s3?.retention).toMatchObject({
      weeks: 4,
      months: 0,
    });
  });

  it("старый формат частот превращается в одну ленту", () => {
    const result = validateProjectsDoc(
      doc([
        {
          name: "files",
          type: "files",
          source: "vps",
          path: "/srv",
          local: { daily: { keep: 5 }, monthly: { at: "1 04:00", keep: 3 } },
        },
      ]),
      settings(),
    );
    expect(result.issues).toEqual([]);
    expect(result.value?.site1?.tasks[0].local).toMatchObject({
      every: "1d",
      at: "03:00",
      retention: { days: 5, months: 3, quarters: 0 },
    });
  });

  it("неверная частота отклоняется", () => {
    const result = validateProjectsDoc(
      doc([
        {
          name: "files",
          type: "files",
          source: "vps",
          path: "/srv",
          local: { every: "2d" },
        },
      ]),
      settings(),
    );
    expect(result.issues.map((issue) => issue.path)).toContain(
      "projects.site1.tasks.0.local.every",
    );
  });
});
