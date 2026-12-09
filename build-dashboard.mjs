#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getCodeRoot, getDataRoot, resolvePipelinePath, resolveTrackerPath } from './path-resolver.mjs';
import { resolveColumns, parseTrackerRow, extractReqNumber, normalizeTextKey, parseMarkdownLinks } from './tracker-parse.mjs';
import { pipelineEntries, entryPosting } from './lib/pipeline-md.mjs';
import { loadCanonicalStates, resolveCanonicalStateId, writeFileAtomic, resolvePdfIndexPath, resolveWorkspaceRootFor } from './tracker-utils.mjs';
import { parsePdfIndex, livePdfIndex, normNum } from './find.mjs';
import { recoverFunnelStages, parseStatusLogStages } from './funnel-stages.mjs';
import { postingKey } from './url-key.mjs';
import { validateFlags } from './lib/cli-flags.mjs';

const datePattern = /\b\d{4}-\d{2}-\d{2}\b/;
const portalStatus = /\b(?:we are currently reviewing all applications|no longer under consideration|application under review|requisition closed|closed or filled|application submitted|application received|recruiting review|under consideration|under review|not selected|in progress|interview|withdrawn)\b\.?/i;
const review = /^(?:under review|application under review|recruiting review|we are currently reviewing all applications\.?)$/i;
const closed = /^(?:not selected|no longer under consideration|requisition closed|closed or filled|withdrawn)$/i;
const submission = /^(?:application submitted|application received)$/i;

function readOptional(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

function readJson(path) {
  const content = readOptional(path);
  return content ? JSON.parse(content.replace(/^\uFEFF/, '')) : {};
}

function httpUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return '';
  const url = new URL(value);
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
}

function recordedDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : '';
}

function evidenceSource(text) {
  if (/\bscreenshot\b/i.test(text)) return 'user screenshot';
  if (/\be-?mail\b/i.test(text)) return 'email reported by user';
  if (/\b(?:candidate|user)(?:[- ]chat)?\s+(?:confirmed|reported|confirmation)\b/i.test(text)) return 'user confirmation';
  if (/\blive\b/i.test(text) && /\b(?:portal|signed-in|application status)\b/i.test(text)
      && /\b(?:checked|cross[- ]?checked|verified|confirmed|observed)\b/i.test(text)
      && !/\bnot (?:a |an )?(?:live|independent)/i.test(text)) return 'live portal';
  return '';
}

function observationFromNotes(notes) {
  let newest = {};
  for (const clause of notes.split(';')) {
    const source = evidenceSource(clause);
    const checked = recordedDate(clause.match(datePattern)?.[0]);
    if (!source || !checked || checked < (newest.checked ?? '')) continue;
    // The text after the evidence date often contains the exact portal label.
    const datedText = clause.slice(clause.indexOf(checked) + checked.length);
    const match = datedText.match(portalStatus) ?? clause.match(portalStatus);
    const status = match?.[0].replace(/(?<!applications)\.$/i, '');
    newest = { status: status || newest.status, checked, source };
  }
  return newest;
}

function evidenceFor(row, details, jobId) {
  const note = observationFromNotes(row.notes);
  const explicit = details.dashboard?.[row.num];
  // Older private workspaces store two employer verification snapshots in this form.
  const employer = normalizeTextKey(row.company, '_').toLowerCase();
  const snapshot = details[employer] ?? details[employer + '_status'];
  const snapshotStatus = snapshot?.verified_statuses?.[jobId] ?? snapshot?.statuses?.[jobId];
  const legacy = typeof snapshotStatus === 'string' ? {
    status: snapshotStatus, checkedOn: snapshot.status_checked_on ?? snapshot.checked_on,
    source: snapshot.status_source ?? snapshot.source,
  } : undefined;
  let result = { ...note };
  for (const observation of [legacy, explicit]) {
    const checked = recordedDate(observation?.checkedOn);
    const source = ['live portal', 'user screenshot', 'email reported by user', 'user confirmation'].includes(observation?.source)
      ? observation.source : evidenceSource(observation?.source ?? '');
    if (!checked || !source || checked < (result.checked ?? '')) continue;
    result = { status: observation.status || result.status, checked, source };
  }
  return { ...result, location: typeof explicit?.location === 'string' ? explicit.location : '',
    submitted: explicit?.submitted === true };
}

function postingKeys(company, jobId, url) {
  const key = httpUrl(url) ? postingKey(url) : url.startsWith('local:jds/') ? url : '';
  return [key && 'posting:' + key, company && jobId &&
    'req:' + normalizeTextKey(company) + ':' + jobId.toLowerCase()].filter(Boolean);
}

function documentUrl(root, file) {
  if (typeof file !== 'string' || !/\.(?:pdf|docx?|odt)$/i.test(file) || /^[/\\]{2}/.test(file)) return '';
  if (/^[a-z][a-z\d+.-]*:/i.test(file) && !isAbsolute(file)) return '';
  const path = resolve(root, file);
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? pathToFileURL(path).href : '';
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) return '';
    throw error;
  }
}

function documentLinks(root, tracker, details) {
  const workspace = resolveWorkspaceRootFor(root);
  const index = readOptional(resolvePdfIndexPath(tracker));
  const kinds = ['cv', 'cover'];
  const indexed = new Map(kinds.map(kind => [kind, livePdfIndex(parsePdfIndex(index, kind), root)]));
  const configured = new Map();
  for (const [key, documents] of Object.entries(details.documents ?? {})) {
    const identity = /^tracker:\d+$/.test(key) ? key : postingKeys('', '', key)[0];
    if (identity) configured.set(identity, documents);
  }
  return (keys, row) => {
    const report = row && parseMarkdownLinks(row.report).find(link => /^\d+$/.test(link.label));
    const reportKey = report && normNum(report.label);
    const trackerKey = row && 'tracker:' + row.num;
    const result = {};
    for (const kind of kinds) {
      const candidates = [trackerKey, ...keys].filter(Boolean);
      const explicit = candidates.map(key => documentUrl(root, configured.get(key)?.[kind])).find(Boolean);
      const files = indexed.get(kind);
      const url = explicit || documentUrl(workspace, files.get(reportKey) || files.get(trackerKey));
      if (url) result[kind] = url;
    }
    return Object.keys(result).length ? result : undefined;
  };
}

function employerLogo(root, filename) {
  if (typeof filename !== 'string' || !filename) return '';
  if (isAbsolute(filename) || filename.split(/[\\/]/).includes('..')) throw new Error('Dashboard logo paths must be relative to the data directory');
  const bytes = readFileSync(resolve(root, filename));
  const type = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'image/png' : /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(bytes.toString('utf8')) ? 'image/svg+xml' : '';
  if (!type) throw new Error('Dashboard logos must be SVG or PNG: ' + filename);
  return 'data:' + type + ';base64,' + bytes.toString('base64');
}

function openInBrowser(path) {
  const url = pathToFileURL(path).href;
  const [command, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const result = spawnSync(command, args, { stdio: 'ignore' });
  if (result.status !== 0) console.warn('Could not open the browser. Open the generated HTML path shown above.');
}

function build() {
  const flags = process.argv.slice(2);
  const usage = 'Usage: node build-dashboard.mjs [--open]\nBuilds output/Application_Dashboard.html in the Career Ops data root.';
  const printUsageOnError = exitCode => { if (exitCode !== 0) console.error(usage); };
  process.once('exit', printUsageOnError);
  validateFlags(flags, ['--open', '--help', '-h'], usage);
  process.off('exit', printUsageOnError);
  if (flags.some(flag => flag !== '--open')) throw new Error(usage);
  const root = getDataRoot();
  const code = getCodeRoot();
  const tracker = resolveTrackerPath(root);
  const details = readJson(join(root, 'data', 'application-details.json'));
  const settings = readJson(join(root, 'data', 'dashboard.json'));
  const linksFor = documentLinks(root, tracker, details);
  const employers = Object.entries(settings.employers ?? {});
  const employerSettings = new Map(employers.map(([name, config]) => [normalizeTextKey(name), config]));
  const portalFor = (company) => httpUrl(employerSettings.get(normalizeTextKey(company))?.portal);

  const lines = readFileSync(tracker, 'utf8').split(/\r?\n/);
  const columns = resolveColumns(lines);
  const rows = lines.map(line => parseTrackerRow(line, columns)).filter(Boolean);
  if (new Set(rows.map(row => row.num)).size !== rows.length) throw new Error('Duplicate tracker IDs. Reconcile the tracker before rebuilding.');
  const states = loadCanonicalStates(join(code, 'templates', 'states.yml'));
  const ledger = parseStatusLogStages(readOptional(join(dirname(tracker), 'status-log.tsv')));
  const stageByNum = recoverFunnelStages(new Map(rows.map(row => [
    row.num, resolveCanonicalStateId(row.status, states) ?? row.status,
  ])), ledger);
  const seen = new Map();
  const records = rows.map(row => {
    const state = resolveCanonicalStateId(row.status, states) ?? row.status.toLowerCase();
    const jobId = details.dashboard?.[row.num]?.jobId || extractReqNumber(row.notes) || '';
    const evidence = evidenceFor(row, details, jobId);
    const status = evidence.status ?? '';
    const submitted = (stageByNum.get(row.num) ?? 0) > 0 || submission.test(status) || evidence.submitted;
    const group = state === 'skip' ? 'ignored'
      : ['rejected', 'discarded', 'hired'].includes(state) || closed.test(status) ? 'closed'
      : review.test(status) ? 'review' : submitted ? 'active' : 'pending';
    const keys = postingKeys(row.company, jobId, row.url);
    const record = { id: row.num, employer: row.company, role: row.role, jobId,
      location: evidence.location || row.location || row.notes.match(/\b(?:Pune|Mumbai|Navi Mumbai|Bengaluru|Bangalore|Gurugram|Hyderabad|Chennai|Noida|GIFT City)(?:\s*\/\s*[A-Za-z ]+)?(?=,\s*India\b)/i)?.[0] || '',
      date: submitted ? recordedDate(row.date) : '', submitted, group, state: row.status, status,
      checked: evidence.checked ?? '', source: evidence.source ?? '', portal: portalFor(row.company),
      documents: linksFor(keys, row) };
    for (const key of keys) seen.set(key, record);
    return record;
  });
  for (const entry of pipelineEntries(readOptional(resolvePipelinePath(root)))) {
    const posting = entryPosting(entry);
    if (!posting) continue;
    const notes = entry.cells.slice(4).join(' | ');
    const ignored = /\bignored\b/i.test(notes);
    if (entry.finished && !ignored) continue;
    const { company, role, location, url } = posting;
    const jobId = extractReqNumber(notes) ?? '';
    const keys = postingKeys(company, jobId, url);
    const hold = notes.match(/\bon hold(?:\s+until\s+[^;|]+)?/i)?.[0] ?? '';
    const internal = notes.match(/\b(?:internal application route|referral) reserved\b/i)?.[0] ?? '';
    const optional = /(?:^|;)\s*(?:optional|potential)\b/i.test(notes);
    const queueRecord = { employer: company, role: role || url, location, jobId,
      status: '', state: ignored ? 'Ignored' : hold || (optional ? 'Optional' : 'Saved'),
      group: ignored ? 'ignored' : optional ? 'optional' : 'pending', portal: portalFor(company),
      preference: internal, documents: linksFor(keys) };
    const existing = keys.map(key => seen.get(key)).find(Boolean);
    if (existing) {
      existing.location ||= location;
      existing.jobId ||= jobId;
      if (queueRecord.documents) existing.documents = { ...queueRecord.documents, ...existing.documents };
      if (existing.group === 'pending') {
        existing.group = queueRecord.group;
        existing.state = queueRecord.state;
        existing.preference = internal;
      }
      continue;
    }
    for (const key of keys) seen.set(key, queueRecord);
    records.push(queueRecord);
  }

  records.sort((a, b) => a.employer.localeCompare(b.employer) || (b.date ?? '').localeCompare(a.date ?? '') || a.role.localeCompare(b.role));
  const logos = Object.fromEntries(records
    .map(({ employer }) => employer)
    .filter((name, index, names) => names.indexOf(name) === index)
    .map(name => [name, employerLogo(root, employerSettings.get(normalizeTextKey(name))?.logo)])
    .filter(([, logo]) => logo));
  const template = readFileSync(join(code, 'dashboard', 'application-dashboard.html'), 'utf8');
  const json = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const html = template.replace(/\/\*__(RECORDS|LOGOS|NAME)__\*\/(?:\[\]|\{\}|""?)/g, (_, key) =>
    json({ RECORDS: records, LOGOS: logos, NAME: settings.name ?? '' }[key]));
  const destination = resolve(root, settings.output ?? join('output', 'Application_Dashboard.html'));
  mkdirSync(dirname(destination), { recursive: true });
  writeFileAtomic(destination, html);
  console.log('Built ' + destination + ' (' + records.filter(row => row.submitted).length + ' submitted applications)');
  if (flags.includes('--open')) openInBrowser(destination);
}

try {
  build();
} catch (error) {
  console.error('Dashboard build failed: ' + error.message);
  process.exitCode = 1;
}
