//! Typed views of the GraphQL responses and the queries that produce them.

use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct Response<T> {
    pub data: Option<T>,
    #[serde(default)]
    pub errors: Vec<GqlError>,
}

#[derive(Debug, Deserialize)]
pub struct GqlError {
    pub message: String,
    #[serde(rename = "type")]
    pub kind: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
pub struct Nodes<T> {
    #[serde(default = "Vec::new")]
    pub nodes: Vec<Option<T>>,
    #[serde(default, rename = "totalCount")]
    pub total_count: u32,
}

impl<T> Default for Nodes<T> {
    fn default() -> Self {
        Self { nodes: Vec::new(), total_count: 0 }
    }
}

impl<T> Nodes<T> {
    pub fn iter(&self) -> impl DoubleEndedIterator<Item = &T> {
        self.nodes.iter().flatten()
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct Count {
    #[serde(default, rename = "totalCount")]
    pub total_count: u32,
}

#[derive(Debug, Deserialize)]
pub struct Actor {
    pub login: String,
}

#[derive(Debug, Deserialize)]
pub struct Viewer {
    pub login: String,
}

#[derive(Debug, Deserialize)]
pub struct ListData {
    pub viewer: Viewer,
    pub repository: Option<ListRepo>,
}

#[derive(Debug, Deserialize)]
pub struct ListRepo {
    #[serde(rename = "pullRequests")]
    pub pull_requests: Nodes<PrNode>,
}

#[derive(Debug, Deserialize)]
pub struct DetailData {
    pub viewer: Viewer,
    pub repository: Option<DetailRepo>,
}

#[derive(Debug, Deserialize)]
pub struct DetailRepo {
    #[serde(rename = "pullRequest")]
    pub pull_request: Option<PrNode>,
    #[serde(default, rename = "mergeCommitAllowed")]
    pub merge_commit_allowed: bool,
    #[serde(default, rename = "squashMergeAllowed")]
    pub squash_merge_allowed: bool,
    #[serde(default, rename = "rebaseMergeAllowed")]
    pub rebase_merge_allowed: bool,
}

#[derive(Debug, Deserialize)]
pub struct PrNode {
    pub number: u64,
    #[serde(default)]
    pub title: String,
    pub state: String,
    #[serde(default, rename = "isDraft")]
    pub is_draft: bool,
    #[serde(default)]
    pub url: String,
    #[serde(rename = "createdAt")]
    pub created_at: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: Option<String>,
    pub author: Option<Actor>,
    #[serde(default, rename = "headRefName")]
    pub head_ref_name: String,
    #[serde(default, rename = "baseRefName")]
    pub base_ref_name: String,
    #[serde(rename = "headRefOid")]
    pub head_ref_oid: Option<String>,
    #[serde(default)]
    pub comments: Count,
    #[serde(default)]
    pub assignees: Nodes<Actor>,
    #[serde(default)]
    pub participants: Nodes<Actor>,
    #[serde(default, rename = "reviewRequests")]
    pub review_requests: Nodes<ReviewRequest>,
    #[serde(default, rename = "latestReviews")]
    pub latest_reviews: Nodes<ReviewNode>,
    #[serde(default)]
    pub commits: Nodes<CommitWrap>,
    // detail only
    #[serde(default)]
    pub body: String,
    pub mergeable: Option<String>,
    #[serde(default)]
    pub files: Nodes<FileNode>,
    #[serde(default, rename = "reviewThreads")]
    pub review_threads: Nodes<ThreadNode>,
}

#[derive(Debug, Deserialize)]
pub struct ReviewRequest {
    #[serde(rename = "requestedReviewer")]
    pub requested_reviewer: Option<Reviewer>,
}

#[derive(Debug, Deserialize)]
pub struct Reviewer {
    /// Set for users, absent for teams.
    pub login: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReviewNode {
    pub state: String,
    pub author: Option<Actor>,
}

#[derive(Debug, Deserialize)]
pub struct CommitWrap {
    pub commit: CommitNode,
}

#[derive(Debug, Deserialize)]
pub struct CommitNode {
    #[serde(rename = "statusCheckRollup")]
    pub status_check_rollup: Option<Rollup>,
}

#[derive(Debug, Deserialize)]
pub struct Rollup {
    #[serde(default)]
    pub contexts: Nodes<Context>,
}

/// A check run or a legacy commit status; fields of the other variant stay empty.
#[derive(Debug, Deserialize)]
pub struct Context {
    #[serde(default, rename = "__typename")]
    pub typename: String,
    pub name: Option<String>,
    pub status: Option<String>,
    pub conclusion: Option<String>,
    #[serde(rename = "detailsUrl")]
    pub details_url: Option<String>,
    pub title: Option<String>,
    pub context: Option<String>,
    pub state: Option<String>,
    #[serde(rename = "targetUrl")]
    pub target_url: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FileNode {
    pub path: String,
    #[serde(default)]
    pub additions: u32,
    #[serde(default)]
    pub deletions: u32,
    #[serde(default, rename = "changeType")]
    pub change_type: String,
}

#[derive(Debug, Deserialize)]
pub struct ThreadNode {
    pub id: String,
    #[serde(default, rename = "isResolved")]
    pub is_resolved: bool,
    #[serde(default, rename = "isOutdated")]
    pub is_outdated: bool,
    pub path: Option<String>,
    pub line: Option<u32>,
    #[serde(default, rename = "originalLine")]
    pub original_line: Option<u32>,
    #[serde(default)]
    pub comments: Nodes<ThreadComment>,
}

#[derive(Debug, Deserialize)]
pub struct ThreadComment {
    pub id: String,
    pub author: Option<Actor>,
    #[serde(default)]
    pub body: String,
    #[serde(rename = "createdAt")]
    pub created_at: Option<String>,
}

const CONTEXTS: &str = "contexts(first: 50) { totalCount nodes { __typename
    ... on CheckRun { name status conclusion detailsUrl title }
    ... on StatusContext { context state targetUrl description } } }";

fn common_fields() -> String {
    format!(
        "number title state isDraft url createdAt updatedAt headRefName baseRefName headRefOid
         author {{ login }}
         comments {{ totalCount }}
         assignees(first: 10) {{ nodes {{ login }} }}
         participants(first: 50) {{ nodes {{ login }} }}
         reviewRequests(first: 20) {{ nodes {{ requestedReviewer {{ ... on User {{ login }} }} }} }}
         latestReviews(first: 30) {{ nodes {{ state author {{ login }} }} }}
         commits(last: 1) {{ totalCount nodes {{ commit {{ statusCheckRollup {{ {CONTEXTS} }} }} }} }}"
    )
}

/// `states` is a GraphQL enum list such as `[OPEN]`.
pub fn list_query(states: &str, first: u32) -> String {
    format!(
        "query($owner: String!, $name: String!) {{
           viewer {{ login }}
           repository(owner: $owner, name: $name) {{
             pullRequests(states: {states}, first: {first}, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{
               nodes {{ {} }}
             }}
           }}
         }}",
        common_fields()
    )
}

pub fn detail_query() -> String {
    format!(
        "query($owner: String!, $name: String!, $number: Int!) {{
           viewer {{ login }}
           repository(owner: $owner, name: $name) {{
             mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
             pullRequest(number: $number) {{
               {}
               body mergeable
               files(first: 100) {{ nodes {{ path additions deletions changeType }} }}
               reviewThreads(first: 50) {{ nodes {{ id isResolved isOutdated path line originalLine
                 comments(first: 30) {{ nodes {{ id author {{ login }} body createdAt }} }} }} }}
             }}
           }}
         }}",
        common_fields()
    )
}

#[derive(Debug, Deserialize)]
pub struct ReplyData {
    #[serde(rename = "addPullRequestReviewThreadReply")]
    pub reply: Option<ReplyPayload>,
}

#[derive(Debug, Deserialize)]
pub struct ReplyPayload {
    pub comment: Option<ThreadComment>,
}

pub const REPLY_MUTATION: &str = "mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) {
    comment { id author { login } body createdAt }
  }
}";
