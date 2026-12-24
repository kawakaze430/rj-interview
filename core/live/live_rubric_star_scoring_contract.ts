import { DomainError } from "../shared/production_kernel";

export const LIVE_RUBRIC_SCHEMA_VERSION = 1 as const;

export function validateRubricSchemaVersion(body: unknown): void {
  if (body === null || typeof body !== "object" || !Object.hasOwn(body, "schemaVersion")) {
    // Legacy clients omit the field; the body still has to pass the v1 schema.
    return;
  }

  if ((body as { schemaVersion: unknown }).schemaVersion !== LIVE_RUBRIC_SCHEMA_VERSION) {
    throw new DomainError(
      "UNSUPPORTED_SCHEMA_VERSION",
      "Rubric requests must use schemaVersion 1.",
      400,
      { supportedVersions: [LIVE_RUBRIC_SCHEMA_VERSION] },
    );
  }
}
