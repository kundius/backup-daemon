import type { S3Target } from "../../shared/schemas.ts";
import { hasSecret, secret } from "./secrets.ts";

export function resolveS3Target(target: S3Target) {
  return {
    endpoint: secret(target.endpoint_env),
    bucket: secret(target.bucket_env),
    region:
      target.region_env && hasSecret(target.region_env)
        ? secret(target.region_env)
        : undefined,
    provider: target.provider,
    access_key_env: target.access_key_env,
    secret_key_env: target.secret_key_env,
  };
}
