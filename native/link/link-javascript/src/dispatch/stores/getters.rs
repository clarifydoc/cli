//! The state that a getter of a store reads.

use super::registry::{is_namespaced, Module, Root, Stores};
use link_api::{Cached, NotAnswered, Text};
use model::{FileId, StoreWatch, StoreWatchGetterReads, Str};
use std::rc::Rc;

/// How many getters are followed that a getter reads.
const MAX_GETTERS: usize = 24;

/// Before the name of a getter, where a watcher reads one and no state.
pub const OF_GETTER: &str = "@getter:";

/// What a file says of watched state.
pub fn store_watch<'m>(stores: &Stores<'_, '_, 'm>, file: FileId) -> Option<&'m StoreWatch> {
    let model = stores.cx.run.model();
    stores.cx.run.analysis(file).store_watch(model).map(|watch| watch.of(model))
}

/// The getters of all stores.
pub struct Getters<'s, 'c, 'r, 'm> {
    stores: &'s Stores<'c, 'r, 'm>,
    /// By the root and what is read.
    read: Cached<(Root, Str), Rc<Vec<String>>>,
    answers_to: Cached<(Root, Text), Rc<str>>,
}

/// A getter of the name that is asked for, and the namespace of its module.
struct Match<'m> {
    getter: &'m StoreWatchGetterReads,
    namespace: Option<Text>,
}

impl<'s, 'c, 'r, 'm> Getters<'s, 'c, 'r, 'm> {
    pub fn of(stores: &'s Stores<'c, 'r, 'm>) -> Self {
        Getters { stores, read: Cached::default(), answers_to: Cached::default() }
    }

    /// The paths from the state of the root that a watcher reads: the one that it names, or those of the getter that it names.
    pub fn paths(&self, root: Root, read: Str) -> Result<Rc<Vec<String>>, NotAnswered> {
        self.read.get_or_try((root, read), || {
            let read = self.stores.cx.run.text(read);
            let mut paths = Vec::new();
            match read.strip_prefix(OF_GETTER) {
                Some(getter) => self.follow(root, getter, &mut Vec::new(), &mut paths)?,
                None => paths.push(read.to_owned()),
            }
            Ok(Rc::new(paths))
        })
    }

    /// What the getter reads of the state of its own module, of the whole state, and through other getters.
    fn follow(&self, root: Root, key: &str, seen: &mut Vec<String>, paths: &mut Vec<String>) -> Result<(), NotAnswered> {
        if seen.len() > MAX_GETTERS || seen.iter().any(|seen| seen == key) {
            return Ok(());
        }
        seen.push(key.to_owned());
        let run = self.stores.cx.run;
        let model = run.model();
        for Match { getter, namespace } in self.named(root, key)? {
            let module = namespace.map(|namespace| run.texts.get(namespace).replace('/', "."));
            let below = |path: &Str| match &module {
                Some(module) => [module, ".", run.text(*path)].concat(),
                None => run.text(*path).to_owned(),
            };
            paths.extend(getter.paths.of(model).iter().map(below));
            let own = match namespace {
                Some(namespace) => self.answers_to(root, namespace),
                None => "".into(),
            };
            for local in getter.getters.unwrap_or_default().of(model) {
                let local = run.text(*local);
                self.follow(root, &if own.is_empty() { local.to_owned() } else { [&own, "/", local].concat() }, seen, paths)?;
            }
            paths.extend(getter.root_paths.unwrap_or_default().of(model).iter().map(|path| run.text(*path).to_owned()));
            for other in getter.root_getters.unwrap_or_default().of(model) {
                self.follow(root, run.text(*other), seen, paths)?;
            }
        }
        Ok(())
    }

    /// The getters that a key names: those of the module that is registered there, which also one without `namespaced` answers for,
    /// and those of the root itself. Only where there is none, the one getter of a module further down that answers to the key.
    fn named(&self, root: Root, key: &str) -> Result<Vec<Match<'m>>, NotAnswered> {
        let mut parts: Vec<&str> = key.split('/').filter(|part| !part.is_empty()).collect();
        let Some(name) = parts.pop() else { return Ok(Vec::new()) };
        let above = parts.join("/");
        let tree = self.stores.tree(root);
        let mut direct = Vec::new();
        if above.is_empty() {
            self.collect(self.stores.roots()[root], None, name, &mut direct)?;
        } else if let Some((namespace, module)) = self.stores.cx.run.texts.find(&above).and_then(|above| Some((above, tree.get(above)?))) {
            self.collect(module.file, Some(namespace), name, &mut direct)?;
        }
        if !direct.is_empty() {
            return Ok(direct);
        }
        let mut answering = Vec::new();
        for (namespace, module) in tree.rows() {
            if *self.answers_to(root, *namespace) == *above && self.stores.cx.run.texts.get(*namespace) != above {
                self.collect(module.file, namespace.said(), name, &mut answering)?;
            }
        }
        Ok(if answering.len() == 1 { answering } else { direct })
    }

    /// The getters of a module with the name. In a file that it imports only those of the table `getters` count.
    fn collect(&self, module: FileId, namespace: Option<Text>, name: &str, into: &mut Vec<Match<'m>>) -> Result<(), NotAnswered> {
        let run = self.stores.cx.run;
        for file in self.stores.own_files_of(module)? {
            let getters = store_watch(self.stores, file).and_then(|watch| watch.getter_reads).unwrap_or_default().of(run.model());
            let named = getters.iter().filter(|getter| run.text(getter.name) == name && (file == module || run.text(getter.table) == "getters"));
            into.extend(named.map(|getter| Match { getter, namespace }));
        }
        Ok(())
    }

    /// The namespace that the getters of a module answer to: the names of itself and of those above it that say `namespaced`.
    fn answers_to(&self, root: Root, namespace: Text) -> Rc<str> {
        self.answers_to.get_or((root, namespace), || {
            let texts = &self.stores.cx.run.texts;
            let path = texts.get(namespace);
            let mut names = Vec::new();
            let mut start = 0;
            for name in path.split('/') {
                let end = start + name.len();
                let module: Option<&Module> = texts.find(&path[..end]).and_then(|namespace| self.stores.tree(root).get(namespace));
                if module.is_some_and(|module| is_namespaced(self.stores.cx, *module)) {
                    names.push(name);
                }
                start = end + 1;
            }
            names.join("/").into()
        })
    }
}
