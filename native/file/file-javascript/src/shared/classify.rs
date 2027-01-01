//! What a call reaches: another module, a server, a database, or something of its own file.

use file_syntax::API_METHODS;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::call_hooks::is_trpc_call;
use crate::index::{Index, Names};
use crate::records::{Call, Import, Kind, Text};
use crate::variable_aliases::{VariableAlias, VariableAliases};
use crate::vue_macros::is_vue_macro;

/// What the calls of one body are looked up in.
#[derive(Default)]
pub struct CallScope<'s, 't> {
    pub of_file: Option<&'s FileScope<'t>>,
    /// Whether they stand in a function: the next two hold for one only.
    pub of_function: bool,
    pub params: Names<'t>,
    /// Names of the body that hold the result of a call.
    pub origins: LookupMap<Text<'t>, Text<'t>>,
}

/// What all calls of a file are looked up in.
#[derive(Default)]
pub struct FileScope<'t> {
    pub aliases: VariableAliases<'t>,
    /// The names that the file declares.
    pub symbols: Names<'t>,
    /// Its functions that stand in no other.
    pub own_functions: Names<'t>,
}

/// An import, without the names that it only takes under another one where that name is another import's.
struct Row<'i, 't> {
    import: &'i Import<'t>,
    hidden: Vec<&'i Text<'t>>,
}

impl<'i, 't> Row<'i, 't> {
    fn names(&self) -> impl Iterator<Item = &'i Text<'t>> + use<'_, 'i, 't> {
        self.import.specifiers.iter().filter(|name| !self.hidden.contains(name))
    }
}

/// The imports that stand in a function.
///
// port: src/core/import-scope.ts#scopedRows@87d00d4729c3
fn scoped_rows<'i, 't>(imports: &'i [Import<'t>]) -> Vec<Row<'i, 't>> {
    let is_bound_elsewhere = |name: &Text| imports.iter().any(|other| other.specifiers.contains(name) && !lists_original(other, name));
    let row = |import: &'i Import<'t>| {
        let hidden = import.specifiers.iter().filter(|name| lists_original(import, name) && is_bound_elsewhere(name));
        Row { import, hidden: hidden.collect() }
    };
    imports.iter().filter(|import| import.scope.is_some()).map(row).collect()
}

/// Whether an import names what the other module has so, and binds another name.
///
// port: src/core/import-scope.ts#listsOriginal@17f009fe6ac9
fn lists_original(import: &Import, name: &Text) -> bool {
    import.specifiers.contains(name) && import.aliases.get(name).is_none() && import.aliases.rows().iter().any(|(_, original)| original == name)
}

/// Says of each call what it reaches, by the imports that hold at its line.
///
// port: src/core/import-scope.ts#classifyInScope@9203e0b6cb1f
pub fn classify<'t>(index: &Index<'t>, calls: &mut [Call<'t>], imports: &[Import<'t>], scope: &CallScope<'_, 't>) {
    if calls.is_empty() {
        return;
    }
    debug_assert!(matches!(index.language, "typescript" | "javascript"));
    let scoped = scoped_rows(imports);
    let of_file = || imports.iter().filter(|import| import.scope.is_none()).map(|import| Row { import, hidden: Vec::new() });
    if scoped.is_empty() {
        let modules = Modules::of(of_file().collect());
        calls.iter_mut().for_each(|call| modules.classify(call, scope));
        return;
    }
    let mut groups: Vec<(Vec<usize>, Modules)> = Vec::new();
    for call in calls {
        let held = holding(&scoped, call.line);
        let at = groups.iter().position(|(of, _)| *of == held).unwrap_or_else(|| {
            let rows = of_file().chain(held.iter().map(|at| Row { import: scoped[*at].import, hidden: scoped[*at].hidden.clone() }));
            groups.push((held.clone(), Modules::of(rows.collect())));
            groups.len() - 1
        });
        groups[at].1.classify(call, scope);
    }
}

/// The imports of functions whose lines hold one, those of the widest first.
///
// port: src/core/import-scope.ts#holding@f1c7fd18977a
fn holding(scoped: &[Row], line: u32) -> Vec<usize> {
    let lines = |at: &usize| scoped[*at].import.scope.as_ref().map_or((0, 0), |lines| (lines.line, lines.end_line));
    let holds = |at: &usize| (lines(at).0..=lines(at).1).contains(&line);
    let mut held: Vec<usize> = (0..scoped.len()).filter(holds).collect();
    held.sort_by_key(|at| std::cmp::Reverse(lines(at).1 - lines(at).0));
    held
}

/// The modules that the names of some imports stand for.
struct Modules<'i, 't> {
    rows: Vec<Row<'i, 't>>,
    sources: LookupMap<&'i str, &'i Text<'t>>,
    /// Of the names that stand for a module, or for what it exports by default.
    wholes: LookupMap<&'i str, &'i Text<'t>>,
    /// The names that an import in a function binds.
    scoped: LookupSet<&'i str>,
}

/// What a name is to the body that calls it.
struct Name<'n> {
    /// What stands before its first dot.
    root: &'n str,
    has_dot: bool,
}

impl<'i, 't> Modules<'i, 't> {
    // port: src/extractors/shared/call-graph.ts#buildImportMaps@60db6bbed7a5
    fn of(rows: Vec<Row<'i, 't>>) -> Self {
        let mut modules = Modules { rows: Vec::new(), sources: LookupMap::new(), wholes: LookupMap::new(), scoped: LookupSet::new() };
        for row in rows.iter().filter(|row| !row.import.is_type) {
            let source = &row.import.source;
            for name in row.names() {
                modules.sources.insert(name, source);
                if row.import.scope.is_some() {
                    modules.scoped.insert(name);
                }
            }
            if let Some(first) = row.names().next().filter(|_| row.import.is_default || row.import.is_namespace) {
                modules.wholes.insert(first, source);
            }
        }
        modules.rows = rows;
        modules
    }

    /// The module of a name that is one of its import by the last part of its source.
    ///
    // port: src/extractors/shared/call-graph.ts#importsByLastSegmentOf@8447d9011d89
    fn by_last_segment(&self, root: &str) -> Option<&'i Text<'t>> {
        let sources = self.rows.iter().filter(|row| !row.import.is_type).map(|row| &row.import.source);
        let mut named = sources.filter(|source| source.rsplit('.').next() == Some(root));
        named.next()
    }

    /// The module by whose name with dots a call begins: the longest of them.
    fn by_dotted_name(&self, name: &str) -> Option<&'i Text<'t>> {
        let names = self.rows.iter().filter(|row| !row.import.is_type).flat_map(Row::names);
        let begins = |dotted: &&Text| dotted.contains('.') && name.strip_prefix(&***dotted).is_some_and(|rest| rest.starts_with('.'));
        names.filter(begins).max_by_key(|dotted| dotted.len()).and_then(|dotted| self.sources.get(&**dotted).copied())
    }

    // port: src/extractors/shared/call-graph.ts#classifyCalls@0c64589596d3
    fn classify(&self, call: &mut Call<'t>, scope: &CallScope<'_, 't>) {
        // A call on the object of what the file exports is one of this file.
        if call.own_export.is_some() {
            return;
        }
        let declares = |name: &str| scope.of_file.is_some_and(|file| file.symbols.contains(name));
        call.bound_outside &= declares(&call.name);
        if !self.sources.contains_key(&*call.name) && is_vue_macro(&call.name) {
            reach(call, "vue".into(), "EXTRACTED");
            return;
        }
        let text = call.name.clone();
        let (root, has_dot) = text.split_once('.').map_or((&*text, false), |(root, _)| (root, true));
        let name = Name { root, has_dot };
        let is_own_function = !has_dot && scope.of_function && scope.of_file.is_some_and(|file| file.own_functions.contains(&*text));
        let is_held = (call.bound_locally || has_dot && call.receiver_rebound) && self.scoped.contains(root);
        call.bound_locally &= is_own_function || scope.of_file.is_none_or(|file| file.aliases.get(&text).is_none());
        let is_param = is_held || call.bound_locally || scope.params.contains(root);
        let is_own = is_own_function && !call.bound_outside && !self.scoped.contains(&*text);
        if let Some(source) = self.imported(&text, &name, is_param, is_own) {
            reach(call, source.clone(), "EXTRACTED");
            return;
        }
        if scope.of_file.is_some_and(|file| through_alias(call, &name, file, &scope.params)) {
            return;
        }
        if let Some(source) = self.by_last_segment(root).filter(|_| has_dot) {
            reach(call, source.clone(), "AMBIGUOUS");
            return;
        }
        // What its name begins with is of the file: what the rest of it says is no evidence.
        if declares(root) && !call.bound_outside {
            return;
        }
        let of_database = has_dot && scope.origins.get(root).is_some_and(|origin| is_database_handle_origin(origin));
        let sources = || self.rows.iter().map(|row| &*row.import.source);
        let kind = if of_database {
            Kind::Database
        } else if is_api_call(&text) || is_trpc_call(&text, sources()) && !is_database_call(&text, false) {
            Kind::Request
        } else if is_database_call(&text, !(has_dot && is_own_instance(root))) {
            Kind::Database
        } else {
            return;
        };
        call.kind = kind;
        state_confidence(call, "EXTRACTED");
    }

    /// The module of a name, or of what it begins with, by the imports that name it.
    fn imported(&self, text: &str, name: &Name, is_param: bool, is_own: bool) -> Option<&'i Text<'t>> {
        let known = |source: &&'i Text<'t>| !source.is_empty();
        let named = |name: &str| self.sources.get(name).copied().filter(known);
        let by_import = || {
            named(text).filter(|_| !is_own).or_else(|| self.wholes.get(name.root).copied().filter(known)).or_else(|| named(name.root).filter(|_| name.has_dot))
        };
        let found = if is_param { None } else { by_import() };
        found.or_else(|| self.by_dotted_name(text))
    }
}

fn reach<'t>(call: &mut Call<'t>, target: Text<'t>, confidence: &'static str) {
    call.kind = Kind::CrossFile;
    call.target = Some(target);
    state_confidence(call, confidence);
}

/// A key that a call gets after its reader has said how sure it is stands behind that.
fn behind_confidence(call: &mut Call, key: &'static str, is_there: bool) {
    if call.confidence.is_some() && !is_there {
        call.order.push((key, "confidence"));
    }
}

/// How sure it is. What the value comes from can have been said before.
fn state_confidence(call: &mut Call, confidence: &'static str) {
    if call.confidence.is_none() && call.via.is_some() {
        call.order.push(("confidence", "via"));
    }
    call.confidence = Some(confidence);
}

/// Follows a name that holds something of another module. Yes: the call reaches that one.
fn through_alias<'t>(call: &mut Call<'t>, name: &Name, file: &FileScope<'t>, params: &Names<'t>) -> bool {
    if !name.has_dot && file.symbols.contains(&call.name) && !call.bound_outside || params.contains(name.root) {
        return false;
    }
    let dots: Vec<usize> = call.name.match_indices('.').map(|(at, _)| at).collect();
    // A member that is bound as a whole, before what it is a member of.
    let of_member = match dots[..] {
        [_] if name.root == "this" => file.aliases.get(&call.name),
        [_, second, ..] => file.aliases.get(&call.name[..second]),
        _ => None,
    };
    let (source, factory, member) = match of_member.or_else(|| file.aliases.get(name.root)) {
        Some(VariableAlias::Of(source)) if !source.is_empty() => (source, None, None),
        Some(VariableAlias::Made { source, factory, member }) => (source, factory.as_ref(), member.as_ref()),
        _ => return false,
    };
    let is_made = |text: &&Text| !text.is_empty();
    if let Some(member) = member.filter(is_made) {
        if !name.has_dot {
            behind_confidence(call, "member", call.member.is_some());
            call.member = Some(member.clone());
        } else if dots.len() == 1 && !js_regex!(r"^\[\d+\]$").test(&**member) {
            behind_confidence(call, "headMember", call.head_member.is_some());
            call.head_member = Some(member.clone());
        }
    }
    let factory = factory.filter(is_made).cloned();
    if source.is_empty() {
        if factory.is_some() {
            call.via = factory;
        }
        return false;
    }
    reach(call, source.clone(), "INFERRED");
    call.via = factory.or(call.via.take());
    true
}

// port: src/extractors/shared/call-graph.ts#OWN_INSTANCE_RECEIVERS@4e27bc02fb02
fn is_own_instance(root: &str) -> bool {
    matches!(root, "this" | "self" | "cls" | "Self" | "$this" | "static" | "Me" | "MyClass" | "me" | "myclass")
}

/// The names by which a program knows a client of servers.
///
// port: src/extractors/plugins/javascript/meta.ts#API_CALL_ROOTS@fc6b9dd3525b
const REQUEST_ROOTS: &[&str] = &["fetch", "axios", "http", "request", "ajax", "$http", "ky", "got", "superagent", "ofetch"];

/// The names by which a program knows a database.
///
// port: src/extractors/plugins/javascript/meta.ts#DB_CALL_ROOTS@ed55d1a041c0
const DATABASE_ROOTS: &[&str] = &["prisma", "mongoose", "sequelize", "knex", "typeorm", "drizzle", "db", "pool", "connection", "pgclient", "redis"];

/// Whether what stands before the first dot is one of some names, in any case.
///
// port: src/extractors/shared/call-patterns.ts#matchesRoot@ea986aaa0beb
fn has_root(name: &str, roots: &[&str]) -> bool {
    let root = name.split('.').next().unwrap_or_default().to_lowercase();
    roots.contains(&&*root)
}

fn last_of(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or_default()
}

/// Whether what a call gives is a handle of a database, and no row of it.
///
// port: src/extractors/shared/call-patterns.ts#isDatabaseHandleOrigin@541a51af8b80
fn is_database_handle_origin(origin: &str) -> bool {
    let method = last_of(origin);
    origin.contains('.')
        && has_root(origin, DATABASE_ROOTS)
        && !is_database_method(method)
        && !is_executor_method(method)
        && !["find", "get", "count", "exists", "delete"].iter().any(|verb| method.strip_prefix(verb).is_some_and(|rest| rest.starts_with("By")))
}

// port: src/extractors/shared/call-patterns.ts#isApiCall@8c10432d3420
fn is_api_call(name: &str) -> bool {
    has_root(name, REQUEST_ROOTS) || name.contains('.') && !has_root(name, DATABASE_ROOTS) && API_METHODS.contains(&last_of(name))
}

/// Whether a call is one of a database. `by_method` takes the name of the method as a sign, too.
///
// port: src/extractors/shared/call-patterns.ts#isDatabaseCall@6c2e7cfe1384
// port: src/extractors/shared/call-patterns.ts#IN_MEMORY_RECEIVER@fe337add5f7f
// port: src/extractors/shared/call-patterns.ts#DATA_HANDLE_RECEIVER@6d57d589eca8
fn is_database_call(name: &str, by_method: bool) -> bool {
    let Some((receiver, method)) = name.rsplit_once('.') else { return false };
    if has_root(name, DATABASE_ROOTS) {
        return !is_executor_method(method);
    }
    let receiver = last_of(receiver);
    let is_in_memory = || {
        js_regex!(
            r"(?:cache|caches|map|maps|claims|headers|params|props|properties|attributes|options|settings|dict|lookup|registry|collections|set|list|array)$",
            "i"
        )
        .test(receiver)
    };
    if !by_method || is_in_memory() {
        return false;
    }
    if is_generic_method(method) {
        let receiver = receiver.split('(').next().unwrap_or_default();
        return js_regex!(r"^[A-Z][A-Za-z0-9_]*$").test(receiver) || js_regex!(r"(?:repo|repos|repository|repositories|dao|db|database|model|models|table|objects|query|queryset|qs|session|em|entitymanager|manager|cursor|conn|connection|knex|prisma|orm|tx|trx|transaction|datasource|store)$", "i").test(receiver);
    }
    is_database_method(method) || ["findBy", "deleteBy", "countBy", "existsBy"].iter().any(|verb| method.starts_with(verb))
}

// port: src/extractors/shared/call-patterns.ts#DB_METHODS@a5ec3ec370f6
#[rustfmt::skip]
fn is_database_method(method: &str) -> bool {
    is_generic_method(method) || matches!(
        method,
        "findOne" | "findMany" | "findFirst" | "findUnique" | "findAll" | "findById" | "findBy" | "findOrFail" | "findOrCreate" | "query"
            | "rawQuery" | "create" | "createMany" | "insert" | "insertMany" | "update" | "updateMany" | "updateOne" | "upsert" | "delete"
            | "deleteMany" | "deleteOne" | "destroy" | "save" | "saveAll" | "persist" | "execute" | "executeQuery" | "executeUpdate" | "exec"
            | "transaction" | "beginTransaction" | "commit" | "rollback" | "FromSqlRaw" | "FromSql"
    )
}

/// Methods that every collection has, too.
///
// port: src/extractors/shared/call-patterns.ts#GENERIC_DB_METHODS@237052d11b46
#[rustfmt::skip]
fn is_generic_method(method: &str) -> bool {
    matches!(
        method,
        "get" | "getOne" | "getMany" | "getAll" | "find" | "count" | "sum" | "avg" | "sort" | "limit" | "skip" | "merge" | "flush" | "remove"
            | "raw" | "from" | "select" | "where" | "populate" | "lean" | "paginate" | "aggregate"
    )
}

/// Methods of a pool of threads, which is called `pool` as one of connections is.
///
// port: src/extractors/shared/call-patterns.ts#EXECUTOR_METHODS@8ed799bf866a
fn is_executor_method(method: &str) -> bool {
    matches!(method, "submit" | "map" | "map_async" | "apply" | "apply_async" | "starmap" | "starmap_async" | "imap" | "imap_unordered" | "shutdown")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{Column, Lines};
    use crate::testkit::with_tree;

    fn import<'t>(source: &'t str, names: &[&'t str]) -> Import<'t> {
        Import { source: source.into(), specifiers: names.iter().map(|name| (*name).into()).collect(), line: 1, ..Import::default() }
    }

    /// What a call of each name reaches: its kind, its target and how sure that is.
    fn reached(names: &[&'static str], imports: &[Import<'static>], scope: &CallScope<'_, 'static>) -> Vec<String> {
        with_tree("", |index| {
            let call = |name: &&'static str| Call { name: (*name).into(), line: 5, ..Call::default() };
            let mut calls: Vec<Call> = names.iter().map(call).collect();
            classify(index, &mut calls, imports, scope);
            let told = |call: &Call| {
                let of = [call.target.as_deref(), call.via.as_deref(), call.member.as_deref(), call.head_member.as_deref()].into_iter().flatten();
                [format!("{:?}", call.kind)]
                    .into_iter()
                    .chain(of.map(str::to_string))
                    .chain(call.confidence.map(|sure| sure[..1].to_string()))
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            calls.iter().map(told).collect()
        })
    }

    #[test]
    fn a_name_of_an_import_reaches_its_module() {
        let mut kit = import("./kit", &["kit"]);
        kit.is_default = true;
        let imports = [import("./club", &["loadClub", "clubs"]), kit, import("league.tables", &[]), import("league.cup", &["league.cup"])];
        let names = ["loadClub", "clubs.kick", "kit", "kit.wash", "tables.sort", "league.cup.draw", "defineProps", "player.kick"];
        let told = [
            "CrossFile ./club E",
            "CrossFile ./club E",
            "CrossFile ./kit E",
            "CrossFile ./kit E",
            "CrossFile league.tables A",
            "CrossFile league.cup E",
            "CrossFile vue E",
            "Internal",
        ];
        assert_eq!(reached(&names, &imports, &CallScope::default()), told);
        let scope = CallScope { of_function: true, params: ["clubs".into()].into_iter().collect(), ..CallScope::default() };
        assert_eq!(reached(&["clubs.kick"], &imports, &scope), ["Internal"]);
    }

    #[test]
    fn an_import_of_a_function_holds_for_its_lines() {
        let within = |source: &'static str, line, end_line| Import { scope: Some(Lines { line, end_line }), ..import(source, &["loadClub"]) };
        let imports = [import("./league", &["loadClub"]), within("./cup", 4, 6), within("./match", 2, 9)];
        assert_eq!(reached(&["loadClub"], &imports, &CallScope::default()), ["CrossFile ./cup E"]);
        assert_eq!(reached(&["loadClub"], &[within("./cup", 6, 7), within("./match", 2, 4)], &CallScope::default()), ["Internal"]);
    }

    #[test]
    fn a_name_that_a_factory_made_reaches_its_module() {
        let made = |source: &'static str, member: Option<&'static str>| VariableAlias::Made {
            source: source.into(),
            factory: Some("useClub".into()),
            member: member.map(Text::from),
        };
        let mut file = FileScope { symbols: ["score".into()].into_iter().collect(), ..FileScope::default() };
        for (name, alias) in [
            ("club", made("./club", None)),
            ("kick", made("./club", Some("shoot"))),
            ("kit", made("", Some("[0]"))),
            ("cup", VariableAlias::Of("./cup".into())),
            ("score", made("./club", None)),
            ("this.club", made("./own", None)),
        ] {
            file.aliases.set(name, alias);
        }
        let scope = CallScope { of_file: Some(&file), ..CallScope::default() };
        let told = [
            "CrossFile ./club useClub I",
            "CrossFile ./club useClub shoot I",
            "CrossFile ./club useClub shoot I",
            "Database useClub E",
            "CrossFile ./cup I",
            "Internal",
            "CrossFile ./own useClub I",
        ];
        assert_eq!(reached(&["club.play", "kick", "kick.now", "kit.save", "cup.draw", "score", "this.club"], &[], &scope), told);
    }

    #[test]
    fn what_is_said_of_a_sure_call_stands_behind_how_sure_it_is() {
        let made = |source: &'static str| VariableAlias::Made { source: source.into(), factory: Some("loadCup".into()), member: Some("relegate".into()) };
        let mut file = FileScope::default();
        file.aliases.set("relegate", made(""));
        file.aliases.set("cup", made("./cup"));
        file.aliases.set("db", made(""));
        let scope = CallScope { of_file: Some(&file), ..CallScope::default() };
        let keys_of = |name: &'static str, confidence| {
            with_tree("", |index| {
                let mut calls = [Call { name: name.into(), confidence, ..Call::default() }];
                classify(index, &mut calls, &[], &scope);
                let mut out = model::Writer::default();
                calls[0].write(&mut out);
                let text = out.finish();
                let mut keys: Vec<_> =
                    ["member", "headMember", "confidence", "via"].into_iter().filter_map(|key| Some((text.find(&format!("\"{key}\":"))?, key))).collect();
                keys.sort_unstable();
                keys.into_iter().map(|(_, key)| key).collect::<Vec<_>>().join(" ")
            })
        };
        assert_eq!(keys_of("relegate", Some("EXTRACTED")), "confidence member via");
        assert_eq!(keys_of("relegate", None), "member via");
        assert_eq!(keys_of("cup.draw", Some("EXTRACTED")), "confidence headMember via");
        assert_eq!(keys_of("cup.draw", None), "headMember confidence via");
        assert_eq!(keys_of("db.save", Some("EXTRACTED")), "confidence headMember via");
        assert_eq!(keys_of("db.save", None), "headMember via confidence");
    }

    #[test]
    fn a_name_tells_a_request_from_a_query() {
        let mut scope = CallScope::default();
        for (name, origin) in [("season", "pool.request"), ("row", "db.club.findUnique")] {
            scope.origins.insert(name.into(), origin.into());
        }
        for (name, kind) in [
            ("fetch", "Request E"),
            ("Axios.get", "Request E"),
            ("bus.send", "Request E"),
            ("pool.request", "Database E"),
            ("pool.map", "Internal"),
            ("clubs.get", "Internal"),
            ("Club.get", "Database E"),
            ("clubRepo.find", "Database E"),
            ("clubMap.findOne", "Internal"),
            ("club.findOne", "Database E"),
            ("club.findByName", "Database E"),
            ("this.save", "Internal"),
            ("this.club.save", "Internal"),
            ("count", "Internal"),
            ("season.input", "Database E"),
            ("row.input", "Internal"),
            ("trpc.club.byId.query", "Request E"),
        ] {
            assert_eq!(reached(&[name], &[], &scope), [kind], "{name}");
        }
    }
}
