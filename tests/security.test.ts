import { describe, expect, it } from "vitest";

import { csrfToken, hostAllowed, originAllowed } from "../src/api/security.ts";

describe("hostAllowed", () => {
  it("пропускает только localhost", () => {
    expect(hostAllowed("127.0.0.1:8787")).toBe(true);
    expect(hostAllowed("localhost:5173")).toBe(true);
    expect(hostAllowed("LOCALHOST")).toBe(true);
    expect(hostAllowed("[::1]:8787")).toBe(true);
  });

  it("отклоняет чужие и подставные хосты", () => {
    expect(hostAllowed(undefined)).toBe(false);
    expect(hostAllowed("")).toBe(false);
    expect(hostAllowed("evil.com")).toBe(false);
    expect(hostAllowed("127.0.0.1.evil.com")).toBe(false);
    expect(hostAllowed("192.168.1.10:8787")).toBe(false);
  });
});

describe("originAllowed", () => {
  it("разрешает свой порт и порт разработки Vite", () => {
    expect(originAllowed("http://127.0.0.1:8787", 8787)).toBe(true);
    expect(originAllowed("http://localhost:8787", 8787)).toBe(true);
    expect(originAllowed("http://127.0.0.1:5173", 8787)).toBe(true);
  });

  it("отклоняет чужой origin, другой порт и https", () => {
    expect(originAllowed("https://evil.com", 8787)).toBe(false);
    expect(originAllowed("http://127.0.0.1:9999", 8787)).toBe(false);
    expect(originAllowed("https://127.0.0.1:8787", 8787)).toBe(false);
  });
});

describe("csrfToken", () => {
  it("случайный hex-токен длиной 48 символов", () => {
    expect(csrfToken).toMatch(/^[0-9a-f]{48}$/);
  });
});
