//! The module that reads the files of the languages without a grammar (`file-module` says how a file goes in and comes out).

use file_module::{Language, Open};

#[cfg(feature = "trial")]
mod trial;

/// The languages by the number a file is asked for with.
pub fn languages() -> impl Iterator<Item = Language> {
    let languages = file_stylesheet::LANGUAGES.into_iter().chain(file_graphql::LANGUAGES).chain(file_openapi::LANGUAGES);
    #[cfg(feature = "trial")]
    let languages = languages.chain(trial::LANGUAGES);
    languages
}

/// The reader of the module.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(languages())
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::Answer;
    use file_module::Reader;

    #[test]
    fn a_file_is_read() {
        let mut reader = Reader::of(languages());
        assert!(reader.begin("league/kit\tleague\n").unwrap().starts_with("scss\nsass\nless\ngraphql"));
        assert_eq!(reader.read(0, "\n"), Err("nothing was said of the files of scss".to_string()));
        reader.tell(0, true, "").unwrap();
        let answer = reader.read(0, "path 6\na.scssproject 4\nroot\n@use 'league/kit';\n@import 'club';\n@mixin lap($a) { @include kit.goal; }").unwrap();
        let Answer::Json(json) = answer else { panic!("a stylesheet is read") };
        assert!(json.contains(r#""source":"./league/kit","specifiers":["kit"],"isDefault":false"#), "{json}");
    }

    #[test]
    fn what_cannot_be_read_is_an_error() {
        let mut reader = Reader::of(languages());
        assert!(reader.begin("league").is_err());
        assert!(reader.tell(99, true, "").is_err());
        reader.tell(0, true, "").unwrap();
        assert!(reader.read(99, "\n").is_err());
        assert!(reader.read(0, "a.scss").is_err());
        assert!(reader.read(0, "owner 4\nclub\n").is_err());
    }
}
