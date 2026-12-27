use crate::tables::{function_def, Rest};
use crate::{Cx, Res, SymbolDef};
use link_api::{Cached, Rows, Text};
use model::{FileId, FunctionInfo, Id};
use std::cell::Cell;

/// The definitions that a question makes for one call, out of one of the index: another overload of it, the function that
/// stands on another line. `SymbolDef::number` counts them behind those of the index.
#[derive(Default)]
pub(crate) struct Changed {
    count: Cell<u32>,
    made: Rows<(SymbolDef, Rest)>,
    /// The number of the definition that was made of a function.
    of_functions: Cached<Id<FunctionInfo>, u32>,
}

impl<'r> Cx<'r, '_> {
    /// The fields of a definition that are not in [`SymbolDef`].
    pub(crate) fn rest_of(self, def: SymbolDef) -> &'r Rest {
        let made = &self.tables.symbols.made;
        match made.get(def.number as usize) {
            Some((_, rest)) => rest,
            None => &self.changed_at(def.number).1,
        }
    }

    /// A definition that no index holds (`functionDef` for one call, `{ ...def, returnType }`). Where nothing of the rest
    /// changes, `SymbolDef { line, ..def }` is enough. Every call of this keeps a [`Rest`] until the run ends, so who asks
    /// often keeps what it got.
    pub(crate) fn changed_definition(self, (name, line, flags): (Text, u32, u16), rest: Rest) -> SymbolDef {
        let changed = &self.caches.calls.changed;
        changed.count.set(changed.count.get() + 1);
        let count = changed.count.get();
        let def = SymbolDef { number: self.tables.symbols.made.len() as u32 + count - 1, ..SymbolDef::new(name, line, flags) };
        changed.made.place(count).get_or_init(|| (def, rest));
        def
    }

    /// The definition of a function that is not the one the index holds of its name (`functionDef` for one function).
    pub(crate) fn definition_of_function(self, file: FileId, function: Id<FunctionInfo>) -> Res<&'r SymbolDef> {
        let run = self.run;
        let number = self.caches.calls.changed.of_functions.get_or_try(function, || -> Res<u32> {
            let element_of = run.ask(run.language_of(file)).collection_element_of()?;
            let (def, rest) = function_def(run, element_of, function.of(run.model()), None);
            Ok(self.changed_definition((def.name, def.line, def.flags), rest).number)
        })?;
        Ok(&self.changed_at(number).0)
    }

    fn changed_at(self, number: u32) -> &'r (SymbolDef, Rest) {
        let place = number - self.tables.symbols.made.len() as u32 + 1;
        self.caches.calls.changed.made.place(place).get().expect("a number is given with its definition")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{function, list, with_run, Given};

    #[test]
    fn a_changed_definition_leads_to_its_own_rest() {
        let holds = list("functions", &[function("warm", [3, 9], "")]);
        with_run(Given { files: &[("club.go", &holds)], ..Given::default() }, |cx| {
            let own = *cx.tables.symbols.get(cx.file_of("club.go"), cx.name("warm")).unwrap();
            let rest = |end_line| Rest { end_line, ..Rest::default() };
            let one = cx.changed_definition((own.name, 4, own.flags), rest(5));
            let two = cx.changed_definition((own.name, 6, own.flags), rest(7));
            let moved = SymbolDef { line: 8, ..one };
            let end_lines = [own, one, two, moved].map(|def| (def.line, cx.rest_of(def).end_line));
            assert_eq!(end_lines, [(3, 9), (4, 5), (6, 7), (8, 5)]);
        });
    }
}
