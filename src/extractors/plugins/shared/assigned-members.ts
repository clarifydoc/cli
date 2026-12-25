/**
 * `ClassInfo.assignedMembers`: members the file's statements give a class beside its declaration
 * (`Warmup.draw = KitTraining.draw`, `setattr(Warmup, "draw", …)`). A plugin reads the statements of its language; the
 * helpers here keep what the linker can ask about.
 */
import type { ClassInfo } from "../../../types/analysis.js";

/** Stands for every member: a statement hands the class itself on, or takes over all that another type has. */
export const ANY_MEMBER = "*";

/** The members given to each class, by class name. */
export class GivenMembers {
  private readonly byClass = new Map<string, Set<string>>();

  add(className: string, member: string): void {
    let members = this.byClass.get(className);
    if (!members) this.byClass.set(className, (members = new Set()));
    members.add(member);
  }

  /**
   * States them on `classes`. Only a name another class of the file declares counts: nothing else can be taken for the
   * member the statement gives.
   */
  state(classes: readonly ClassInfo[]): void {
    if (this.byClass.size === 0) return;
    const declarers = new Map<string, Set<string>>();
    for (const c of classes) for (const m of c.methods) (declarers.get(m.name) ?? declarers.set(m.name, new Set()).get(m.name)!).add(c.name);
    for (const c of classes) {
      const others = (name: string): boolean => {
        const by = declarers.get(name);
        return by !== undefined && (by.size > 1 || !by.has(c.name));
      };
      const members = [...(this.byClass.get(c.name) ?? [])].filter((name) => name === ANY_MEMBER || others(name)).sort();
      if (members.length > 0) c.assignedMembers = members.includes(ANY_MEMBER) ? [ANY_MEMBER] : members;
    }
  }
}
