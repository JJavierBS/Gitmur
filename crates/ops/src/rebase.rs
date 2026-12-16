//! Interactive rebase support. The todo is written by Gitmur and handed to git
//! through `GIT_SEQUENCE_EDITOR`; new messages are injected by a small editor
//! script that looks up the step git is on, so no interactive editor ever opens.

use std::fs;
use std::path::{Path, PathBuf};

use gitmur_model::Result;
use gitmur_model::cli::Git;
use gitmur_model::model::{TodoAction, TodoItem};

use crate::repo;

/// Commits a rebase of HEAD onto `onto` would replay, oldest first, as `pick`s.
pub fn todo(git: &Git, onto: &str) -> Result<Vec<TodoItem>> {
    let onto = repo::resolve_commit(git, onto)?;
    let tip = repo::resolve_commit(git, "HEAD")?;
    Ok(repo::replay_list(git, &onto, &tip)?
        .into_iter()
        .map(|c| TodoItem {
            action: TodoAction::Pick,
            oid: c.oid,
            summary: c.summary,
            message: None,
        })
        .collect())
}

pub(crate) struct Script {
    pub sequence_editor: String,
    pub editor: String,
}

fn script_dir(git: &Git) -> Result<PathBuf> {
    Ok(repo::git_dir(git)?.join("gitmur").join("rebase"))
}

pub(crate) fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn word(a: TodoAction) -> &'static str {
    match a {
        TodoAction::Pick => "pick",
        TodoAction::Reword => "reword",
        TodoAction::Edit => "edit",
        TodoAction::Squash => "squash",
        TodoAction::Fixup => "fixup",
        TodoAction::Drop => "drop",
    }
}

fn is_meld(a: TodoAction) -> bool {
    matches!(a, TodoAction::Squash | TodoAction::Fixup)
}

/// Todo lines as (action, oid).
type Lines = Vec<(TodoAction, String)>;
/// Messages as (oid of the step after which git asks for it, message).
type Messages = Vec<(String, String)>;

/// Final todo lines plus the message to inject at each step.
pub(crate) fn render(items: &[TodoItem]) -> (Lines, Messages) {
    let mut lines: Vec<(TodoAction, String)> =
        items.iter().map(|i| (i.action, i.oid.clone())).collect();
    let mut messages = Vec::new();
    let kept: Vec<usize> = (0..items.len())
        .filter(|&i| items[i].action != TodoAction::Drop)
        .collect();
    let mut k = 0;
    while k < kept.len() {
        let first = kept[k];
        let mut last = first;
        let mut j = k + 1;
        let mut has_squash = false;
        let mut has_meld = false;
        while j < kept.len() && is_meld(items[kept[j]].action) {
            has_meld = true;
            has_squash |= items[kept[j]].action == TodoAction::Squash;
            last = kept[j];
            j += 1;
        }
        let msg = items[first].message.clone();
        if has_meld {
            if let Some(m) = msg {
                if lines[first].0 == TodoAction::Reword {
                    lines[first].0 = TodoAction::Pick;
                }
                if has_squash {
                    messages.push((items[last].oid.clone(), m));
                } else {
                    // A fixup-only group never asks for a message; reword the first commit instead.
                    if lines[first].0 == TodoAction::Pick {
                        lines[first].0 = TodoAction::Reword;
                    }
                    messages.push((items[first].oid.clone(), m));
                }
            }
        } else if let Some(m) = msg
            && matches!(items[first].action, TodoAction::Pick | TodoAction::Reword)
        {
            lines[first].0 = TodoAction::Reword;
            messages.push((items[first].oid.clone(), m));
        }
        k = j;
    }
    (lines, messages)
}

pub(crate) fn prepare_script(git: &Git, items: &[TodoItem]) -> Result<Script> {
    let dir = script_dir(git)?;
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    fs::create_dir_all(&dir)?;
    let (lines, messages) = render(items);
    let mut todo = String::new();
    for (action, oid) in &lines {
        todo.push_str(&format!("{} {oid}\n", word(*action)));
    }
    let todo_path = dir.join("todo");
    fs::write(&todo_path, todo)?;
    for (oid, msg) in &messages {
        let mut m = msg.clone();
        if !m.ends_with('\n') {
            m.push('\n');
        }
        fs::write(dir.join(format!("msg-{oid}")), m)?;
    }
    let editor = write_editor(git, &dir)?;
    Ok(Script {
        sequence_editor: format!("cp {}", sh_quote(&todo_path.to_string_lossy())),
        editor,
    })
}

fn write_editor(git: &Git, dir: &Path) -> Result<String> {
    let done = repo::git_dir(git)?.join("rebase-merge").join("done");
    let script = format!(
        r#"#!/bin/sh
target="$1"
done_file={done}
dir={dir}
[ -f "$done_file" ] || exit 0
oid=$(tail -n 1 "$done_file" | awk '{{print $2}}')
[ -n "$oid" ] || exit 0
for f in "$dir"/msg-*; do
  [ -f "$f" ] || continue
  o=${{f##*/msg-}}
  case "$o" in "$oid"*) cat "$f" > "$target"; exit 0;; esac
done
exit 0
"#,
        done = sh_quote(&done.to_string_lossy()),
        dir = sh_quote(&dir.to_string_lossy()),
    );
    let path = dir.join("editor.sh");
    fs::write(&path, script)?;
    Ok(format!("sh {}", sh_quote(&path.to_string_lossy())))
}

/// Editor for `rebase --continue`: Gitmur's message script while one of its
/// interactive rebases is running, otherwise a no-op that keeps git's message.
pub(crate) fn continue_editor(git: &Git) -> Result<String> {
    let path = script_dir(git)?.join("editor.sh");
    let rebasing = repo::git_dir(git)?.join("rebase-merge").is_dir();
    Ok(if rebasing && path.is_file() {
        format!("sh {}", sh_quote(&path.to_string_lossy()))
    } else {
        "true".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(action: TodoAction, oid: &str, message: Option<&str>) -> TodoItem {
        TodoItem {
            action,
            oid: oid.into(),
            summary: String::new(),
            message: message.map(str::to_string),
        }
    }

    #[test]
    fn squash_group_message_goes_to_last_step() {
        let items = vec![
            item(TodoAction::Pick, "a", Some("combined")),
            item(TodoAction::Squash, "b", None),
            item(TodoAction::Fixup, "c", None),
            item(TodoAction::Reword, "d", Some("new d")),
        ];
        let (lines, msgs) = render(&items);
        assert_eq!(lines[0].0, TodoAction::Pick);
        assert_eq!(
            msgs,
            vec![
                ("c".to_string(), "combined".to_string()),
                ("d".to_string(), "new d".to_string())
            ]
        );
    }

    #[test]
    fn fixup_only_group_rewords_first() {
        let items = vec![
            item(TodoAction::Pick, "a", Some("m")),
            item(TodoAction::Fixup, "b", None),
        ];
        let (lines, msgs) = render(&items);
        assert_eq!(lines[0].0, TodoAction::Reword);
        assert_eq!(msgs, vec![("a".to_string(), "m".to_string())]);
    }

    #[test]
    fn quotes_for_shell() {
        assert_eq!(sh_quote("a'b"), "'a'\\''b'");
    }
}
