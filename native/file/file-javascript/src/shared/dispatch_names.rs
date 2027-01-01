//! How the names of tags are compared.

/// `ClubCard` and `club-card` are one tag, `itemClick` and `item-click` one event.
///
// port: src/extractors/plugins/javascript/dispatch.ts#tagKey@869798e4d9a3
pub fn tag_key(name: &str) -> String {
    name.to_lowercase().replace('-', "")
}

#[cfg(test)]
mod tests {
    use super::tag_key;

    #[test]
    fn a_tag_has_one_name_however_it_is_written() {
        assert_eq!(["ClubCard", "club-card", "clubCard-", ""].map(tag_key), ["clubcard", "clubcard", "clubcard", ""]);
    }
}
