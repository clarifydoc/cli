//! Whether the name of a function says that it checks who is calling: `requireLogin` and `getCurrentUser` do, `getProfileByName`
//! and `ensureFeatureEnabled` do not.

use js_regex::js_regex;

/// The words of a name, in small letters.
///
// port: src/extractors/plugins/shared/guard-words.ts#nameWords@845314251829
fn name_words(name: &str) -> Vec<String> {
    let leaf = js_regex!(r"^.*\.").replace(name, "");
    let leaf = js_regex!(r"(?<![?!])[?!]+$").replace(&*leaf, "");
    let parted = js_regex!(r"([a-z0-9])([A-Z])", "g").replace(&*leaf, "$1_$2").to_lowercase();
    parted.split('_').filter(|word| !word.is_empty()).map(str::to_string).collect()
}

/// A caller who may be missing lets everyone in, and a switch asks for no caller.
///
// port: src/extractors/plugins/shared/guard-words.ts#OPTIONAL_WORD@6001f1c39640
// port: src/extractors/plugins/shared/guard-words.ts#SWITCH_WORD@6bd51d53a1f9
fn is_no_check(word: &str) -> bool {
    js_regex!(r"^(?:try|optional|maybe|soft)$").test(word)
        || js_regex!(r"^(?:feature|features|enabled|disabled|available|configured|supported|installed)$").test(word)
}

// port: src/extractors/plugins/shared/guard-words.ts#AUTH_WORD@1c695bd37a4c
fn is_of_access(word: &str) -> bool {
    js_regex!(r"^(?:auth|auths|authn|authz|authori[sz]\w*|authenticat\w*|token|tokens|jwt|oauth2?|bearer|security|secure|scopes?|permissions?|perms?|login|logged|verify|verified|requires?|required|admin|superuser|credentials?|apikey|guard|guarded|protected|signed|signature|access|mfa|otp|totp|sso)$").test(word)
}

/// Words of access say it alone. A user has to be the caller: `current_user`.
///
// port: src/extractors/plugins/shared/guard-words.ts#namesCallerCheck@0b4ed0986956
// port: src/extractors/plugins/shared/guard-words.ts#PRINCIPAL_WORD@69a405370787
// port: src/extractors/plugins/shared/guard-words.ts#CALLER_WORD@895cbea1967d
pub fn names_caller_check(name: &str) -> bool {
    let words = name_words(name);
    let has = |is: fn(&str) -> bool| words.iter().any(|word| is(word));
    let is_user = |word: &str| js_regex!(r"^(?:user|users|account|principal|member|identity|caller)$").test(word);
    let is_caller = |word: &str| js_regex!(r"^(?:current|active|logged|authenticated|authorized|request|requesting|session)$").test(word);
    !has(is_no_check) && (has(is_of_access) || (has(is_user) && has(is_caller)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_says_whether_it_checks_the_caller() {
        assert_eq!(name_words("deps.verifyToken"), ["verify", "token"]);
        assert_eq!(name_words("authorize_member2Club!?"), ["authorize", "member2", "club"]);
        for name in ["requireLogin", "getCurrentUser", "guards.authorize!", "sessionMember", "SSO_check"] {
            assert!(names_caller_check(name), "{name}");
        }
        for name in ["getUserByName", "ensureSsoFeatureEnabled", "tryGetCurrentUser", "listClubs", "maybe_token", ""] {
            assert!(!names_caller_check(name), "{name}");
        }
    }
}
