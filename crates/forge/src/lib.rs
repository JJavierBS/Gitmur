//! Forge integration: GitHub and Bitbucket Cloud clients, keychain-backed accounts and the
//! SQLite store (recent repos, settings, offline list cache, PR seen-state).
//! See docs/ARCHITECTURE.md for this crate's scope.

pub mod accounts;
pub mod bitbucket;
pub mod branch;
pub mod cache;
mod derive;
mod forges;
pub mod github;
pub mod http;
pub mod store;
mod timefmt;
mod urlenc;

pub use accounts::{KeyringSecrets, MemorySecrets, SecretStore};
pub use branch::suggest_branch_name;
pub use forges::{Forges, Platform};
pub use http::{BoxFuture, HttpRequest, HttpResponse, Method, ReqwestTransport, Transport};
pub use store::Store;
