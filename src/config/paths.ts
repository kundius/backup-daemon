import path from "node:path";

import type { Settings } from "../../shared/schemas.ts";
import { resolvePath, stateDirOf } from "./load.ts";
import { secret } from "./secrets.ts";

export function pathsOf(settings: Settings) {
  const localRoot = resolvePath(secret(settings.local_target.root));
  return {
    localRoot,
    tmpDir: settings.tmp_dir
      ? resolvePath(secret(settings.tmp_dir))
      : path.join(localRoot, ".tmp"),
    stateDir: stateDirOf(settings),
  };
}
