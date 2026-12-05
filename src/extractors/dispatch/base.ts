import type { FileAnalysis, SymbolLink, Language } from "../../types/analysis.js";
import type { MemberLookup } from "../../core/member-lookup.js";

/**
 * A project-level resolver for *dispatch indirection* — call patterns where the
 * caller and the code that runs have no direct, name-resolvable call edge
 * because a mediator / command bus sits between them (e.g. MediatR
 * `ISender.Send(new XQuery())` → `IRequestHandler<XQuery>.Handle`). The generic
 * symbol linker can't see across that boundary, so each language plugin that has
 * such a pattern contributes the synthetic `caller → handler` links here.
 *
 * Mirrors the entity `reconcileProject` design: core invokes every resolver
 * generically (see `resolveProjectDispatch`) and never names a framework itself.
 */
export interface DispatchRun {
  /** The value `build` made for `key` earlier in this run, else build and keep it: work several resolvers share. */
  memo<T>(key: object, build: () => T): T;
  /**
   * The symbol linker's member lookup and overload fit (`MemberLookup`): a resolver that names a class and a member by
   * string asks which declaration that is, and which overload a call of N arguments means, never walking bases itself.
   * Absent in a run built without a linker or a way to make one (a test calling a resolver directly).
   */
  readonly members?: MemberLookup;
}

/** A run's memo, for a caller that has no framework run (a test calling a resolver directly). */
export function newDispatchRun(members?: MemberLookup | (() => MemberLookup)): DispatchRun {
  const values = new Map<object, unknown>();
  let lookup = typeof members === "function" ? undefined : members;
  return {
    get members(): MemberLookup | undefined {
      if (!lookup && typeof members === "function") lookup = members();
      return lookup;
    },
    memo<T>(key: object, build: () => T): T {
      if (values.has(key)) return values.get(key) as T;
      const v = build();
      values.set(key, v);
      return v;
    },
  };
}

export interface DispatchResolver {
  /**
   * Stable identifier, used as the `dispatch:<id>` strategy tag on every link
   * this resolver emits. It is what makes a synthetic link attributable to the
   * framework rule that invented it — before this existed, the only per-resolver
   * identity was the class object or its `priority`, neither of which survives
   * into the artifact. Lower-case, hyphenated, and stable across releases:
   * changing one silently rewrites provenance in every committed fixture.
   */
  readonly id: string;

  /** Languages this resolver applies to; core pre-filters analyses to these. */
  readonly languages: Language[];

  /**
   * Run order across ALL resolvers (lower runs first). Observable: synthetic
   * links are appended in resolver order, so the order must be stable
   * regardless of which plugin meta carries the resolver.
   */
  readonly priority: number;

  /**
   * Inspect the (already per-file analyzed) project and return extra symbol
   * links bridging dispatch sites to their handlers. Must be side-effect free.
   */
  resolve(analyses: FileAnalysis[], run?: DispatchRun): SymbolLink[];
}
