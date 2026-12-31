//! What several readers of a file ask for.

use std::cell::OnceCell;
use std::rc::Rc;

use file_program::{Forms, Import};

use crate::imports;
use crate::own_servers::OwnServers;
use crate::rust_code::RustCode;
use crate::state_wrappers::Used;

/// Each part is read when the first of them asks.
pub struct Once<'t> {
    pub forms: &'t Forms<'t>,
    imports: OnceCell<Vec<Import<'t>>>,
    used: OnceCell<Option<Used<'t>>>,
    code: OnceCell<Rc<RustCode<'t>>>,
    servers: OnceCell<Option<OwnServers<'t>>>,
}

impl<'t> Once<'t> {
    pub fn new(forms: &'t Forms<'t>) -> Self {
        Once { forms, imports: OnceCell::new(), used: OnceCell::new(), code: OnceCell::new(), servers: OnceCell::new() }
    }

    pub fn imports(&self) -> &[Import<'t>] {
        self.imports.get_or_init(|| imports::imports(self.forms))
    }

    pub fn used(&self) -> Option<&Used<'t>> {
        self.used.get_or_init(|| Used::of(self)).as_ref()
    }

    pub fn code(&self) -> &Rc<RustCode<'t>> {
        self.code.get_or_init(|| Rc::new(RustCode::of(self.forms)))
    }

    pub fn servers(&self) -> Option<&OwnServers<'t>> {
        self.servers.get_or_init(|| OwnServers::of(self)).as_ref()
    }
}
