use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not a git repository: {0}")]
    NotARepo(String),
    #[error("git failed: {0}")]
    Git(String),
    #[error("{0}")]
    Invalid(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("clearance expired or unknown; plan the operation again")]
    StaleClearance,
    #[error("blocked: {0}")]
    Blocked(String),
    #[error("no account for {0}; add a token in Settings")]
    NoAccount(String),
    #[error("network: {0}")]
    Network(String),
    #[error("forge api: {0}")]
    Forge(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("storage: {0}")]
    Storage(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Errors cross IPC as `{ kind, message }`.
impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let kind = match self {
            Error::NotARepo(_) => "notARepo",
            Error::Git(_) => "git",
            Error::Invalid(_) => "invalid",
            Error::NotFound(_) => "notFound",
            Error::StaleClearance => "staleClearance",
            Error::Blocked(_) => "blocked",
            Error::NoAccount(_) => "noAccount",
            Error::Network(_) => "network",
            Error::Forge(_) => "forge",
            Error::Io(_) => "io",
            Error::Storage(_) => "storage",
        };
        let mut st = s.serialize_struct("Error", 2)?;
        st.serialize_field("kind", kind)?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}
