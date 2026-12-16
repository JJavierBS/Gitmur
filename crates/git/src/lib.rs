//! Read side of Gitmur: repository handle, refs, commit graph layout, commit and working-tree diffs.

mod changes;
pub mod commit;
pub mod diff;
mod forge;
mod graph;
mod info;
mod refs;
mod repo;
pub mod stash;
mod state;
pub mod status;
mod util;

pub use forge::{BranchColors, branch_color, parse_forge_remote};
pub use graph::GraphEngine;
pub use repo::Repo;
