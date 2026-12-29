//! Which of the classes of one name in one file a call means.

use crate::basics::names::before_last;
use crate::tables::{class_key, enclosing_twin, twins_known_by_owner, TwinAsked, TwinSide, TypeRef};
use crate::{Cx, Res, SymbolDef, Twins};
use link_api::Text;
use link_shared::written::last_part;
use model::{FileId, ManifestFactsHas};
use std::borrow::Cow;

impl<'r, 'm> Cx<'r, 'm> {
    pub(crate) fn twins(self, file: FileId) -> &'r Twins {
        &self.tables.twins[file.index()]
    }

    /// The key of the declaration that a constant written at the line of `source` reaches in the file of `class`, where that one
    /// declares the name twice. None where it does not, where the language does not look names up by their scopes, and where the
    /// name means no declaration of the file or two: the name alone stands then.
    // port: src/core/symbol-linker.ts#lexicalTwinKey@d38d2d73c96a
    pub(crate) fn lexical_twin_key(self, (source, line): (FileId, u32), written: Text, class: TypeRef, side: TwinSide) -> Res<Option<Text>> {
        let (run, language, twins) = (self.run, self.run.language_of(source), self.twins(class.file));
        let classes = run.analysis(class.file).classes.of(run.model());
        let key_of = |twin: u32| class_key(run, &classes[twin as usize]);
        let bare = line != 0 && written == class.name;
        if twins_known_by_owner(run, language) {
            let twin = if bare { self.twin_as_written((source, Some(line)), &[written], class, side, None)? } else { None };
            return Ok(twin.map(key_of));
        }
        if bare && class.file == source {
            if let Some(held) = twins.function_twin(run, line, class.name, false) {
                return Ok(Some(key_of(held)));
            }
        }
        let written_here = run.analysis(source);
        if !run.gives(language, ManifestFactsHas::LexicalConstants) {
            // `enclosingTwinKey`: a bare name is looked up in the classes around it.
            let by_owner = written == class.name && run.states(language, |stated| stated.enclosing_types_first);
            return Ok(if by_owner { enclosing_twin(self, (written_here, line), class.name, twins).map(key_of) } else { None });
        }
        let written = run.texts.get(written);
        if line == 0 || last_part(written) != run.texts.get(class.name) || !twins.has(class.name) {
            return Ok(None);
        }
        let nesting = self.nesting_at(source, line)?;
        let Some(path) = self.constant_from(language, written, &nesting.iter().map(String::as_str).collect::<Vec<_>>(), &|_| true)? else { return Ok(None) };
        let declared = self.type_paths()?.get(path).map_or(&[][..], Vec::as_slice);
        Ok(self.twin_at_path(declared, class.file, class.name).map(|twin| class_key(run, twin)))
    }

    /// The paths of the namespaces that are open at the line, the innermost first, where constants are looked up by their scopes.
    pub(crate) fn nesting_at(self, file: FileId, line: u32) -> Res<Vec<String>> {
        let run = self.run;
        let nesting = run.ask(run.language_of(file)).lexical_constants().map(|lexical| lexical.nesting()).transpose()?.flatten();
        Ok(nesting.map_or_else(Vec::new, |nesting| nesting(run.analysis(file).classes.of(run.model()), line, run)))
    }

    /// The class `name` of `target` that `written` means at the line of `source`. What the line imports is read only where
    /// there are two to choose from, and only there do the names that a class inherits decide.
    // port: src/core/symbol-linker.ts#twinAsWritten@aed6807626e0
    pub(crate) fn twin_as_written(self, at: (FileId, Option<u32>), written: &[Text], class: TypeRef, side: TwinSide, header: Option<u32>) -> Res<Option<u32>> {
        let ((source, line), TypeRef { name, file }) = (at, class);
        let target = self.twins(file);
        let imports = if target.has(name) { self.imports_at_line(source, line) } else { [].as_slice().into() };
        let inherited = |file, class| self.inherited_names(file, class);
        let asked = TwinAsked { imports, line, written, name, side, inherited: Some(&inherited), header };
        self.twins(source).named_twin(self.run, asked, target)
    }

    /// Whether a definition is a method of one of several classes of a name. [`Cx::member_class_of`] knows only the one that
    /// has the name in the table.
    // port: src/core/symbol-linker.ts#memberOfTwin@91cc53dcdc93
    pub(crate) fn member_of_twin(self, file: FileId, def: &SymbolDef) -> bool {
        let (model, twins) = (self.run.model(), self.twins(file));
        if twins.names.is_none() {
            return false;
        }
        let owner = before_last(self.run.texts.get(def.name), ".");
        let Some(owner) = self.run.texts.find(&plain_symbol(owner)).and_then(Text::said).filter(|owner| twins.has(*owner)) else { return false };
        let mut classes = self.run.analysis(file).classes.of(model).iter().filter(|class| self.run.class_name(class) == owner);
        classes.any(|class| class.methods.of(model).iter().any(|method| method.line == def.line))
    }
}

/// A symbol as the links spell it, without the keys of twins: `symbol.replace(/@L\d+(?=\.|$)/g, "")`.
// port: src/core/symbol-linker.ts#plainSymbol@dc96e47a8ff1
pub(crate) fn plain_symbol(symbol: &str) -> Cow<'_, str> {
    let mut rest = symbol;
    let mut plain = String::new();
    while let Some((before, after)) = rest.split_once("@L") {
        plain.push_str(before);
        let name = after.trim_start_matches(|digit: char| digit.is_ascii_digit());
        rest = after;
        if name.len() < after.len() && (name.is_empty() || name.starts_with('.')) {
            rest = name;
        } else {
            plain.push_str("@L");
        }
    }
    if plain.is_empty() && rest.len() == symbol.len() {
        return Cow::Borrowed(symbol);
    }
    plain.push_str(rest);
    Cow::Owned(plain)
}
