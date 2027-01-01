//! What an analysis does not keep.

use file_core::is_secret_constant;
use lookup::LookupMap;

use crate::records::{Class, Function, Keyed, Text};

/// Lines place a function. Its columns are kept only where another one begins or ends on one of its two lines.
///
// port: src/core/file-analyzer.ts#keepSharedLineColumns@eecd0eb7290f
pub fn keep_shared_line_columns<'t>(functions: &mut [Function<'t>], classes: &mut [Class<'t>]) {
    let mut touching: LookupMap<u32, u32> = LookupMap::new();
    for function in functions.iter().chain(classes.iter().flat_map(|class| &class.methods)) {
        *touching.entry(function.line).or_default() += 1;
        if function.end_line != function.line {
            *touching.entry(function.end_line).or_default() += 1;
        }
    }
    let is_shared = |line: u32| touching.get(&line).is_some_and(|functions| *functions > 1);
    for function in functions.iter_mut().chain(classes.iter_mut().flat_map(|class| &mut class.methods)) {
        if !is_shared(function.line) && !is_shared(function.end_line) {
            (function.column, function.end_column) = (None, None);
        }
    }
}

/// An analysis is written and handed on: no value that is a secret stands in it.
///
// port: src/core/security-scanner.ts#dropSecretConstants@6f0087191e36
pub fn drop_secrets<'t>(values: &mut Keyed<'t, Text<'t>>) {
    if values.rows().iter().any(|(name, value)| is_secret_constant(name, value)) {
        let kept = values.rows().into_iter().filter(|(name, value)| !is_secret_constant(name, value));
        *values = kept.cloned().collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_tell_functions_of_one_line_apart() {
        let function = |line, end_line| Function { line, end_line, column: Some(3), end_column: Some(9), ..Function::default() };
        let mut functions = [function(1, 1), function(3, 6), function(8, 8)];
        let mut classes = [Class { methods: vec![function(6, 7)], ..Class::default() }];
        keep_shared_line_columns(&mut functions, &mut classes);
        assert_eq!(functions.map(|function| function.column), [None, Some(3), None]);
        assert_eq!(classes[0].methods[0].end_column, Some(9));
    }

    #[test]
    fn a_secret_is_not_kept() {
        let mut values: Keyed<Text> =
            [("club", "league"), ("apiKey", "Zx9!qLmw83kd"), ("cup", "final")].into_iter().map(|(name, value)| (name, value.into())).collect();
        drop_secrets(&mut values);
        assert_eq!(values.rows().iter().map(|(name, _)| &**name).collect::<Vec<_>>(), ["club", "cup"]);
    }
}
