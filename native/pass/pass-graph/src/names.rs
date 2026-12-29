//! The names of the files.

use model::compare;

/// A file by its number in [`Names`]. It need not be an analyzed one: a graph and a link may name others.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct File(pub u32);

impl File {
    pub fn at(self) -> usize {
        self.0 as usize
    }
}

/// The path of every file that anything names, each once, and the order that `sort()` puts them in.
pub struct Names<'a> {
    paths: Vec<&'a str>,
    /// The files in that order.
    order: Vec<File>,
    /// The place of each file in it.
    ranks: Vec<u32>,
}

impl<'a> Names<'a> {
    pub fn new(paths: Vec<&'a str>) -> Self {
        let mut order: Vec<File> = (0..).take(paths.len()).map(File).collect();
        order.sort_unstable_by(|a, b| compare(paths[a.at()], paths[b.at()]));
        let mut ranks = vec![0; paths.len()];
        for (rank, file) in (0..).zip(&order) {
            ranks[file.at()] = rank;
        }
        Names { paths, order, ranks }
    }

    pub fn len(&self) -> usize {
        self.paths.len()
    }

    pub fn is_empty(&self) -> bool {
        self.paths.is_empty()
    }

    pub fn path(&self, file: File) -> &'a str {
        self.paths[file.at()]
    }

    /// What a file is sorted by where its path decides.
    pub fn rank(&self, file: File) -> u32 {
        self.ranks[file.at()]
    }

    /// The file with this rank.
    pub fn ranked(&self, rank: u32) -> File {
        self.order[rank as usize]
    }

    /// The files as `sort()` puts their paths.
    pub fn sorted(&self, files: &[File]) -> Vec<File> {
        let mut files = files.to_vec();
        files.sort_unstable_by_key(|file| self.rank(*file));
        files
    }
}
