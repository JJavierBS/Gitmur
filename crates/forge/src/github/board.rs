//! Issue board: issues, the pull requests that close them and their GitHub Projects status.

use gitmur_model::model::*;
use gitmur_model::{Error, Result};
use serde::Deserialize;
use serde_json::json;

use super::gql::{Actor, Count, Nodes, Response};
use super::Github;
use crate::timefmt::parse_or_zero;

const OPEN_LIMIT: u32 = 100;
const CLOSED_LIMIT: u32 = 30;

const PROJECT_FIELDS: &str = "id title url closed viewerCanUpdate
  field(name: \"Status\") { ... on ProjectV2SingleSelectField { id options { id name } } }";

fn board_query(with_projects: bool) -> String {
    let (projects, items) = if with_projects {
        (
            format!("projectsV2(first: 20) {{ nodes {{ {PROJECT_FIELDS} }} }}"),
            format!(
                "projectItems(first: 10, includeArchived: false) {{ nodes {{ id project {{ {PROJECT_FIELDS} }}
                   fieldValueByName(name: \"Status\") {{ ... on ProjectV2ItemFieldSingleSelectValue {{ optionId }} }} }} }}"
            ),
        )
    } else {
        (String::new(), String::new())
    };
    format!(
        "query($owner: String!, $name: String!) {{
           repository(owner: $owner, name: $name) {{
             {projects}
             open: issues(states: [OPEN], first: {OPEN_LIMIT}, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{
               totalCount nodes {{ ...Card }}
             }}
             closed: issues(states: [CLOSED], first: {CLOSED_LIMIT}, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{
               nodes {{ ...Card }}
             }}
           }}
         }}
         fragment Card on Issue {{
           id number title state url createdAt updatedAt
           author {{ login }} milestone {{ title }} comments {{ totalCount }}
           labels(first: 20) {{ nodes {{ name color }} }}
           assignees(first: 10) {{ nodes {{ login }} }}
           closedByPullRequestsReferences(first: 5, includeClosedPrs: false) {{
             nodes {{ number title url isDraft state headRefName }}
           }}
           {items}
         }}"
    )
}

const ADD_ITEM: &str = "mutation($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: {projectId: $project, contentId: $content}) { item { id } }
}";

const SET_STATUS: &str = "mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field,
    value: {singleSelectOptionId: $option}}) { projectV2Item { id } }
}";

const CLEAR_STATUS: &str = "mutation($project: ID!, $item: ID!, $field: ID!) {
  clearProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field}) { projectV2Item { id } }
}";

#[derive(Debug, Deserialize)]
struct BoardData {
    repository: Option<BoardRepo>,
}

#[derive(Debug, Deserialize)]
struct BoardRepo {
    #[serde(rename = "projectsV2")]
    projects: Option<Nodes<ProjectNode>>,
    open: Nodes<IssueNode>,
    closed: Nodes<IssueNode>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectNode {
    id: String,
    title: String,
    url: String,
    #[serde(default)]
    closed: bool,
    #[serde(default)]
    viewer_can_update: bool,
    field: Option<StatusField>,
}

/// Empty when the project's "Status" field is not a single select.
#[derive(Debug, Deserialize)]
struct StatusField {
    id: Option<String>,
    #[serde(default)]
    options: Vec<BoardStatus>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IssueNode {
    id: String,
    number: u64,
    title: String,
    state: String,
    url: String,
    created_at: Option<String>,
    updated_at: Option<String>,
    author: Option<Actor>,
    milestone: Option<Milestone>,
    #[serde(default)]
    comments: Count,
    labels: Option<Nodes<Label>>,
    #[serde(default)]
    assignees: Nodes<Actor>,
    closed_by_pull_requests_references: Option<Nodes<PullNode>>,
    project_items: Option<Nodes<ItemNode>>,
}

#[derive(Debug, Deserialize)]
struct Milestone {
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullNode {
    number: u64,
    title: String,
    url: String,
    is_draft: bool,
    state: String,
    head_ref_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ItemNode {
    id: String,
    project: Option<ProjectNode>,
    field_value_by_name: Option<StatusValue>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusValue {
    option_id: Option<String>,
}

impl Github {
    pub async fn issue_board(&self, repo: &ForgeRepo, local_branches: &[String]) -> Result<IssueBoard> {
        let vars = json!({ "owner": repo.owner, "name": repo.repo });
        let full: Response<BoardData> = self.graphql(board_query(true), vars.clone(), repo).await?;
        let refused = full.errors.iter().any(|e| matches!(e.kind.as_deref(), Some("INSUFFICIENT_SCOPES" | "FORBIDDEN")));
        if let Some(found) = full.data.as_ref().and_then(|d| d.repository.as_ref()) {
            let mut board = map_board(found, local_branches);
            board.project_access = !(refused && board.projects.is_empty());
            return Ok(board);
        }
        if !refused {
            return Err(Self::graphql_error(&full, repo));
        }
        let plain: Response<BoardData> = self.graphql(board_query(false), vars, repo).await?;
        match plain.data.as_ref().and_then(|d| d.repository.as_ref()) {
            Some(found) => Ok(IssueBoard { project_access: false, ..map_board(found, local_branches) }),
            None => Err(Self::graphql_error(&plain, repo)),
        }
    }

    pub async fn move_issue(&self, repo: &ForgeRepo, to: &BoardMove) -> Result<()> {
        let item = match &to.item {
            Some(item) => item.clone(),
            None => {
                let data = self.mutate(ADD_ITEM, json!({ "project": to.project, "content": to.node_id }), repo).await?;
                data.pointer("/addProjectV2ItemById/item/id")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .ok_or_else(|| Error::Forge("GitHub did not add the issue to the project".into()))?
            }
        };
        let mut vars = json!({ "project": to.project, "item": item, "field": to.status_field });
        let mutation = match &to.status {
            Some(option) => {
                vars["option"] = json!(option);
                SET_STATUS
            }
            None => CLEAR_STATUS,
        };
        self.mutate(mutation, vars, repo).await.map(|_| ())
    }

    async fn mutate(&self, mutation: &str, vars: serde_json::Value, repo: &ForgeRepo) -> Result<serde_json::Value> {
        let resp: Response<serde_json::Value> = self.graphql(mutation.to_string(), vars, repo).await?;
        if resp.errors.iter().any(|e| matches!(e.kind.as_deref(), Some("INSUFFICIENT_SCOPES" | "FORBIDDEN"))) {
            return Err(Error::Forge("the GitHub token cannot edit projects; give it write access to Projects".into()));
        }
        match resp.data {
            Some(data) if resp.errors.is_empty() => Ok(data),
            _ => Err(Self::graphql_error(&resp, repo)),
        }
    }
}

fn map_project(p: &ProjectNode) -> Option<BoardProject> {
    let field = p.field.as_ref()?;
    let status_field = field.id.clone()?;
    (!p.closed && !field.options.is_empty()).then(|| BoardProject {
        id: p.id.clone(),
        title: p.title.clone(),
        url: p.url.clone(),
        can_edit: p.viewer_can_update,
        status_field,
        statuses: field.options.clone(),
    })
}

fn map_board(r: &BoardRepo, local_branches: &[String]) -> IssueBoard {
    let issues = || r.open.iter().chain(r.closed.iter());
    // A project can hold these issues without being linked to the repository.
    let linked = r.projects.iter().flat_map(|n| n.iter());
    let used = issues().flat_map(|i| i.project_items.iter().flat_map(|n| n.iter())).filter_map(|i| i.project.as_ref());
    let mut projects: Vec<BoardProject> = Vec::new();
    for p in linked.chain(used).filter_map(map_project) {
        if !projects.iter().any(|known| known.id == p.id) {
            projects.push(p);
        }
    }
    IssueBoard {
        forge: ForgeKind::Github,
        projects,
        cards: issues().map(|i| map_card(i, local_branches)).collect(),
        open_total: r.open.total_count,
        project_access: true,
    }
}

fn map_card(i: &IssueNode, local_branches: &[String]) -> BoardCard {
    let pulls = || i.closed_by_pull_requests_references.iter().flat_map(|n| n.iter()).filter(|p| p.state == "OPEN");
    let pull = pulls().find(|p| !p.is_draft).or_else(|| pulls().next());
    BoardCard {
        issue: Issue {
            forge: ForgeKind::Github,
            number: i.number,
            title: i.title.clone(),
            state: if i.state == "CLOSED" { IssueState::Closed } else { IssueState::Open },
            labels: i.labels.iter().flat_map(|n| n.iter()).cloned().collect(),
            assignees: i.assignees.iter().map(|a| a.login.clone()).collect(),
            author: i.author.as_ref().map(|a| a.login.clone()).unwrap_or_else(|| "ghost".into()),
            milestone: i.milestone.as_ref().map(|m| m.title.clone()),
            comments: i.comments.total_count,
            url: i.url.clone(),
            created_at: parse_or_zero(i.created_at.as_deref()),
            updated_at: parse_or_zero(i.updated_at.as_deref()),
            linked_branch: crate::branch::linked_branch(i.number, local_branches),
        },
        node_id: Some(i.id.clone()),
        pull: pull.map(|p| BoardPull {
            number: p.number,
            title: p.title.clone(),
            url: p.url.clone(),
            draft: p.is_draft,
            branch: p.head_ref_name.clone(),
        }),
        placements: i
            .project_items
            .iter()
            .flat_map(|n| n.iter())
            .filter_map(|item| {
                Some(BoardPlacement {
                    project: item.project.as_ref()?.id.clone(),
                    item: item.id.clone(),
                    status: item.field_value_by_name.as_ref().and_then(|v| v.option_id.clone()),
                })
            })
            .collect(),
    }
}
