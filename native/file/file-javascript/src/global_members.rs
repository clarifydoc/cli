//! Members that a file gives to an object of all files.

use js_regex::js_regex;

use crate::index::Index;
use crate::records::GlobalMember;

/// The members that a module gives to every instance of a component, each with the name it assigns:
/// `app.config.globalProperties.$season = season`, `Vue.prototype.$season = season`.
///
// port: src/extractors/plugins/javascript/global-members.ts#extractGlobalMembers@068e7327440b
// port: src/extractors/plugins/javascript/global-members.ts#GLOBAL_MEMBER_RE@0adffdfbebac
pub fn extract_global_members<'t>(index: &Index<'t>) -> Vec<GlobalMember<'t>> {
    let text = index.text;
    if !text.contains("globalProperties") && !text.contains("Vue.prototype") {
        return Vec::new();
    }
    let assigned = js_regex!(r"(?:\.config\.globalProperties|\bVue\.prototype)\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$", "gm");
    let member =
        |found: js_regex::Match<'t>| Some(GlobalMember { name: found.get(1)?.into(), binding: found.get(2)?.into(), line: index.line_of(found.start()) });
    assigned.match_all(text).filter_map(member).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_member_of_every_component_is_assigned_a_name() {
        let text =
            "// é\napp.config.globalProperties.$season = season;\nVue.prototype.$club =\n  club\nVue.prototype.$goals = count();\nMyVue.prototype.$x = x";
        with_tree(text, |index| {
            let members: Vec<_> = extract_global_members(index).into_iter().map(|member| (member.name, member.binding, member.line)).collect();
            assert_eq!(members, [("$season".into(), "season".into(), 2), ("$club".into(), "club".into(), 3)]);
        });
    }
}
