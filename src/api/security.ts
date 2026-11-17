import { randomBytes } from "node:crypto";

export const csrfToken = randomBytes(24).toString("hex");

export function hostAllowed(host: string | undefined): boolean {
  if (!host) return false;
  const hostname = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1)
    : host.split(":")[0];
  return ["127.0.0.1", "localhost", "[::1]"].includes(hostname.toLowerCase());
}

export function originAllowed(origin: string, port: number): boolean {
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
  ]);
  return allowed.has(origin);
}
