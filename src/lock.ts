import fs from "node:fs";
import path from "node:path";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireLock(file: string): () => void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const attempt = (): (() => void) => {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const raw = fs.readFileSync(file, "utf8").trim();
      const pid = Number(raw);
      if (pid && alive(pid)) {
        throw new Error(
          `уже запущен другой экземпляр (pid ${pid}). Остановите его или удалите ${file}`,
          { cause: error },
        );
      }
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
    }
    return () => fs.rmSync(file, { force: true });
  };
  return attempt();
}
