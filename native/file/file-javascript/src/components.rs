//! The files of the components that routes load, as the project calls them.

use crate::records::{Route, Text};

/// `() => import("@/views/Club.vue")`: the project knows the file by its path. `components` has what the file writes, and the
/// other name.
///
// port: src/core/module-sources.ts#applyAliasesToComponentPaths@d0efc638409b
pub fn rename_components<'t>(components: &[(&'t str, &'t str)], routes: &mut [Route<'t>]) {
    for path in routes.iter_mut().filter_map(|route| route.component_path.as_mut()?.as_mut()) {
        if let Some((_, name)) = components.iter().find(|(written, _)| written == path) {
            *path = Text::Borrowed(name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_component_has_the_name_that_the_project_knows() {
        let route = |path: Option<Option<&'static str>>| Route { component_path: path.map(|path| path.map(Text::Borrowed)), ..Route::default() };
        let mut routes = [route(None), route(Some(None)), route(Some(Some("@/views/Club.vue"))), route(Some(Some("./Car.vue")))];
        rename_components(&[("@/views/Club.vue", "src/views/Club.vue")], &mut routes);
        let paths = routes.map(|route| route.component_path.flatten());
        assert_eq!(paths.each_ref().map(|path| path.as_deref()), [None, None, Some("src/views/Club.vue"), Some("./Car.vue")]);
    }
}
