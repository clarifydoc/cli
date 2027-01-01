//! All that follows from where a file lies.

use js_regex::js_regex;

use crate::index::Index;
use crate::records::{Analysis, Route, RouteFact};
use crate::routes::astro_middleware::astro_middleware_fact;
use crate::routes::file_routes::{self, Place};
use crate::routes::next_middleware::next_middleware_fact;
use crate::routes::render_mode::render_mode_fact;

/// Or the paths of the files that are needed first.
///
// port: src/extractors/plugins/javascript/routes/placed-routes.ts#placedRoutes@7c5f50f0840c
pub fn placed_routes<'t>(index: &Index<'t>, analysis: &Analysis<'t>) -> Result<PlacedRoutes<'t>, Vec<String>> {
    let Some(path) = index.file.scoped_path else { return Ok(PlacedRoutes::default()) };
    let path = path.replace('\\', "/");
    let place = Place { path: &path, frameworks: index.file.frameworks };
    let mut routes = file_routes::next_routes(index, place, analysis);
    routes.extend(file_routes::nuxt_server_route(index, place, analysis));
    routes.extend(file_routes::svelte_kit_routes(index, place, analysis));
    routes.extend(file_routes::astro_routes(index, place, analysis));
    routes.extend(file_routes::expo_routes(place, analysis));
    routes.extend(file_routes::react_router_config(index, place));
    if place.is_in("remix") || (place.is_in("react-router-framework") && uses_flat_routes(index, &path)?) {
        routes.extend(file_routes::flat_routes(place, analysis));
    }
    let facts = [
        file_routes::trpc_endpoint_fact(index, place),
        next_middleware_fact(index, place),
        astro_middleware_fact(index, place),
        render_mode_fact(index, place),
    ];
    Ok(PlacedRoutes { routes, facts: facts.into_iter().flatten().collect() })
}

/// Whether the names of the files are the routes of the project: its `app/routes.ts` calls `flatRoutes()`. Of the files that can
/// be the configuration the first that is there says it.
///
// port: src/extractors/plugins/javascript/routes/placed-routes.ts#usesFlatRoutes@5a54911177d9
fn uses_flat_routes(index: &Index, path: &str) -> Result<bool, Vec<String>> {
    if !js_regex!(r"^(?:app|src)\/routes\/").test(path) {
        return Ok(false);
    }
    let whole = index.file.path.replace('\\', "/");
    let Some(root) = whole.strip_suffix(path) else { return Ok(false) };
    let folder = path.split('/').next().unwrap_or_default();
    let configs = ["ts", "js", "mts", "mjs"].map(|ending| [root, folder, "/routes.", ending].concat());
    for config in &configs {
        match index.file.other(config) {
            Some(Some(text)) => return Ok(js_regex!(r"\bflatRoutes\s*\(").test(text)),
            Some(None) => {}
            None => return Err(configs.iter().filter(|config| index.file.other(config).is_none()).cloned().collect()),
        }
    }
    Ok(false)
}

#[derive(Default)]
pub struct PlacedRoutes<'t> {
    pub routes: Vec<Route<'t>>,
    pub facts: Vec<RouteFact<'t>>,
}

#[cfg(test)]
mod tests {
    use file_core::{File, OtherFile};

    use super::*;
    use crate::{read, Grammar};

    /// The paths of the routes, or the files that are asked for.
    fn paths(path: &str, frameworks: &[&str], other_files: &[OtherFile]) -> Result<Vec<String>, Vec<String>> {
        let scoped_path = path.strip_prefix("league/");
        let file = File { path, scoped_path, frameworks, other_files, ..File::default() };
        let tree = read(Grammar::Tsx, "export default function Club() {}").unwrap();
        let index = Index::new(&file, &tree, "typescript", false);
        placed_routes(&index, &Analysis::default()).map(|placed| placed.routes.iter().map(|route| route.path.to_string()).collect())
    }

    #[test]
    fn the_configuration_of_the_project_says_whether_names_are_routes() {
        let of = |other_files: &[OtherFile]| paths("league/app/routes/clubs.$id.tsx", &["react-router-framework"], other_files);
        let configs = ["ts", "js", "mts", "mjs"].map(|ending| ["league/app/routes.", ending].concat());
        let there = |at: usize, text| OtherFile { path: &configs[at], text };
        assert_eq!(of(&[]), Err(configs.to_vec()));
        assert_eq!(of(&[there(0, None)]), Err(configs[1..].to_vec()));
        // The first that is there decides, and a file behind it is not asked for.
        assert_eq!(of(&[there(0, None), there(1, Some("export default []"))]), Ok(Vec::new()));
        let none = |at| there(at, None);
        assert_eq!(of(&[none(0), none(1), none(2), none(3)]), Ok(Vec::new()));
        // It says so, but the file exports no page as far as is known.
        assert_eq!(of(&[there(0, Some("export default flatRoutes ()"))]), Ok(Vec::new()));
    }

    #[test]
    fn a_file_of_no_routes_asks_for_nothing() {
        assert_eq!(paths("league/app/clubs.$id.tsx", &["react-router-framework"], &[]), Ok(Vec::new()));
        assert_eq!(paths("league/app/routes/clubs.$id.tsx", &["remix"], &[]), Ok(Vec::new()));
        assert_eq!(paths("league/app/clubs/[id]/page.tsx", &["nextjs"], &[]), Ok(vec!["/clubs/:id".to_string()]));
        assert_eq!(paths("garage/app/clubs/page.tsx", &["nextjs"], &[]), Ok(Vec::new()));
    }
}
