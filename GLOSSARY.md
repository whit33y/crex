# CRex

CRex is a self-hosted AI code reviewer. It reads a pull request from a Git provider, asks a model for findings and publishes them back to the pull request.

## Setup

**Instance**:
One installation of CRex.

**Connection**:
A configured link to an external system: a VCS, an AI provider or an issue tracker. Holds an address and a reference to a secret.

**Model alias**:
A named model configuration within an AI connection, such as `fast-local`. Review configuration refers to aliases, never to keys.
_Avoid_: model name, model id (when you mean the alias)

**Profile**:
A named, reusable set of settings assigned to repositories, such as `backend-strict`.
_Avoid_: organization, workspace (as a config layer)

**Repository**:
A VCS repository enabled in CRex.

**Installation**:
A GitHub App installed on an account or organization, covering the repositories chosen there. The installation, not a list in CRex, decides which repositories the App reviews.
_Avoid_: integration, app install

**Effective config**:
The configuration for one review run after merging all layers, with the source of every value.

## Review

**Review run**:
One pass of CRex over a specific pull request at a specific commit.
_Avoid_: review (as a noun for this), job, scan

**Webhook delivery**:
One correctly signed webhook request from a VCS, kept with what CRex did with it: queued a review run, found one already queued, or ignored it. A Redeliver is a new delivery with the same delivery id.
_Avoid_: event (for the delivery), hook

**Trigger**:
The pull request action that started a review run: `opened`, `reopened` or `ready_for_review`.
_Avoid_: event (for the action)

**LlmCall**:
One call to the model within a review run, with its role (`file_group` for reviewing one file group, `summary_merge` for merging their summaries), tokens and latency.
_Avoid_: model call, request, completion

**Finding**:
A single issue the model reports: file, lines, severity, category, description and confidence.
_Avoid_: issue, comment, remark

**Focus area**:
A topic the review emphasises (security, bugs, performance, ...) with a weight.

**Prompt pack**:
A Markdown file with review guidelines for one technology or topic.
_Avoid_: rules file, template

**Status check**:
The result CRex sets on the pull request's head commit for every review run: whether it finished, was skipped or failed. On GitHub it is a check run, on providers without one a commit status.
_Avoid_: gate (for the status check itself), build status

**Gate**:
The setting that makes the status check fail when a finding reaches a severity threshold. A status check that is marked as required in the VCS then blocks merging.
_Avoid_: status check (for the setting)

## Publication

**Publication**:
Everything a review run sends to the VCS for one pull request: the summary comment and the inline comments.
_Avoid_: review (as a noun for this)

**Summary comment**:
The single pull request comment in which CRex describes the change and lists findings that are not inline comments. Later review runs edit it instead of adding a new one.

**Inline comment**:
A comment attached to specific lines of the diff, carrying one finding.
_Avoid_: review comment, line comment

**Thread**:
The discussion under one inline comment.

## Usage of "review"

Bare "review" is used only for the `crex review` command and for the VCS provider's own objects (a GitHub pull request review). It never names a CRex domain object: use review run or publication instead.
