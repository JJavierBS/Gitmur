//! Shared contract for every Gitmur crate: data model, errors, git CLI runner
//! and the unified-diff parser. Owned by the integrator; other crates depend on it.

pub mod cli;
pub mod error;
pub mod model;
pub mod patch;

pub use error::{Error, Result};
