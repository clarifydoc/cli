//! The frameworks that a file uses, told by what it imports.

use lookup::LookupMap;

/// The packages that tell of a framework, in the order the languages state them.
#[derive(Default)]
pub struct FrameworkHints {
    names: Vec<String>,
    /// The place of a package among the hints, and of its framework in `names`.
    packages: LookupMap<String, (usize, usize)>,
}

impl FrameworkHints {
    /// A line for each package: its name, a tab and the framework.
    pub fn read(lines: &str) -> Result<Self, String> {
        let mut hints = FrameworkHints::default();
        for (n, line) in lines.lines().enumerate() {
            let (package, framework) = line.split_once('\t').ok_or_else(|| format!("{line:?} names no framework"))?;
            let name = hints.names.iter().position(|name| name == framework).unwrap_or_else(|| {
                hints.names.push(framework.to_string());
                hints.names.len() - 1
            });
            hints.packages.insert(package.to_string(), (n, name));
        }
        Ok(hints)
    }

    /// The frameworks of a file with these imports, each once: the one of the package itself, else those of every package
    /// that the import names a part of (`club/kit`, `club.kit`).
    ///
    // port: src/extractors/registry.ts#inferFileFrameworks@f12266d1581b
    pub fn of<'s>(&self, sources: impl Iterator<Item = &'s str>) -> Vec<&str> {
        let mut found = Vec::new();
        for source in sources {
            let mut hits: Vec<(usize, usize)> = match self.packages.get(source) {
                Some(hit) => vec![*hit],
                None => source.match_indices(['/', '.']).filter_map(|(end, _)| self.packages.get(&source[..end]).copied()).collect(),
            };
            hits.sort_unstable();
            for (_, name) in hits {
                let name = self.names[name].as_str();
                if !found.contains(&name) {
                    found.push(name);
                }
            }
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_import_tells_the_framework() {
        let hints = FrameworkHints::read("league/cup\tcup\nleague\tleague\ngarage\tcup\n").unwrap();
        assert_eq!(hints.of(["league"].into_iter()), ["league"]);
        assert_eq!(hints.of(["league/cup/kit"].into_iter()), ["cup", "league"]);
        assert_eq!(hints.of(["garage.kit", "league.kit", "leagues", "./league"].into_iter()), ["cup", "league"]);
        assert!(FrameworkHints::read("league").is_err());
    }
}
