//! Writes for Gitmur: every change to refs, the index or the working tree is
//! planned into a [`Clearance`](gitmur_model::model::Clearance) with an honest
//! read-back, executed only after the user agrees, and journaled for undo.
//! Uses the system git CLI only. See docs/ARCHITECTURE.md.

mod backup;
mod exec;
mod fingerprint;
mod ids;
mod lines;
mod ops;
mod plan;
mod repo;
mod sim;

pub mod conflict;
pub mod edit;
pub mod former;
pub mod journal;
pub mod rebase;
pub mod staging;

pub use ops::{CLEARANCE_TTL, ExecResult, Ops};
