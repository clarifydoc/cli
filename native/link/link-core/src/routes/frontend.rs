use link_api::{NumberMap, NumberTable, Run};
use model::{RouteInfoKind, Str};

/// The sub-projects that are a frontend: no file of theirs declares a route of an API or starts a server, and in a third of
/// their code files or more there is a page, a screen or a part of one. What the row of a contract names there is a client. A
/// page beside a dozen files without one is a server whose routes nobody read. A contract states an API and serves none.
// port: src/core/symbol-linker.ts#frontendProjectIds@c9abbc5e78d4
pub(super) fn frontend_project_ids(run: &Run) -> NumberMap<Str, ()> {
    #[derive(Default)]
    struct Project {
        serves: bool,
        files: usize,
        shown: usize,
    }
    let model = run.model();
    let mut projects: NumberTable<Str, Project> = NumberTable::default();
    for analysis in run.files() {
        let project = projects.get_or_set(analysis.project_id, Project::default);
        let has_route = |kind| analysis.routes.of(model).iter().any(|route| route.kind == kind);
        if !run.states(analysis.language, |stated| stated.api_contract) {
            project.serves |= has_route(RouteInfoKind::Api) || analysis.server_listens(model).is_some_and(|starts| !starts.is_empty());
            project.files += 1;
        }
        let shows = !analysis.screens.is_empty() || !analysis.sub_components.is_empty() || !analysis.interactive_elements.is_empty();
        let shows = shows || has_route(RouteInfoKind::Frontend) || analysis.ui_components(model).is_some_and(|parts| !parts.is_empty());
        project.shown += usize::from(shows);
    }
    let is_frontend = |project: &Project| !project.serves && project.shown > 0 && project.shown * 3 >= project.files;
    let mut frontends = NumberMap::default();
    for (id, _) in projects.rows().iter().filter(|(_, project)| is_frontend(project)) {
        frontends.insert(*id, ());
    }
    frontends
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{route, routes, with_project};
    use crate::tests::list;

    fn is_frontend(files: &[(&str, &[String])]) -> bool {
        with_project(files, |cx| {
            let frontends = frontend_project_ids(cx.run);
            frontends.contains_key(&cx.run.files()[0].project_id)
        })
    }

    fn page() -> String {
        routes(&[route("GET /", 1, "").replace(r#""api""#, r#""frontend""#)])
    }

    #[test]
    fn a_project_with_pages_that_serves_nothing_is_a_frontend() {
        let part = r#"{"name":"Table","line":1}"#;
        for shows in [page(), list("uiComponents", &[part]), list("subComponents", &[r#"{"name":"Table"}"#])] {
            assert!(is_frontend(&[("web/Page.java", &[shows])]));
        }
        assert!(!is_frontend(&[("web/Page.java", &[])]));
        assert!(!is_frontend(&[("web/club.yaml", &[])]), "a project of contracts alone");
        assert!(!is_frontend(&[("web/Page.java", &[list::<&str>("uiComponents", &[])])]));
        assert!(!is_frontend(&[("web/Page.java", &[]), ("other/Page.java", &[page()])]), "another project has the page");
    }

    #[test]
    fn a_project_that_serves_is_none() {
        let api = routes(&[route("GET /clubs", 1, "")]);
        assert!(!is_frontend(&[("web/Page.java", &[page()]), ("web/Clubs.java", std::slice::from_ref(&api))]));
        assert!(!is_frontend(&[("web/Page.java", &[page()]), ("web/Main.java", &[list("serverListens", &[r#"{"line":1}"#])])]));
        assert!(is_frontend(&[("web/Page.java", &[page()]), ("web/club.yaml", &[api])]), "a contract serves nothing");
    }

    #[test]
    fn a_third_of_the_files_shows_something() {
        let page = [page()];
        let with = |others: usize| {
            let names: Vec<String> = (0..others).map(|at| format!("web/Club{at}.java")).collect();
            let mut files: Vec<(&str, &[String])> = vec![("web/Page.java", &page), ("web/club.yaml", &[])];
            files.extend(names.iter().map(|name| (name.as_str(), &[][..])));
            is_frontend(&files)
        };
        assert!(with(2));
        assert!(!with(3), "a page beside handlers that nobody read");
    }
}
