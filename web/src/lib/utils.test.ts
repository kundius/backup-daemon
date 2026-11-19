import { describe, expect, it } from "vitest";

import { cn } from "./utils";

describe("cn", () => {
  it("объединяет классы и отбрасывает ложные значения", () => {
    const off: boolean = false;
    expect(cn("a", off && "b", undefined, "c")).toBe("a c");
  });

  it("конфликтующие утилиты Tailwind — побеждает последняя", () => {
    expect(cn("p-2 text-sm", "p-4")).toBe("text-sm p-4");
  });
});
