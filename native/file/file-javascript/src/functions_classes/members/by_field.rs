//! What several places of a file state of a field, by its name.

use lookup::LookupMap;

use crate::records::Text;

/// Values by the names of fields, in the order in which the names came. One that two places state otherwise is nothing.
pub struct ByField<'t, V> {
    at: LookupMap<Text<'t>, usize>,
    rows: Vec<(Text<'t>, Option<V>)>,
}

impl<V> Default for ByField<'_, V> {
    fn default() -> Self {
        ByField { at: LookupMap::new(), rows: Vec::new() }
    }
}

impl<'t, V: PartialEq> ByField<'t, V> {
    /// Takes what one more place states. It holds only where all places agree.
    pub fn state(&mut self, field: Text<'t>, value: Option<V>) {
        match self.at.get(&field) {
            Some(at) => {
                let known = &mut self.rows[*at].1;
                if *known != value {
                    *known = None;
                }
            }
            None => {
                self.at.insert(field.clone(), self.rows.len());
                self.rows.push((field, value));
            }
        }
    }

    /// Takes what the last of several places states.
    pub fn put(&mut self, field: Text<'t>, value: V) {
        match self.at.get(&field) {
            Some(at) => self.rows[*at].1 = Some(value),
            None => self.state(field, Some(value)),
        }
    }

    /// The fields that have a value.
    pub fn known(self) -> impl Iterator<Item = (Text<'t>, V)> {
        self.rows.into_iter().filter_map(|(field, value)| Some((field, value?)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_field_has_what_all_places_agree_on() {
        let mut fields = ByField::default();
        for (field, value) in [("home", Some(1)), ("away", Some(2)), ("cup", None), ("home", Some(1)), ("away", Some(3)), ("away", Some(2)), ("cup", Some(4))] {
            fields.state(field.into(), value);
        }
        fields.put("away".into(), 5);
        assert_eq!(fields.known().collect::<Vec<_>>(), [("home".into(), 1), ("away".into(), 5)]);
    }
}
