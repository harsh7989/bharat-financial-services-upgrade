import React, { useMemo, useState } from 'react';
import {
  Activity, ArrowUpRight, BookOpen, Check, ClipboardList, Cloud,
  Code2, Database, FileText, GitPullRequest, ShieldCheck, Workflow,
} from 'lucide-react';
import './bfs-ops-center.css';

const REPO = 'harsh7989/bharat-financial-services-upgrade';
const PR_URL = 'https://github.com/' + REPO + '/pull/22';
const PREVIEW_URL = 'https://deploy-preview-22--bharatfinservadmin.netlify.app';
const RUNBOOK_URL = 'https://github.com/' + REPO + '/blob/production-upgrade-review/BFS-AUTOMATION-RUNBOOK.md';
const PROMPT_URL = 'https://github.com/' + REPO + '/blob/production-upgrade-review/BFS-MASTER-PROMPT.md';
const ACTIONS_URL = 'https://github.com/' + REPO + '/actions';
const TASK_PROMPT = [
  'I have created a BFS task ticket in GitHub.',
  'Open the issue, inspect the repository runbook and AGENTS.md, implement the task on a feature branch with a PR into production-upgrade-review.',
  'Use GitHub Actions for checks; do not require local npm or Firebase CLI.',
  'Do not merge. Report exact CI, Codex Code Review and Netlify preview results.',
].join(' ');

function ExternalLink({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}<ArrowUpRight size={14}/></a>;
}

export default function BFSOpsCenter() {
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [kind, setKind] = useState('Bug fix / broken feature');
  const [copied, setCopied] = useState(false);

  const issueUrl = useMemo(() => {
    const url = new URL('https://github.com/' + REPO + '/issues/new');
    url.searchParams.set('title', '[BFS] ' + (title.trim() || 'New task'));
    url.searchParams.set('body', [
      '## Task type', kind, '',
      '## Desired result', details.trim() || 'Describe what should be changed.', '',
      '## Acceptance criteria', acceptance.trim() || 'Describe how we can verify the task is complete.', '',
      '## Working constraints',
      '- Android-first; no local npm/Firebase CLI steps.',
      '- Work on a branch from production-upgrade-review and open a PR.',
      '- Keep changes narrow and preserve the current app architecture.',
      '- Do not merge the PR.',
      '',
      '## Assistant handoff',
      'After creating this issue, share its URL in the BFS ChatGPT conversation. The assistant should read this ticket and the repository runbook, implement the task, open/update a PR, and report verified results.',
    ].join('\n'));
    return url.toString();
  }, [title, details, acceptance, kind]);

  async function copyHandoff() {
    const value = TASK_PROMPT + ' Task title: ' + (title.trim() || 'New BFS task') + '.';
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="bfs-ops-page">
      <header className="bfs-ops-header">
        <div className="bfs-ops-eyebrow"><Activity size={15}/> PRIVATE OWNER WORKSPACE</div>
        <h1>BFS Operations Center</h1>
        <p>One Android-friendly place for task intake, releases, Firebase operations, backups and project guides.</p>
      </header>

      <div className="bfs-ops-notice">
        <ShieldCheck size={19}/>
        <div>
          <b>This page is part of the signed-in admin workspace.</b>
          <p>It creates private GitHub task tickets and opens the existing automation. It does not expose Firebase credentials or call a separately billed AI API.</p>
        </div>
      </div>

      <div className="bfs-ops-grid">
        <article className="bfs-ops-card bfs-ops-task">
          <div className="bfs-ops-card-title"><ClipboardList size={19}/><h2>Give the project a task</h2></div>
          <p className="bfs-ops-muted">Create a durable ticket from your phone. Then share the new issue link in the BFS ChatGPT conversation so the assistant can work on it through the connected GitHub tools.</p>
          <label>Task title
            <input value={title} onChange={event => setTitle(event.target.value)} placeholder="Example: Fix staff login after role change"/>
          </label>
          <label>Task type
            <select value={kind} onChange={event => setKind(event.target.value)}>
              <option>Bug fix / broken feature</option>
              <option>New feature</option>
              <option>Firebase / Firestore operation</option>
              <option>Netlify / domain / deployment</option>
              <option>Cashfree / payments</option>
              <option>Backup / restore</option>
              <option>Automation improvement</option>
              <option>Code review finding</option>
            </select>
          </label>
          <label>What should happen?
            <textarea value={details} onChange={event => setDetails(event.target.value)} rows={4} placeholder="Describe the result you expect. You can write normally; no technical format is required."/>
          </label>
          <label>How will we know it is fixed?
            <textarea value={acceptance} onChange={event => setAcceptance(event.target.value)} rows={3} placeholder="Optional. The assistant can propose acceptance tests if you are unsure."/>
          </label>
          <div className="bfs-ops-actions">
            <a className="bfs-ops-primary" href={issueUrl} target="_blank" rel="noreferrer">Create private GitHub task <ArrowUpRight size={15}/></a>
            <button type="button" className="bfs-ops-secondary" onClick={copyHandoff}><ClipboardList size={15}/>{copied ? 'Copied' : 'Copy ChatGPT handoff'}</button>
          </div>
          <small>After GitHub creates the issue, copy its URL and paste it into the BFS ChatGPT conversation. The issue is the permanent task record; this page does not run a chatbot by itself.</small>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><GitPullRequest size={19}/><h2>Current release work</h2></div>
          <p className="bfs-ops-muted">PR #22 contains staff-access fixes, legacy migration improvements and automation work. Do not merge while review findings remain open.</p>
          <ExternalLink href={PR_URL}>Open PR #22 and its reviews</ExternalLink>
          <ExternalLink href={PREVIEW_URL}>Open the current mobile preview</ExternalLink>
          <ExternalLink href={ACTIONS_URL}>Open all GitHub Actions runs</ExternalLink>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><Database size={19}/><h2>Firebase operations</h2></div>
          <p className="bfs-ops-muted">Read-only checks, Firestore exports and protected migration operations run on GitHub-hosted runners. The workflow accepts only allowlisted JSON actions.</p>
          <ExternalLink href={'https://github.com/' + REPO + '/actions/workflows/admin-scripts.yml'}>Admin scripts and Firebase operation runs</ExternalLink>
          <ExternalLink href={'https://github.com/' + REPO + '/blob/production-upgrade-review/upgraded/bfs-production-upgrade/scripts/validate-firebase-ops-request.mjs'}>See the approved Firebase action list</ExternalLink>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><Workflow size={19}/><h2>Deployments and checks</h2></div>
          <p className="bfs-ops-muted">CI, the production build, workflow syntax and backup-code validation run automatically for matching PR updates. Netlify creates an isolated preview.</p>
          <ExternalLink href={ACTIONS_URL}>CI, tests and deployment history</ExternalLink>
          <ExternalLink href={'https://github.com/' + REPO + '/actions/workflows/deploy-firestore.yml'}>Firestore rules deployment history</ExternalLink>
          <ExternalLink href={'https://app.netlify.com/sites/bharatfinservadmin/deploys'}>Netlify deploy history</ExternalLink>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><Cloud size={19}/><h2>Backup and recovery</h2></div>
          <p className="bfs-ops-muted">The Tigris daily schedule must stay disabled until a manual encrypted backup and a full isolated restore drill both pass. A green build is not backup proof.</p>
          <ExternalLink href={'https://github.com/' + REPO + '/actions/workflows/backup.yml'}>Encrypted off-site backup workflow</ExternalLink>
          <ExternalLink href={'https://github.com/' + REPO + '/blob/production-upgrade-review/upgraded/bfs-production-upgrade/docs/BACKUP-AND-RESTORE.md'}>Backup and restore instructions</ExternalLink>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><Code2 size={19}/><h2>Codex code review</h2></div>
          <p className="bfs-ops-muted">On the Free plan, use Code Review manually by commenting @codex review on the PR. Security Review is not required for this workflow.</p>
          <ExternalLink href={PR_URL}>Open PR conversation to request a Codex review</ExternalLink>
          <small>Automatic-review settings may not be available through the Android app. Do not block work on that setting.</small>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><Check size={19}/><h2>One-command merge gate</h2></div>
          <p className="bfs-ops-muted">After the merge-gate workflow is promoted to GitHub's default branch, write exactly /bfs-merge on a ready PR. It checks the latest SHA, CI, Netlify, Codex Code Review and resolved review threads before merging.</p>
          <small>It is not active until PR #22 is merged to production-upgrade-review and PR #1 promotes the merge-gate workflow to main. PR #22 itself is the one-time bootstrap exception.</small>
        </article>

        <article className="bfs-ops-card">
          <div className="bfs-ops-card-title"><BookOpen size={19}/><h2>Permanent project memory</h2></div>
          <p className="bfs-ops-muted">These documents are committed to the repository so a new ChatGPT conversation can resume from the source of truth.</p>
          <ExternalLink href={RUNBOOK_URL}>A–Z automation runbook</ExternalLink>
          <ExternalLink href={PROMPT_URL}>Copy-ready master prompt</ExternalLink>
          <ExternalLink href={'https://github.com/' + REPO + '/blob/production-upgrade-review/AGENTS.md'}>Engineering and review rules</ExternalLink>
        </article>
      </div>

      <footer className="bfs-ops-footer">
        <FileText size={16}/>
        <span>Free workflow: GitHub Issues stores the task, ChatGPT handles it in conversation, GitHub Actions runs checks, and the PR is the audit trail. No OpenAI API key or paid automation service is used.</span>
      </footer>
    </section>
  );
}
