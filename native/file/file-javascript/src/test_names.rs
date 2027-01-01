//! Which files are tests by a rule of JavaScript, besides the names that say so in every language.

use js_regex::js_regex;
use model::{has_folder, is_test_folder};

/// `club_spec.js`, `club.cy.ts`, `club.test-d.ts`. A story shows a component with made data, so it is the harness of a tool as
/// a test is.
// port: src/extractors/plugins/javascript/manifest.ts#JS_TEST_PATTERNS@8f6a70c3601a
// port: src/extractors/plugins/javascript/test-command.ts#STORY_FILE@b1af43ccc991
pub fn names_test(path: &str) -> bool {
    js_regex!(r"[._-]spec\.[cm]?[jt]sx?$", "i").test(path)
        || js_regex!(r"[._-]test\.[cm]?[jt]sx?$", "i").test(path)
        || js_regex!(r"\.cy\.[cm]?[jt]sx?$", "i").test(path)
        || js_regex!(r"\.(?:typecheck|test-d)\.[cm]?[jt]sx?$", "i").test(path)
        || js_regex!(r"\.(?:story|stories)\.(?:vue|svelte|[cm]?[jt]sx?)$", "i").test(path)
}

/// Whether a path has a folder of tests above the pages and routes of a router: below them a folder is a part of an address,
/// so `pages/test/index.tsx` is the page `/test`.
// port: src/extractors/plugins/javascript/manifest.ts#JS_FOLDER_ROLE_ROOTS@0a69f70f48bc
// port: src/core/test-file-detector.ts#folderRolePrefix@2709afae14f2
pub fn test_folder_counts(path: &str) -> bool {
    let path = path.replace('\\', "/");
    let roots = [
        js_regex!(r"(?:^|\/)pages\/"),
        js_regex!(r"(?:^|\/)app\/(?=(?:[^/]+\/)*(?:page|layout|route|loading|error|global-error|not-found|template|default)\.[cm]?[jt]sx?$)"),
        js_regex!(r"(?:^|\/)routes\/(?=(?:[^/]+\/)*\+[^/]+$)"),
        js_regex!(r"(?:^|\/)app\/routes\/"),
        js_regex!(r"(?:^|\/)server\/(?:api|routes)\/"),
    ];
    let end = roots.iter().filter_map(|root| root.exec(path.as_str(), 0)).map(|found| found.end()).min();
    has_folder(&path[..end.unwrap_or(path.len())], is_test_folder)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_says_that_a_file_is_a_test() {
        for path in ["club_spec.js", "club-spec.mts", "Club.Test.tsx", "club_test.cjs", "club.cy.ts", "club.typecheck.ts", "club.test-d.ts"] {
            assert!(names_test(path), "{path}");
        }
        for path in ["src/Club.stories.tsx", "src/Club.story.vue", "src/Club.stories.svelte", "src/Club.STORY.mjs"] {
            assert!(names_test(path), "{path}");
        }
        for path in ["inspec.js", "clubtest.js", "club.spec.json", "club.cy.vue", "test-d.ts", "story.tsx", "src/Club.stories.mdx"] {
            assert!(!names_test(path), "{path}");
        }
    }

    #[test]
    fn a_folder_below_the_pages_is_a_part_of_an_address() {
        for path in ["test/club.ts", "tests/pages/club.tsx", "spec\\app\\page.tsx", "src/app/test/kit.ts", "routes/test/club.ts"] {
            assert!(test_folder_counts(path), "{path}");
        }
        for path in [
            "pages/test/index.tsx",
            "src\\pages\\test\\index.tsx",
            "app/test/page.tsx",
            "app/(club)/test/not-found.js",
            "src/routes/test/+page.svelte",
            "app/routes/test/club.tsx",
            "server/api/test/club.ts",
            "server/routes/tests/club.ts",
            "src/club.ts",
        ] {
            assert!(!test_folder_counts(path), "{path}");
        }
    }
}
