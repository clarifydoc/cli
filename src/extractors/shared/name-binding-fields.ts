import type { CallInfo, DeclarationSpan } from "../../types/analysis.js";

/** What `CallExtractionHooks.declaredAt` answers. */
export type NameBinding = DeclarationSpan | "outside" | null | undefined;

/** That answer as the fields of a call. */
export function nameBindingFields(at: NameBinding): Pick<CallInfo, "declaredAt" | "boundOutside"> {
  return at === "outside" ? { boundOutside: true } : at ? { declaredAt: at } : {};
}
