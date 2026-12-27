//! Whether the method of a type has the signature that an interface demands (`src/core/structural-signatures.ts`).

use crate::context::Told;
use crate::tables::declares_types;
use crate::{Cx, MethodSignature, Res};
use link_api::{Asked, Cached, NumberMap, Run, StructuralMatch, Text, TypePlace};
use link_shared::dir_of;
use model::{ClassInfo, FileId, FunctionInfo, Language, List, Str};
use std::rc::Rc;

/// The names of the type parameters of the class, or as many as it states where the names are not known
/// (`classTypeParameters`). An empty list of names is one.
// port: src/core/fanout-overloads.ts#classTypeParameters@a5682021d29e
pub(crate) fn class_type_parameters(run: &Run, class: &ClassInfo) -> List<Str> {
    let model = run.model();
    class.type_parameter_names(model).or_else(|| class.type_parameters(model)).unwrap_or_default()
}

/// The types of the method as they are written in the file, with the type parameters that they can name.
// port: src/core/structural-signatures.ts#signatureOf@17434cf922a2
pub(super) fn signature_of(run: &Run, method: &FunctionInfo, class: &ClassInfo, file: FileId) -> MethodSignature {
    let model = run.model();
    let own = method.type_parameter_names(model).unwrap_or_default();
    MethodSignature {
        params: method.params.of(model).iter().map(|param| param.r#type.map(Text::from)).collect(),
        result: method.return_type.map(Text::from),
        file,
        type_parameters: class_type_parameters(run, class).of(model).iter().chain(own.of(model)).map(|name| Text::from(*name)).collect(),
    }
}

/// Where the types stand that a written type names, in order; `None` for a name of which nothing says so.
type Owners = Rc<[Option<Text>]>;

/// The language, the file, the type and the type parameters around it.
type OwnersKey = (Language, FileId, Text, Rc<[Text]>);

/// Compares the signature of an interface's method with that of a type's method of the name: equal wherever both sides state
/// a type, and what one side does not state decides nothing.
///
/// One key (`StructuralMatch.typeKey`) drops the qualifiers of the packages. So a name that both sides write is one type only
/// where both mean that of one package (`StructuralMatch.typeNames`): `*Order` in `garage/pb` and `*Order` in a copy of it,
/// `showroom/pb`, are two. A package is a directory.
pub(super) struct Signatures {
    /// The types that a directory declares, in the languages whose signatures name what they mention. `false` for a name that
    /// one of its files declares as an alias: it is the type of another package.
    declared: NumberMap<(Text, Text), bool>,
    keys: Cached<(Language, Option<Text>, TypePlace), Option<Text>>,
    owners: Cached<OwnersKey, Owners>,
}

fn names_types(run: &Run, file: FileId) -> bool {
    run.facts_for(run.language_of(file)).and_then(|stated| stated.structural_match).is_some_and(|held| held.of(run.model()).names_types.is_some())
}

impl Signatures {
    // port: src/core/structural-signatures.ts#structuralSignatures@b6993c427d31
    pub(super) fn new(run: &Run) -> Self {
        let model = run.model();
        let mut declared = NumberMap::default();
        for file in run.files().iter().filter(|file| declares_types(run, file) && names_types(run, file.file_path)) {
            let dir = run.texts.keep(dir_of(run.path(file.file_path)));
            for class in file.classes.of(model) {
                declared.entry((dir, run.class_name(class))).or_insert(true);
            }
            for alias in file.type_aliases(model).unwrap_or_default().of(model) {
                declared.insert((dir, Text::from(alias.name)), false);
            }
        }
        Signatures { declared, keys: Cached::default(), owners: Cached::default() }
    }

    /// Whether `have` may be the signature that the interface demands with `want`. `language` is the interface's, `asked` how
    /// it says that a type satisfies one.
    pub(super) fn compatible(&self, cx: Cx, asked: (&Asked<StructuralMatch>, Language), want: &MethodSignature, have: &MethodSignature) -> Res<bool> {
        let comparison = Comparison { cx, known: self, asked, want, have };
        for (at, param) in want.params.iter().enumerate() {
            if comparison.differs(*param, have.params.get(at).copied().flatten(), TypePlace::Parameter)? {
                return Ok(false);
            }
        }
        Ok(!comparison.differs(want.result, have.result, TypePlace::Result)?)
    }

    fn declared_in(&self, dir: Text, name: Text) -> Option<Text> {
        self.declared.get(&(dir, name)).copied().unwrap_or(false).then_some(dir)
    }

    /// The directory of the package that declares the type a signature names; `None` where nothing says so. A bare name is
    /// the type that its own package declares, or a package whose members the file has in scope; one behind a qualifier that
    /// of the imported directory. A name the package does not declare says nothing, and neither does a type parameter, or an
    /// import that names no directory of the project or one of two.
    fn owner_of(&self, cx: Cx, sig: &MethodSignature, name: Text, qualifier: Option<Text>) -> Res<Option<Text>> {
        let run = cx.run;
        if !names_types(run, sig.file) || (qualifier.is_none() && sig.type_parameters.contains(&name)) {
            return Ok(None);
        }
        for import in run.imports_of(sig.file) {
            let brings = match qualifier {
                None => import.in_scope.is_some(),
                Some(qualifier) => import.in_scope.is_none() && run.specifiers(import).has(qualifier),
            };
            if !brings {
                continue;
            }
            // A package that the project does not hold may declare the name too.
            let Told::Is(dir) = cx.tables.import_directory.certain(cx, run.text(import.source), sig.file)? else { return Ok(None) };
            let owner = self.declared_in(dir, name);
            // The folder of the project itself has an empty name, which TypeScript takes for none.
            if qualifier.is_some() || owner.is_some_and(|dir| !run.texts.get(dir).is_empty()) {
                return Ok(owner);
            }
        }
        Ok(match qualifier {
            None => self.declared_in(run.texts.keep(dir_of(run.path(sig.file))), name),
            Some(_) => None,
        })
    }
}

/// Two signatures of one method that are compared.
struct Comparison<'c, 'r, 'm> {
    cx: Cx<'r, 'm>,
    known: &'c Signatures,
    asked: (&'c Asked<'c, StructuralMatch>, Language),
    want: &'c MethodSignature,
    have: &'c MethodSignature,
}

impl Comparison<'_, '_, '_> {
    /// Whether the two types are not one.
    fn differs(&self, wanted: Option<Text>, had: Option<Text>, place: TypePlace) -> Res<bool> {
        let run = self.cx.run;
        let (Some(wanted_key), Some(had_key)) = (self.key(wanted, place)?, self.key(had, place)?) else { return Ok(false) };
        if wanted_key != had_key {
            return Ok(true);
        }
        let (Some(wanted), Some(had)) = (wanted, had) else { return Ok(false) };
        let [want_dir, have_dir] = [self.want, self.have].map(|sig| dir_of(run.path(sig.file)));
        if !names_types(run, self.want.file) || want_dir == have_dir {
            return Ok(false);
        }
        let (wanted, had) = (self.owners(self.want, wanted)?, self.owners(self.have, had)?);
        let apart = |(wanted, had): (&Option<Text>, &Option<Text>)| wanted.is_some() && had.is_some() && wanted != had;
        Ok(wanted.len() == had.len() && wanted.iter().zip(had.iter()).any(apart))
    }

    fn key(&self, written: Option<Text>, place: TypePlace) -> Res<Option<Text>> {
        let texts = &self.cx.run.texts;
        self.known.keys.get_or_try((self.asked.1, written, place), || {
            let Some(type_key) = self.asked.0.type_key()? else { return Ok(None) };
            Ok(type_key(written.map(|written| texts.get(written)), place).map(|key| texts.keep(&key)))
        })
    }

    fn owners(&self, sig: &MethodSignature, written: Text) -> Res<Owners> {
        let Comparison { cx, known, .. } = *self;
        known.owners.get_or_try((self.asked.1, sig.file, written, sig.type_parameters.clone()), || {
            let Some(type_names) = self.asked.0.type_names()? else { return Ok(Rc::from([])) };
            let texts = &cx.run.texts;
            let named = type_names(texts.get(written)).into_iter();
            named.map(|named| known.owner_of(cx, sig, texts.keep(&named.name), named.qualifier.map(|qualifier| texts.keep(&qualifier)))).collect()
        })
    }
}
