import type { FileAnalysis } from "../types/analysis.js";
import { buildInterfaceImplMap } from "./symbol-linker.js";
import { typeParameterCount } from "./twin-classes.js";

/** One interface definition of the project and the classes implementing it. */
export interface InterfaceRow {
  interfaceName: string;
  interfaceFile: string;
  /** How many type parameters it declares: `IStore` and `IStore<T>` of one file are two rows. */
  typeParameters: number;
  methods: Array<{ name: string; line: number }>;
  /** `methods` holds one row per name. */
  impls: Array<{ className: string; classFile: string; methods: Array<{ name: string; line: number }> }>;
}

/**
 * The project's interfaces with what implements them, as plain data for a step that works on finished links (LSP).
 * It takes each analysis as it stands: the linker's own map is built with more (its import resolver, the supertypes
 * other packages declare) and may name another set of classes, so the two do not stand in for each other.
 */
export function interfaceTable(analyses: FileAnalysis[]): InterfaceRow[] {
  return [...buildInterfaceImplMap(analyses).values()].map((i) => ({
    interfaceName: i.interfaceName,
    interfaceFile: i.interfaceFile,
    typeParameters: i.declaration ? typeParameterCount(i.declaration) : 0,
    methods: i.methods.map(({ name, line }) => ({ name, line })),
    impls: i.impls.map(({ className, classFile, methods }) => ({ className, classFile, methods: [...methods].map(([name, { line }]) => ({ name, line })) })),
  }));
}
