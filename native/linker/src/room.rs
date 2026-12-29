//! The memory of the module grows by half of itself.
//!
//! The allocator of the standard library asks for some 64 KB at a time. V8 counts every step as new memory outside its
//! heap, and enough of them make it collect all of that heap again: on a large project some twenty times while it links.
//! So where an allocation has made the memory larger, half as much again is taken and given back at once. The
//! allocator keeps that room for what comes next. A page that nobody has written takes no memory of the machine yet.

use std::alloc::{GlobalAlloc, Layout, System};
use std::arch::wasm32::memory_size;
use std::hint::black_box;

/// A page of WebAssembly is 64 KB.
const HALF_A_PAGE: usize = 1 << 15;

/// The allocator of the standard library, with room.
struct Roomy;

#[global_allocator]
static ROOMY: Roomy = Roomy;

/// Allocates, and makes room when the memory has grown for it.
fn with_room(allocate: impl FnOnce() -> *mut u8) -> *mut u8 {
    let before = memory_size::<0>();
    let block = allocate();
    let pages = memory_size::<0>();
    if pages > before {
        // Where the module cannot have so much, it goes on without: a block of 2 GB has no layout, and what passes 4 GB is
        // null. The next allocation gets what it needs or not, as without all this.
        if let Ok(layout) = Layout::from_size_align(pages * HALF_A_PAGE, 1) {
            // SAFETY: the size is not zero, since the memory has a page at least. The block goes back to the allocator it
            // came from, with its layout, and nobody else has seen it. `black_box` keeps the compiler from leaving out a
            // block that nothing uses.
            unsafe {
                let room = black_box(System.alloc(layout));
                if !room.is_null() {
                    System.dealloc(room, layout);
                }
            }
        }
    }
    block
}

// SAFETY: every block is one of `System`, made and given back with what the caller hands over. What `with_room` does beside
// that touches no block of the caller, and it neither panics nor allocates through this allocator.
unsafe impl GlobalAlloc for Roomy {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        with_room(|| System.alloc(layout))
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        with_room(|| System.alloc_zeroed(layout))
    }

    unsafe fn realloc(&self, block: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        with_room(|| System.realloc(block, layout, size))
    }

    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        System.dealloc(block, layout)
    }
}
