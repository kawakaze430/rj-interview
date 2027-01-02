export const MOCK_COACH_SCHEMA_VERSION = 1;

/** Omitting the version keeps older clients on v1; explicit values are not coerced. */
export function isSupportedMockCoachRequest(input: unknown): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return true;
  return !Object.hasOwn(input, "schemaVersion") ||
    (input as { schemaVersion?: unknown }).schemaVersion === MOCK_COACH_SCHEMA_VERSION;
}
