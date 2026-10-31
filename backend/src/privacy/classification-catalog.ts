/** Technical exposure classes for policy authoring; not legal determinations. */
export const DATA_CLASSIFICATION_CATALOG = [
  { key: "PUBLIC", description: "Approved for unrestricted disclosure.", fieldExamples: ["public catalog content"] },
  { key: "INTERNAL", description: "Operational information intended for service use.", fieldExamples: ["organization settings", "backend service metadata"] },
  { key: "PERSONAL", description: "Information that can identify or contact a person.", fieldExamples: ["user.email", "user.displayName"] },
  { key: "SENSITIVE_PERSONAL", description: "Personal or security telemetry requiring stricter handling.", fieldExamples: ["user.phoneNumber", "audit event client address"] },
  { key: "CREDENTIAL", description: "Authentication secrets, password verifiers or token material.", fieldExamples: ["password hashes", "refresh-token hashes", "API-key hashes"] },
  { key: "PAYMENT", description: "Payment account and transaction metadata.", fieldExamples: ["provider customer identifiers", "payment method metadata"] },
] as const;
export type DataClassification = (typeof DATA_CLASSIFICATION_CATALOG)[number]["key"];
export const DATA_CLASSIFICATION_KEYS = DATA_CLASSIFICATION_CATALOG.map((item) => item.key);
export function isDataClassification(value: string): value is DataClassification {
  return DATA_CLASSIFICATION_KEYS.includes(value as DataClassification);
}
