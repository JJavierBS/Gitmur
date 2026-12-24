//! IPC commands. Names and argument names match `src/ipc/api.ts`; Tauri maps the camelCase
//! arguments the UI sends to the snake_case parameters here.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use gitmur_git::{commit as git_commit, diff as git_diff, stash as git_stash, status as git_status};
use gitmur_model::model::*;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::customize::Customization;
use crate::terminal::Output;
use crate::window::open_terminal;
use gitmur_model::{Error, Result};

use crate::forge_ctx;
use crate::merge;
use crate::state::{AppState, blocking};
use crate::watcher;

type St<'a> = State<'a, AppState>;

#[derive(Serialize, Clone)]
struct Progress {
    line: String,
}

fn emit_progress(app: &AppHandle, line: &str) {
    let _ = app.emit("op-progress", Progress { line: line.to_string() });
}

fn diff_context(s: &AppState) -> u32 {
    s.store.settings().map(|s| s.diff_context_lines).unwrap_or(3)
}

// ---------------------------------------------------------------- repository

/// Registers a freshly opened repo: recents, menu, watcher. Returns its info.
fn register(app: &AppHandle, s: &AppState, requested: &str, repo: &gitmur_git::Repo) -> Result<RepoInfo> {
    let info = repo.info()?;
    s.remember(requested, repo);
    if let Err(e) = s.store.add_recent(&info.path, &info.name) {
        tracing::warn!("could not record recent repo: {e}");
    }
    if !s.has_watcher(repo) {
        s.set_watcher(repo, watcher::start(app.clone(), repo.clone(), s.graph.clone()));
    }
    if let Ok(recents) = s.store.recent_repos()
        && let Ok(menu) = crate::menu::build(app, &recents)
    {
        let _ = app.set_menu(menu);
    }
    Ok(info)
}

#[tauri::command]
pub async fn open_repo(app: AppHandle, state: St<'_>, path: String) -> Result<RepoInfo> {
    let s = state.inner().clone();
    blocking(move || {
        let repo = gitmur_git::Repo::open(Path::new(&path))?;
        if let Err(e) = gitmur_ops::former::adopt(&repo.git()) {
            tracing::warn!("could not take over the former undo history: {e}");
        }
        register(&app, &s, &path, &repo)
    })
    .await
}

#[tauri::command]
pub async fn init_repo(app: AppHandle, state: St<'_>, path: String) -> Result<RepoInfo> {
    let s = state.inner().clone();
    blocking(move || {
        let repo = gitmur_git::Repo::init(Path::new(&path))?;
        register(&app, &s, &path, &repo)
    })
    .await
}

#[tauri::command]
pub async fn clone_repo(app: AppHandle, state: St<'_>, url: String, dest: String) -> Result<RepoInfo> {
    let s = state.inner().clone();
    blocking(move || {
        let repo = gitmur_git::Repo::clone_url(&url, Path::new(&dest), &mut |line| emit_progress(&app, line))?;
        register(&app, &s, &dest, &repo)
    })
    .await
}

/// Not part of `api.ts`: lets the UI release the handle and watcher of a closed repo tab.
#[tauri::command]
pub fn close_repo(state: St<'_>, repo: String) {
    state.close(&repo);
}

#[tauri::command]
pub async fn repo_info(state: St<'_>, repo: String) -> Result<RepoInfo> {
    let s = state.inner().clone();
    blocking(move || s.repo(&repo)?.info()).await
}

#[tauri::command]
pub async fn list_refs(state: St<'_>, repo: String) -> Result<Vec<RefInfo>> {
    let s = state.inner().clone();
    blocking(move || s.repo(&repo)?.refs()).await
}

#[tauri::command]
pub async fn graph_chunk(state: St<'_>, repo: String, scope: GraphScope, start: u32, count: u32) -> Result<GraphChunk> {
    let s = state.inner().clone();
    blocking(move || s.graph.chunk(&s.repo(&repo)?, scope, start, count)).await
}

#[tauri::command]
pub async fn graph_lines(state: St<'_>, repo: String, scope: GraphScope, start: u32, count: u32) -> Result<LineChunk> {
    let s = state.inner().clone();
    blocking(move || s.graph.lines(&s.repo(&repo)?, scope, start, count)).await
}

#[derive(Serialize)]
pub struct SearchHit {
    row: u32,
    oid: Oid,
}

#[tauri::command]
pub async fn search_commits(
    state: St<'_>,
    repo: String,
    scope: GraphScope,
    query: String,
    limit: u32,
) -> Result<Vec<SearchHit>> {
    let s = state.inner().clone();
    blocking(move || {
        let hits = s.graph.search(&s.repo(&repo)?, scope, &query, limit)?;
        Ok(hits.into_iter().map(|(row, oid)| SearchHit { row, oid }).collect())
    })
    .await
}

#[tauri::command]
pub async fn row_of_commit(state: St<'_>, repo: String, scope: GraphScope, oid: Oid) -> Result<Option<u32>> {
    let s = state.inner().clone();
    blocking(move || s.graph.row_of(&s.repo(&repo)?, scope, &oid)).await
}

#[tauri::command]
pub async fn commit_detail(state: St<'_>, repo: String, oid: Oid) -> Result<CommitDetail> {
    let s = state.inner().clone();
    blocking(move || git_commit::detail(&s.repo(&repo)?, &oid)).await
}

#[tauri::command]
pub async fn commit_file_diff(state: St<'_>, repo: String, oid: Oid, path: String) -> Result<FileDiff> {
    let s = state.inner().clone();
    blocking(move || git_commit::file_diff(&s.repo(&repo)?, &oid, &path, diff_context(&s))).await
}

// ---------------------------------------------------------------- working tree

#[tauri::command]
pub async fn working_status(state: St<'_>, repo: String) -> Result<WorkingStatus> {
    let s = state.inner().clone();
    blocking(move || git_status::working_status(&s.repo(&repo)?)).await
}

#[tauri::command]
pub async fn working_diff(state: St<'_>, repo: String, path: String, source: DiffSource) -> Result<FileDiff> {
    let s = state.inner().clone();
    blocking(move || git_diff::working_diff(&s.repo(&repo)?, &path, source, gitmur_ops::staging::DEFAULT_CONTEXT)).await
}

/// Runs a journaled write against the repo and invalidates the graph afterwards.
async fn write<T: Send + 'static>(
    state: &St<'_>,
    repo: String,
    f: impl FnOnce(&gitmur_model::cli::Git) -> Result<T> + Send + 'static,
) -> Result<T> {
    let s = state.inner().clone();
    blocking(move || {
        let r = s.repo(&repo)?;
        let out = f(&r.git());
        s.after_write(&r);
        out
    })
    .await
}

/// Opens the agent from Settings in a terminal of the window. `on_output` receives raw bytes, then
/// one JSON object with the exit code.
#[tauri::command]
pub async fn ask_agent(state: St<'_>, repo: String, prompt: String, cols: u16, rows: u16, on_output: Channel<InvokeResponseBody>) -> Result<u32> {
    let s = state.inner().clone();
    blocking(move || {
        let repo = s.repo(&repo)?;
        let line = crate::agent::command_line(repo.workdir(), &s.store.settings()?.agent_command, &prompt)?;
        s.terminals.open(repo.workdir(), &line, cols, rows, move |o| {
            let _ = on_output.send(match o {
                Output::Bytes(b) => InvokeResponseBody::Raw(b),
                Output::Ended(code) => InvokeResponseBody::Json(format!("{{\"ended\":{code}}}")),
            });
        })
    })
    .await
}

#[tauri::command]
pub async fn terminal_write(state: St<'_>, id: u32, data: String) -> Result<()> {
    let s = state.inner().clone();
    blocking(move || s.terminals.write(id, &data)).await
}

#[tauri::command]
pub async fn terminal_resize(state: St<'_>, id: u32, cols: u16, rows: u16) -> Result<()> {
    state.terminals.resize(id, cols, rows)
}

#[tauri::command]
pub async fn terminal_close(state: St<'_>, id: u32) -> Result<()> {
    state.terminals.close(id);
    Ok(())
}

#[tauri::command]
pub async fn open_file(state: St<'_>, repo: String, path: String, source: DiffSource) -> Result<EditableFile> {
    let s = state.inner().clone();
    blocking(move || gitmur_ops::edit::open(&s.repo(&repo)?.git(), &path, source)).await
}

#[tauri::command]
pub async fn save_file(state: St<'_>, repo: String, path: String, text: String, version: String, source: DiffSource) -> Result<EditableFile> {
    write(&state, repo, move |g| gitmur_ops::edit::save(g, &path, &text, &version, source)).await
}

#[tauri::command]
pub async fn stage(state: St<'_>, repo: String, paths: Vec<String>) -> Result<()> {
    write(&state, repo, move |g| gitmur_ops::staging::stage(g, &paths).map(drop)).await
}

#[tauri::command]
pub async fn unstage(state: St<'_>, repo: String, paths: Vec<String>) -> Result<()> {
    write(&state, repo, move |g| gitmur_ops::staging::unstage(g, &paths).map(drop)).await
}

#[tauri::command]
pub async fn stage_lines(state: St<'_>, repo: String, selection: LineSelection) -> Result<()> {
    write(&state, repo, move |g| gitmur_ops::staging::stage_lines(g, &selection, gitmur_ops::staging::DEFAULT_CONTEXT).map(drop)).await
}

#[tauri::command]
pub async fn unstage_lines(state: St<'_>, repo: String, selection: LineSelection) -> Result<()> {
    write(&state, repo, move |g| gitmur_ops::staging::unstage_lines(g, &selection, gitmur_ops::staging::DEFAULT_CONTEXT).map(drop)).await
}

#[tauri::command]
pub async fn commit(state: St<'_>, repo: String, message: String, amend: bool) -> Result<OpOutcome> {
    let s = state.inner().clone();
    blocking(move || {
        let r = s.repo(&repo)?;
        let res = gitmur_ops::staging::commit(&r.git(), &message, amend);
        s.after_write(&r);
        outcome(&r, res?)
    })
    .await
}

fn outcome(repo: &gitmur_git::Repo, res: gitmur_ops::ExecResult) -> Result<OpOutcome> {
    Ok(OpOutcome { journal_id: res.journal_id, message: res.message, stopped: res.stopped, repo: repo.info()? })
}

#[tauri::command]
pub async fn last_commit_message(state: St<'_>, repo: String) -> Result<String> {
    let s = state.inner().clone();
    blocking(move || git_commit::last_message(&s.repo(&repo)?)).await
}

// ---------------------------------------------------------------- stash, conflicts, rebase

#[tauri::command]
pub async fn list_stashes(state: St<'_>, repo: String) -> Result<Vec<StashEntry>> {
    let s = state.inner().clone();
    blocking(move || git_stash::list(&s.repo(&repo)?)).await
}

#[tauri::command]
pub async fn stash_file_diff(state: St<'_>, repo: String, index: u32, path: String) -> Result<FileDiff> {
    let s = state.inner().clone();
    blocking(move || git_stash::file_diff(&s.repo(&repo)?, index, &path, diff_context(&s))).await
}

#[tauri::command]
pub async fn conflict_file(state: St<'_>, repo: String, path: String) -> Result<ConflictFile> {
    let s = state.inner().clone();
    blocking(move || gitmur_ops::conflict::file(&s.repo(&repo)?.git(), &path)).await
}

#[tauri::command]
pub async fn pick_conflict(state: St<'_>, repo: String, path: String, hunk: u32, pick: ConflictPick) -> Result<ConflictFile> {
    write(&state, repo, move |g| gitmur_ops::conflict::pick(g, &path, hunk, pick)).await
}

#[tauri::command]
pub async fn resolve_conflict(state: St<'_>, repo: String, path: String, content: String) -> Result<()> {
    write(&state, repo, move |g| gitmur_ops::conflict::resolve(g, &path, &content).map(drop)).await
}

#[tauri::command]
pub async fn rebase_todo(state: St<'_>, repo: String, onto: String) -> Result<Vec<TodoItem>> {
    let s = state.inner().clone();
    blocking(move || gitmur_ops::rebase::todo(&s.repo(&repo)?.git(), &onto)).await
}

// ---------------------------------------------------------------- clearances

#[tauri::command]
pub async fn plan(state: St<'_>, repo: String, operation: Operation) -> Result<Clearance> {
    let s = state.inner().clone();
    if let Operation::MergePullRequest { forge, .. } = &operation {
        let target = {
            let s = s.clone();
            let repo = repo.clone();
            blocking(move || Ok(s.repo(&repo)?.info()?.remotes)).await?
        };
        let target = forge_ctx::require(&target, *forge)?;
        return s.merges.plan(&s.forges, &repo, target, operation).await;
    }
    blocking(move || s.ops.plan(&s.repo(&repo)?.git(), operation)).await
}

#[tauri::command]
pub async fn execute(app: AppHandle, state: St<'_>, repo: String, clearance_id: String) -> Result<OpOutcome> {
    let s = state.inner().clone();
    if merge::is_merge_id(&clearance_id) {
        return execute_merge(&app, &s, &repo, &clearance_id).await;
    }
    blocking(move || {
        let r = s.repo(&repo)?;
        let res = s.ops.execute(&r.git(), &clearance_id, &mut |line| emit_progress(&app, line));
        s.after_write(&r);
        outcome(&r, res?)
    })
    .await
}

async fn execute_merge(app: &AppHandle, s: &AppState, repo: &str, id: &str) -> Result<OpOutcome> {
    let ready = s.merges.take(id, repo)?;
    emit_progress(app, &format!("merging #{} on {}", ready.number, forge_ctx::kind_name(ready.target.kind)));
    let mut message = s.forges.merge_pr(&ready.target, ready.number, ready.method, ready.delete_branch).await?;

    emit_progress(app, "fetching");
    let fetched = {
        let s = s.clone();
        let repo = repo.to_string();
        let prune = ready.delete_branch;
        blocking(move || {
            let git = s.repo(&repo)?.git();
            let c = s.ops.plan(&git, Operation::Fetch { remote: None, prune })?;
            s.ops.execute(&git, &c.id, &mut |_| {})
        })
        .await
    };
    if let Err(e) = fetched {
        message.push_str(&format!(" (fetch afterwards failed: {e})"));
    }

    let s = s.clone();
    let repo = repo.to_string();
    blocking(move || {
        let r = s.repo(&repo)?;
        s.after_write(&r);
        Ok(OpOutcome { journal_id: None, message, stopped: false, repo: r.info()? })
    })
    .await
}

#[tauri::command]
pub async fn journal(state: St<'_>, repo: String) -> Result<Vec<JournalEntry>> {
    let s = state.inner().clone();
    blocking(move || gitmur_ops::journal::list(&s.repo(&repo)?.git())).await
}

// ---------------------------------------------------------------- forges

#[tauri::command]
pub async fn accounts(state: St<'_>) -> Result<Vec<Account>> {
    state.forges.accounts().await
}

#[tauri::command]
pub async fn set_token(state: St<'_>, kind: ForgeKind, username: String, token: String) -> Result<Account> {
    state.forges.set_token(kind, &username, &token).await
}

#[tauri::command]
pub async fn remove_account(state: St<'_>, kind: ForgeKind) -> Result<()> {
    state.forges.remove_account(kind).await
}

#[tauri::command]
pub async fn import_gh_cli(state: St<'_>) -> Result<Option<Account>> {
    state.forges.import_gh_cli().await
}

async fn remotes(s: &AppState, repo: &str) -> Result<Vec<RemoteInfo>> {
    let s = s.clone();
    let repo = repo.to_string();
    blocking(move || Ok(s.repo(&repo)?.info()?.remotes)).await
}

async fn forge_repo(s: &AppState, repo: &str, kind: ForgeKind) -> Result<ForgeRepo> {
    forge_ctx::require(&remotes(s, repo).await?, kind)
}

#[tauri::command]
pub async fn list_prs(state: St<'_>, repo: String, filter: PrFilter) -> Result<Cached<Vec<PullRequest>>> {
    let targets = forge_ctx::all(&remotes(&state, &repo).await?);
    let mut parts = Vec::new();
    for t in &targets {
        parts.push(state.forges.list_prs(t, filter).await);
    }
    forge_ctx::merge_cached(parts)
}

#[tauri::command]
pub async fn pr_detail(state: St<'_>, repo: String, forge: ForgeKind, number: u64) -> Result<PrDetail> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.pr_detail(&t, number).await
}

#[tauri::command]
pub async fn pr_diff(state: St<'_>, repo: String, forge: ForgeKind, number: u64) -> Result<Vec<FileDiff>> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.pr_diff(&t, number).await
}

#[tauri::command]
pub async fn mark_pr_seen(state: St<'_>, repo: String, forge: ForgeKind, number: u64) -> Result<()> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.mark_pr_seen(&t, number).await
}

#[tauri::command]
pub async fn submit_review(
    state: St<'_>,
    repo: String,
    forge: ForgeKind,
    number: u64,
    event: ReviewEvent,
    body: String,
) -> Result<()> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.submit_review(&t, number, event, &body).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // mirrors the fixed argument list in api.ts
pub async fn pr_comment(
    state: St<'_>,
    repo: String,
    forge: ForgeKind,
    number: u64,
    body: String,
    path: Option<String>,
    line: Option<u32>,
    thread_id: Option<String>,
) -> Result<Comment> {
    let t = forge_repo(&state, &repo, forge).await?;
    match (thread_id, path, line) {
        (Some(thread), _, _) => state.forges.pr_reply(&t, number, &thread, &body).await,
        (None, Some(path), Some(line)) => state.forges.pr_inline_comment(&t, number, &body, &path, line).await,
        _ => state.forges.pr_comment(&t, number, &body).await,
    }
}

async fn local_branches(s: &AppState, repo: &str) -> Result<Vec<String>> {
    let s = s.clone();
    let repo = repo.to_string();
    blocking(move || {
        Ok(s.repo(&repo)?.refs()?.into_iter().filter(|r| r.kind == RefKind::Local).map(|r| r.short).collect())
    })
    .await
}

#[tauri::command]
pub async fn list_issues(state: St<'_>, repo: String, filter: IssueFilter) -> Result<Cached<Vec<Issue>>> {
    let targets = forge_ctx::all(&remotes(&state, &repo).await?);
    let branches = local_branches(&state, &repo).await?;
    let mut parts = Vec::new();
    for t in &targets {
        parts.push(state.forges.list_issues(t, &filter, &branches).await);
    }
    forge_ctx::merge_cached(parts)
}

#[tauri::command]
pub async fn issue_board(state: St<'_>, repo: String) -> Result<Cached<Vec<IssueBoard>>> {
    let targets = forge_ctx::all(&remotes(&state, &repo).await?);
    let branches = local_branches(&state, &repo).await?;
    let mut parts = Vec::new();
    for t in &targets {
        parts.push(state.forges.issue_board(t, &branches).await);
    }
    forge_ctx::merge_cached(parts)
}

#[tauri::command]
pub async fn move_issue(state: St<'_>, repo: String, forge: ForgeKind, to: BoardMove) -> Result<()> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.move_issue(&t, &to).await
}

#[tauri::command]
pub async fn issue_detail(state: St<'_>, repo: String, forge: ForgeKind, number: u64) -> Result<IssueDetail> {
    let t = forge_repo(&state, &repo, forge).await?;
    let branches = local_branches(&state, &repo).await?;
    state.forges.issue_detail(&t, number, &branches).await
}

#[tauri::command]
pub async fn issue_comment(state: St<'_>, repo: String, forge: ForgeKind, number: u64, body: String) -> Result<Comment> {
    let t = forge_repo(&state, &repo, forge).await?;
    state.forges.issue_comment(&t, number, &body).await
}

#[tauri::command]
pub async fn set_issue_state(st: St<'_>, repo: String, forge: ForgeKind, number: u64, state: IssueState) -> Result<()> {
    let t = forge_repo(&st, &repo, forge).await?;
    st.forges.set_issue_state(&t, number, state).await
}

// ---------------------------------------------------------------- app

/// First non-flag command-line argument, resolved against the working directory.
pub fn launch_path(args: impl Iterator<Item = String>, cwd: &Path) -> Option<String> {
    let arg = args.skip(1).find(|a| !a.starts_with('-'))?;
    let path = cwd.join(arg);
    Some(path.canonicalize().unwrap_or(path).to_string_lossy().into_owned())
}

/// The window finished loading.
#[tauri::command]
pub fn app_ready(app: AppHandle, state: St<'_>) {
    if crate::customize::launch::is_smoke() {
        app.exit(0);
    } else {
        crate::customize::launch::started(state.customize.root());
    }
}

#[tauri::command]
pub async fn customization(state: St<'_>) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || Ok(s.customize.state())).await
}

#[tauri::command]
pub async fn set_gitmur_source(state: St<'_>, path: String) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || s.customize.set_source(Path::new(&path)).map(|()| s.customize.state())).await
}

/// Opens the agent on the copy of the source, in a terminal that does not depend on this window.
#[tauri::command]
pub async fn start_gitmur_change(state: St<'_>, request: String, command: String) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || {
        let prompt = s.customize.prepare(&request)?;
        let opened = crate::agent::fresh_command_line(&command, &prompt).and_then(|line| open_terminal(&s.customize.agent_script(&line)?));
        if let Err(e) = opened {
            let _ = s.customize.discard();
            return Err(e);
        }
        Ok(s.customize.state())
    })
    .await
}

#[tauri::command]
pub async fn fix_gitmur_change(state: St<'_>, command: String) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || {
        let line = crate::agent::fresh_command_line(&command, &s.customize.failure_prompt()?)?;
        open_terminal(&s.customize.agent_script(&line)?)?;
        Ok(s.customize.state())
    })
    .await
}

#[tauri::command]
pub async fn build_gitmur_change(state: St<'_>) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || s.customize.build().map(|()| s.customize.state())).await
}

#[tauri::command]
pub async fn discard_gitmur_change(state: St<'_>) -> Result<Customization> {
    let s = state.inner().clone();
    blocking(move || s.customize.discard().map(|()| s.customize.state())).await
}

/// Restarts into a version, or into the original build when `id` is null.
#[tauri::command]
pub async fn use_gitmur_version(app: AppHandle, state: St<'_>, id: Option<String>, repo: Option<String>) -> Result<()> {
    let s = state.inner().clone();
    blocking(move || {
        let base = crate::customize::launch::base_exe();
        let program = s.customize.choose(id.as_deref())?;
        let mut cmd = std::process::Command::new(program);
        cmd.args(repo).env_remove(crate::customize::launch::BASE);
        if let (Some(_), Some(base)) = (id, base) {
            cmd.env(crate::customize::launch::BASE, base);
        }
        cmd.spawn()?;
        Ok(())
    })
    .await?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn launch_repo() -> Option<String> {
    if crate::customize::launch::is_smoke() {
        return None;
    }
    launch_path(std::env::args(), &std::env::current_dir().ok()?)
}

#[tauri::command]
pub async fn recent_repos(state: St<'_>) -> Result<Vec<RecentRepo>> {
    let s = state.inner().clone();
    blocking(move || s.store.recent_repos()).await
}

#[tauri::command]
pub async fn get_settings(state: St<'_>) -> Result<Settings> {
    let s = state.inner().clone();
    blocking(move || s.store.settings()).await
}

#[tauri::command]
pub async fn save_settings(state: St<'_>, settings: Settings) -> Result<()> {
    let s = state.inner().clone();
    blocking(move || s.store.save_settings(&settings)).await
}

#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Result<Option<String>> {
    blocking(move || {
        let picked = app.dialog().file().blocking_pick_folder();
        picked
            .map(|p| p.into_path().map(|p| p.to_string_lossy().into_owned()))
            .transpose()
            .map_err(|e| Error::Io(std::io::Error::other(e.to_string())))
    })
    .await
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(Error::Invalid("only http and https links can be opened".into()));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| Error::Io(std::io::Error::other(e.to_string())))
}

#[cfg(test)]
mod tests {
    use super::launch_path;
    use std::path::Path;

    #[test]
    fn launch_path_skips_flags_and_resolves_relative() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>().into_iter();
        assert_eq!(launch_path(args(&["gitmur"]), Path::new("/tmp")), None);
        let tmp = Path::new("/tmp").canonicalize().unwrap().to_string_lossy().into_owned();
        assert_eq!(launch_path(args(&["gitmur", "--flag", "."]), Path::new("/tmp")), Some(tmp));
        assert_eq!(launch_path(args(&["gitmur", "/nonexistent/x"]), Path::new("/tmp")), Some("/nonexistent/x".into()));
    }
}
