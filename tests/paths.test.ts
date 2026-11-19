import { describe, expect, it } from "vitest";

import { mirrorRoot, taskRoot } from "../src/engine/paths.ts";

describe("раскладка снимков по клиентам", () => {
  it("кладёт задачу в каталог клиента", () => {
    expect(
      taskRoot("/mnt/hdd", {
        client: "u12345",
        name: "site1-ru-db",
      }),
    ).toBe("/mnt/hdd/u12345/site1-ru-db");
  });

  it("разделяет одинаковые имена задач разных клиентов", () => {
    const one = taskRoot("/mnt/hdd", { client: "alpha", name: "site-files" });
    const two = taskRoot("/mnt/hdd", { client: "beta", name: "site-files" });
    expect(one).not.toBe(two);
  });

  it("кладёт зеркало внутрь каталога задачи", () => {
    expect(
      mirrorRoot("/mnt/hdd", { client: "legacy-cloud", name: "legacy-media" }),
    ).toBe("/mnt/hdd/legacy-cloud/legacy-media/mirror");
  });
});
