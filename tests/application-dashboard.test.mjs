import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

test('dashboard keeps evidence, submission counts and the canonical inputs intact', (t) => {
  const workspace = mkdtempSync(join(process.cwd(), 'output', 'dashboard-test-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const data = join(workspace, 'data');
  mkdirSync(data);
  const tracker = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-10-01 | Example Co | Analyst | N/A | Applied | — | — | Requisition 123; Live portal verified 2026-10-02: In Progress. | https://example.com/jobs/123 |',
    '| 2 | 2026-10-01 | Example Co | Reviewer | N/A | Rejected | — | — | Requisition 234; Candidate screenshot checked 2026-10-03: Requisition Closed. | https://example.com/jobs/234 |',
    '| 3 | 2026-10-01 | Example Co | Saved role | N/A | Evaluated | — | [008](../reports/008-role.md) | Requisition 345. | https://example.com/jobs/345 |',
    '| 4 | 2026-10-01 | Example Co | Unverified | N/A | Applied | — | — | Posting updated 2026-10-08. | https://example.com/jobs/456 |',
    '| 5 | 2026-10-01 | Example Co | Closed before applying | N/A | Discarded | — | — | Posting removed. | https://example.com/jobs/567 |',
    '| 6 | 2026-10-01 | Example Co | General review | N/A | Applied | — | — | Live signed-in employer portal crosschecked 2026-10-09: We are currently reviewing all applications.. | |',
  ].join('\n');
  const pipeline = [
    '## Pending',
    '- [ ] https://example.com/jobs/123 | Example Co | Analyst | Mumbai | requisition 123',
    '- [ ] https://example.com/jobs/345 | Example Co | Saved role | Pune | requisition 345',
    '- [ ] https://example.com/jobs/678 | New Employer | Potential role | Pune | Optional; requisition 678',
    '- [x] https://example.com/jobs/789 | New Employer | Ignored role | Pune | Ignored; requisition 789',
  ].join('\n');
  writeFileSync(join(data, 'applications.md'), tracker);
  writeFileSync(join(data, 'pipeline.md'), pipeline);
  writeFileSync(join(data, 'application-details.json'), JSON.stringify({
    dashboard: { 1: { status: 'Under Review', checkedOn: '2026-10-05', source: 'user confirmation', location: 'Mumbai' } },
  }));
  writeFileSync(join(data, 'dashboard.json'), JSON.stringify({
    name: 'Fixture <Candidate>', employers: { 'Example Co': { portal: 'https://example.com/candidate' } },
  }));
  const files = join(workspace, 'files');
  mkdirSync(files);
  for (const name of ['indexed CV.pdf', 'indexed cover.pdf', 'role CV.docx', 'draft cover.docx']) {
    writeFileSync(join(files, name), 'fixture');
  }
  writeFileSync(join(data, 'pdf-index.tsv'), [
    'tracker:1\tfiles/indexed CV.pdf\t\ta4\t2026-10-01\tcv',
    '008\tfiles/indexed cover.pdf\t\ta4\t2026-10-01\tcover',
    'tracker:4\tfiles/missing.pdf',
    'tracker:6\tfiles/indexed CV.pdf',
  ].join('\n'));
  const detailsPath = join(data, 'application-details.json');
  const details = JSON.parse(readFileSync(detailsPath, 'utf8'));
  details.documents = {
    'tracker:1': { cv: 'files/role CV.docx', cover: 'https://example.com/no.pdf' },
    'https://example.com/jobs/345': { cv: 'files/role CV.docx' },
    'https://example.com/jobs/678': { cover: 'files/draft cover.docx' },
    'tracker:5': { cv: 'files/missing.pdf' },
  };
  writeFileSync(detailsPath, JSON.stringify(details));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  execFileSync(process.execPath, ['build-dashboard.mjs'], { env: { ...env, CAREER_OPS_DATA_DIR: workspace } });
  const html = readFileSync(join(workspace, 'output', 'Application_Dashboard.html'), 'utf8');
  const rows = JSON.parse(html.match(/^const records = (.*);$/m)[1]);
  assert.deepEqual(rows.filter(row => row.submitted).map(row => row.id).sort(), [1, 2, 4, 6]);
  assert.match(rows.find(row => row.id === 1).documents.cv, /role%20CV\.docx$/);
  assert.equal(rows.find(row => row.id === 1).documents.cover, undefined);
  assert.match(rows.find(row => row.id === 3).documents.cv, /role%20CV\.docx$/);
  assert.match(rows.find(row => row.id === 3).documents.cover, /indexed%20cover\.pdf$/);
  assert.equal(rows.find(row => row.id === 4).documents, undefined);
  assert.equal(rows.find(row => row.id === 5).documents, undefined);
  assert.match(rows.find(row => row.role === 'Potential role').documents.cover, /draft%20cover\.docx$/);
  assert.equal(readFileSync(detailsPath, 'utf8'), JSON.stringify(details));
  assert.equal(rows.find(row => row.id === 1).group, 'review');
  assert.equal(rows.find(row => row.id === 1).location, 'Mumbai');
  assert.equal(rows.find(row => row.id === 1).portal, 'https://example.com/candidate');
  assert.equal(rows.find(row => row.id === 2).status, 'Requisition Closed');
  assert.equal(rows.find(row => row.id === 2).source, 'user screenshot');
  assert.equal(rows.find(row => row.id === 4).checked, '');
  assert.equal(rows.find(row => row.id === 5).group, 'closed');
  assert.match(rows.find(row => row.id === 6).documents.cv, /indexed%20CV\.pdf$/);
  assert.equal(rows.find(row => row.id === 6).status, 'We are currently reviewing all applications.');
  assert.equal(rows.find(row => row.id === 6).group, 'review');
  assert.equal(rows.filter(row => row.role === 'Saved role').length, 1);
  assert.equal(rows.find(row => row.role === 'Potential role').group, 'optional');
  assert.equal(rows.find(row => row.role === 'Ignored role').group, 'ignored');
  assert.equal(readFileSync(join(data, 'applications.md'), 'utf8'), tracker);
  assert.equal(readFileSync(join(data, 'pipeline.md'), 'utf8'), pipeline);
  assert.match(html, /Fixture \\u003cCandidate>/);
});
