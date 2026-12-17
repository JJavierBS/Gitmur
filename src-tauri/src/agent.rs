//! Builds the command that asks the user's own coding agent about the repository. The app only
//! starts it in a terminal: it never reads an agent's sign-in, talks to its service or looks inside
//! its conversations.

use std::path::{Path, PathBuf};

use gitmur_model::{Error, Result};

const PROMPT: &str = "{prompt}";

/// Splits a command line into words, honoring quotes and backslashes but nothing else a shell does.
fn words(command: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut chars = command.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some('\''), _) => word.get_or_insert_default().push(c),
            (_, '\\') => word.get_or_insert_default().extend(chars.next()),
            (Some(_), _) => word.get_or_insert_default().push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            (None, _) if c.is_whitespace() => out.extend(word.take()),
            (None, _) => word.get_or_insert_default().push(c),
        }
    }
    if quote.is_some() {
        return Err(Error::Invalid("the agent command in Settings has an unclosed quote".into()));
    }
    out.extend(word);
    Ok(out)
}

/// The command from Settings with the question in place, or at the end when it has no `{prompt}`.
fn arguments(command: &str, prompt: &str) -> Result<Vec<String>> {
    let mut args = words(command)?;
    if args.is_empty() {
        return Err(Error::Invalid("no agent command is set; add one in Settings".into()));
    }
    if args.iter().any(|a| a.contains(PROMPT)) {
        args.iter_mut().for_each(|a| *a = a.replace(PROMPT, prompt));
    } else {
        args.push(prompt.to_string());
    }
    Ok(args)
}

/// Where Claude Code documents that it keeps the conversations of a folder.
fn claude_conversations(repo: &Path, home: &Path, config: Option<PathBuf>) -> PathBuf {
    let name: String = repo.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    config.unwrap_or_else(|| home.join(".claude")).join("projects").join(name)
}

/// `claude --continue` fails in a folder without conversations, so there it starts a new one.
fn start_fresh_if_needed(args: &mut Vec<String>, conversations: &Path) {
    let is_claude = Path::new(&args[0]).file_name().is_some_and(|n| n == "claude");
    // Longer folder names get a hash we do not compute; assume those have a conversation.
    let known = conversations.file_name().is_some_and(|n| n.len() <= 200);
    if is_claude && known && !has_conversation(conversations) {
        args.retain(|a| !matches!(a.as_str(), "--continue" | "-c" | "--fork-session"));
    }
}

fn has_conversation(dir: &Path) -> bool {
    std::fs::read_dir(dir).into_iter().flatten().flatten().any(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
}

pub fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// The same for a question that starts a conversation of its own.
pub fn fresh_command_line(command: &str, prompt: &str) -> Result<String> {
    Ok(arguments(command, prompt)?.iter().map(|a| quoted(a)).collect::<Vec<_>>().join(" "))
}

/// The command for the user's login shell, which knows where their agent is installed.
pub fn command_line(repo: &Path, command: &str, prompt: &str) -> Result<String> {
    let mut args = arguments(command, prompt)?;
    let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    let config = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from);
    start_fresh_if_needed(&mut args, &claude_conversations(repo, &home, config));
    Ok(args.iter().map(|a| quoted(a)).collect::<Vec<_>>().join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEFAULT: &str = "claude --continue --fork-session {prompt}";

    #[test]
    fn puts_the_question_in_one_argument() {
        assert_eq!(arguments(DEFAULT, "why? 'x' $(rm)").unwrap(), ["claude", "--continue", "--fork-session", "why? 'x' $(rm)"]);
        assert_eq!(arguments("codex", "why?").unwrap(), ["codex", "why?"]);
        assert_eq!(arguments(r#""/my apps/agent" --ask="{prompt}" a\ b"#, "q").unwrap(), ["/my apps/agent", "--ask=q", "a b"]);
        assert!(arguments("  ", "q").is_err());
        assert!(arguments("agent 'open", "q").is_err());
    }

    #[test]
    fn continues_only_when_there_is_a_conversation() {
        let home = tempfile::tempdir().unwrap();
        let dir = claude_conversations(Path::new("/home/me/my_app.v2"), home.path(), None);
        assert!(dir.ends_with(".claude/projects/-home-me-my-app-v2"));
        let mut args = arguments(DEFAULT, "q").unwrap();
        start_fresh_if_needed(&mut args, &dir);
        assert_eq!(args, ["claude", "q"]);

        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("id.jsonl"), "").unwrap();
        let mut args = arguments(DEFAULT, "q").unwrap();
        start_fresh_if_needed(&mut args, &dir);
        assert_eq!(args.len(), 4);
        let mut other = arguments("other --continue", "q").unwrap();
        start_fresh_if_needed(&mut other, Path::new("/none"));
        assert_eq!(other, ["other", "--continue", "q"]);
    }
}
