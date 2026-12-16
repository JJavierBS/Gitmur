use gitmur_model::Error;

pub(crate) fn gix_err(e: impl std::fmt::Display) -> Error {
    Error::Git(e.to_string())
}

/// Runs git with `--no-optional-locks` so reads never contend with the user's own git commands.
pub(crate) fn read_git(git: &gitmur_model::cli::Git, args: &[&str]) -> gitmur_model::Result<String> {
    let mut full = vec!["--no-optional-locks"];
    full.extend_from_slice(args);
    git.run(&full)
}

pub(crate) fn short(oid: &str) -> String {
    oid.chars().take(7).collect()
}
