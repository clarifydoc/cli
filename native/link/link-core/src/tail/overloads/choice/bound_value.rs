//! What a value is, and what binds it (`src/core/value-binding.ts`). A language says of a call what its object and its
//! arguments are as values, and of a declaration what it binds; here the two are only compared.

use crate::Told;
use link_api::{AliasHolds, AliasedValue};
use model::{Model, PropertyInfo, PropertyInfoReaches, ValueBinding};

/// What a value is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Value {
    /// One with a name that may be changed (`m`).
    Changeable,
    /// One with a name that is only read (`c`).
    ReadOnly,
    /// One with a name, and nobody says which of the two (`l`).
    Named,
    /// One that is only there for the call, or that is given away (`r`).
    Temporary,
}

/// What a call says of a value, before the declarations are asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mark {
    Value(Value),
    /// A member that another file declares: `M` of an object that may be changed, `C` of one that is only read.
    Elsewhere {
        of_read_only: bool,
    },
}

impl Mark {
    /// The mark that the character stands for. None where nothing is said.
    pub(super) fn of(mark: u8) -> Option<Mark> {
        Some(match mark {
            b'm' => Mark::Value(Value::Changeable),
            b'c' => Mark::Value(Value::ReadOnly),
            b'l' => Mark::Value(Value::Named),
            b'r' => Mark::Value(Value::Temporary),
            b'M' => Mark::Elsewhere { of_read_only: false },
            b'C' => Mark::Elsewhere { of_read_only: true },
            _ => return None,
        })
    }
}

/// What an alias holds through the aliases that it names, the outermost first. Whether a pointer or a reference is constant
/// itself says nothing of what it reaches. None where one of them does not say, and for a pointer to a pointer.
// port: src/core/value-binding.ts#aliasedThrough@5c795e988882
pub(super) fn aliased_through(steps: &[Option<AliasedValue>]) -> Option<AliasedValue> {
    let mut inner = AliasedValue { held: AliasHolds::Value, readonly: false };
    for step in steps.iter().rev() {
        let step = (*step)?;
        if inner.held == AliasHolds::Value {
            inner = AliasedValue { held: step.held, readonly: step.readonly || inner.readonly };
        } else if step.held == AliasHolds::Pointer {
            return None;
        }
    }
    Some(inner)
}

/// What the value is once the declarations have been asked. `field` is the member that the name is, `alias` what the alias
/// holds that the name is declared with (unsaid where it is declared with none). `as_object`: a member is called on it,
/// through a pointer or not.
// port: src/core/value-binding.ts#settleValue@b3faa9d25a5e
pub(super) fn settle_value(model: &Model, mark: Mark, field: Option<&PropertyInfo>, alias: Told<AliasedValue>, as_object: bool) -> Option<Value> {
    let is_pointer = |field: &PropertyInfo| field.pointer(model).is_some();
    let read_only_if = |readonly| Some(if readonly { Value::ReadOnly } else { Value::Changeable });
    if mark == Mark::Value(Value::Temporary) {
        // What is given away is none where its declaration says that it is only read.
        let stays = alias.known().is_some_and(|alias| alias.readonly && alias.held != AliasHolds::Pointer);
        return (!stays && !field.is_some_and(|field| field.is_readonly && !is_pointer(field))).then_some(Value::Temporary);
    }
    if mark == Mark::Value(Value::Named) || alias == Told::Nothing {
        return Some(Value::Named);
    }
    // A member that nobody declares is no value that anything is known of.
    let own = match mark {
        Mark::Value(value) => Some(value),
        Mark::Elsewhere { .. } => None,
    };
    if let Told::Is(alias) = alias {
        match alias.held {
            AliasHolds::Pointer => {
                return match field {
                    None => own.filter(|_| !as_object),
                    Some(_) if as_object => read_only_if(alias.readonly),
                    Some(_) => None,
                }
            }
            AliasHolds::Reference => return read_only_if(alias.readonly),
            AliasHolds::Value if alias.readonly && (as_object || !field.is_some_and(is_pointer)) => return Some(Value::ReadOnly),
            AliasHolds::Value => {}
        }
    }
    let Some(field) = field else { return own };
    let reaches = field.reaches(model);
    if let Some(reaches) = reaches.filter(|_| as_object) {
        return read_only_if(reaches == PropertyInfoReaches::Readonly);
    }
    if field.is_readonly && !is_pointer(field) {
        return Some(Value::ReadOnly);
    }
    let of_read_only = mark == Mark::Elsewhere { of_read_only: true };
    // The member itself is passed: nobody says whether a pointer is constant, nor whether a read-only object holds it so.
    if is_pointer(field) || of_read_only && reaches.is_some() {
        return None;
    }
    read_only_if(of_read_only)
}

/// A place where an overload binds a value: the object that it is called on, or an argument.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct BoundValue {
    pub value: Option<Value>,
    pub binding: Option<ValueBinding>,
}

/// How well the value is bound: 0 where it cannot be. None where nobody says.
// port: src/core/value-binding.ts#bindingRank@213e570df991
pub(super) fn binding_rank(BoundValue { value, binding }: BoundValue) -> Option<u8> {
    use ValueBinding::{Any, Named, Readonly, Temporary, TemporaryReadonly, Unqualified};
    let binding = binding.filter(|binding| *binding != Any)?;
    let for_temporary = matches!(binding, Temporary | TemporaryReadonly);
    match value? {
        Value::Temporary => Some(match binding {
            Named => 0,
            Readonly => 1,
            TemporaryReadonly => 2,
            _ => 3,
        }),
        Value::Changeable if for_temporary => Some(0),
        Value::Changeable => Some(if binding == Readonly { 1 } else { 2 }),
        Value::ReadOnly if binding == Unqualified => None,
        Value::ReadOnly => Some(u8::from(binding == Readonly)),
        Value::Named => for_temporary.then_some(0),
    }
}

/// Whether the one overload binds the values better than the other, which is alike but for that: nowhere worse and somewhere
/// better. Where both bind a value alike, or one takes no object, nothing is compared.
// port: src/core/value-binding.ts#bindsBetter@3fecb612a055
pub(super) fn binds_better(one: &[BoundValue], other: &[BoundValue]) -> bool {
    let mut better = false;
    for (own, their) in one.iter().zip(other) {
        if own.binding == their.binding || [own, their].iter().any(|at| at.binding == Some(ValueBinding::Any)) {
            continue;
        }
        match binding_rank(*own).zip(binding_rank(*their)) {
            Some((own, their)) if own >= their => better |= own > their,
            _ => return false,
        }
    }
    better
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};
    use ValueBinding::{Any, Changeable, Named, Readonly, Temporary, TemporaryReadonly, Unqualified};

    fn at(value: impl Into<Option<Value>>, binding: impl Into<Option<ValueBinding>>) -> BoundValue {
        BoundValue { value: value.into(), binding: binding.into() }
    }

    #[test]
    fn a_value_is_ranked_by_what_binds_it() {
        let ranks = |value: Option<Value>| {
            [Some(Named), Some(Readonly), Some(Temporary), Some(TemporaryReadonly), Some(Changeable), Some(Unqualified), Some(Any), None]
                .map(|binding| binding_rank(at(value, binding)))
        };
        assert_eq!(ranks(Some(Value::Changeable)), [Some(2), Some(1), Some(0), Some(0), Some(2), Some(2), None, None]);
        assert_eq!(ranks(Some(Value::ReadOnly)), [Some(0), Some(1), Some(0), Some(0), Some(0), None, None, None]);
        assert_eq!(ranks(Some(Value::Temporary)), [Some(0), Some(1), Some(3), Some(2), Some(3), Some(3), None, None]);
        assert_eq!(ranks(Some(Value::Named)), [None, None, Some(0), Some(0), None, None, None, None]);
        assert_eq!(ranks(None), [None; 8]);
    }

    #[test]
    fn a_better_overload_is_worse_nowhere() {
        let (changed, given) = (Value::Changeable, Value::Temporary);
        assert!(binds_better(&[at(changed, Named)], &[at(changed, Readonly)]));
        assert!(!binds_better(&[at(changed, Readonly)], &[at(changed, Named)]));
        assert!(!binds_better(&[at(changed, Named), at(changed, Readonly)], &[at(changed, Readonly), at(changed, Named)]));
        assert!(!binds_better(&[at(changed, Named)], &[at(changed, Named)]));
        // A value that would decide and that nobody states.
        assert!(!binds_better(&[at(given, Temporary), at(None, Named)], &[at(given, Readonly), at(None, Readonly)]));
        assert!(binds_better(&[at(given, Temporary), at(None, Readonly)], &[at(given, Readonly), at(None, Readonly)]));
        assert!(!binds_better(&[at(changed, Changeable)], &[at(changed, None)]));
        // One that takes no object is compared by its arguments.
        assert!(binds_better(&[at(Value::ReadOnly, Any), at(changed, Named)], &[at(Value::ReadOnly, Readonly), at(changed, Readonly)]));
        assert!(!binds_better(&[at(changed, Changeable)], &[at(changed, Any)]));
    }

    fn holds(held: AliasHolds, readonly: bool) -> AliasedValue {
        AliasedValue { held, readonly }
    }

    #[test]
    fn aliases_hold_together_what_they_say() {
        use AliasHolds::{Pointer, Reference, Value};
        let through = |steps: &[(AliasHolds, bool)]| aliased_through(&steps.iter().map(|(held, readonly)| Some(holds(*held, *readonly))).collect::<Vec<_>>());
        assert_eq!(through(&[(Value, false), (Value, true)]), Some(holds(Value, true)));
        assert_eq!(through(&[(Reference, false), (Value, true)]), Some(holds(Reference, true)));
        assert_eq!(through(&[(Pointer, true), (Value, false)]), Some(holds(Pointer, true)));
        assert_eq!(through(&[(Value, true), (Pointer, false)]), Some(holds(Pointer, false)));
        assert_eq!(through(&[(Reference, true), (Reference, false)]), Some(holds(Reference, false)));
        assert_eq!(through(&[(Pointer, false), (Pointer, false)]), None);
        assert_eq!(aliased_through(&[Some(holds(Value, false)), None]), None);
    }

    /// The fields `plain`, `fixed`, `pointer`, `keeper` (a pointer to what is only read) and `kit` (one to what may be changed).
    const CLUB: &str = r#""classes":[{"name":"Club","kind":"class","methods":[],"properties":[
        {"name":"plain"},{"name":"fixed","isReadonly":true},{"name":"pointer","pointer":true},
        {"name":"keeper","pointer":true,"reaches":"readonly"},{"name":"kit","pointer":true,"reaches":"mutable"}]}]"#;

    #[test]
    fn a_value_is_what_its_declaration_says() {
        use AliasHolds::{Pointer, Reference};
        with_run(Given { files: &[("club.go", CLUB)], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let class = &cx.run.files()[0].classes.of(model)[0];
            let settled = |mark: char, field: &str, alias, as_object| {
                let field = class.properties.of(model).iter().find(|own| cx.run.text(own.name) == field);
                settle_value(model, Mark::of(mark as u8).unwrap(), field, alias, as_object)
            };
            let [changed, read, named, given] = [Value::Changeable, Value::ReadOnly, Value::Named, Value::Temporary].map(Some);
            let of = |held, readonly| Told::Is(holds(held, readonly));
            let rows = [
                (given, 'r', "", Told::Unsaid, false),
                (None, 'r', "", of(Reference, true), false),
                (given, 'r', "", of(Pointer, true), false),
                (None, 'r', "fixed", Told::Unsaid, false),
                (named, 'l', "", of(Reference, true), false),
                (named, 'm', "", Told::Nothing, false),
                (changed, 'm', "", of(Pointer, true), false),
                (None, 'm', "", of(Pointer, true), true),
                (read, 'M', "plain", of(Pointer, true), true),
                (changed, 'M', "plain", of(Pointer, false), true),
                (None, 'M', "plain", of(Pointer, true), false),
                (read, 'm', "", of(Reference, true), false),
                (changed, 'c', "", of(Reference, false), false),
                (read, 'm', "", of(AliasHolds::Value, true), false),
                (None, 'M', "pointer", of(AliasHolds::Value, true), false),
                (read, 'M', "pointer", of(AliasHolds::Value, true), true),
                (changed, 'm', "", of(AliasHolds::Value, false), false),
                (read, 'c', "", Told::Unsaid, false),
                (None, 'M', "", Told::Unsaid, false),
                (read, 'M', "keeper", Told::Unsaid, true),
                (changed, 'C', "kit", Told::Unsaid, true),
                (read, 'M', "fixed", Told::Unsaid, false),
                (None, 'M', "pointer", Told::Unsaid, false),
                (None, 'C', "kit", Told::Unsaid, false),
                (read, 'C', "plain", Told::Unsaid, false),
                (changed, 'M', "plain", Told::Unsaid, false),
            ];
            for (expected, mark, field, alias, as_object) in rows {
                assert_eq!(settled(mark, field, alias, as_object), expected, "{mark} {field} {alias:?} {as_object}");
            }
            assert_eq!(b"-?".map(Mark::of), [None, None]);
        });
    }
}
