# Career Ops

A fork of [career-ops-hq/career-ops](https://github.com/career-ops-hq/career-ops), an open-source job-search toolkit. See the source repository for the original project and [installation instructions](https://github.com/career-ops-hq/career-ops#quick-start).

## Features

| Feature | What it does |
| --- | --- |
| Job discovery and evaluation | Scan employer job boards, check postings, and assess fit with A-H role evaluations. |
| Application materials | Tailor CVs, draft cover letters, and check CVs for ATS readability. |
| Human-in-the-loop applications | Career Ops helps prepare and fill applications. It never submits an application. <!-- hitl: absolute guarantee. Do not add wording that weakens the prohibition. --> |
| Tracking and follow-ups | Maintain an application tracker, pipeline, follow-up reminders, and outcome history. |
| Interview and offer preparation | Research interview topics, practise answers, and review offers. |

See the [full feature and command catalog](modes/README.md).

## Application dashboard

This fork adds a standalone HTML dashboard with application counts, statuses and evidence dates, search, employer filters, candidate portal links, and Print / Save PDF. Each opening shows both **CV** and **Cover letter** slots with links to its prepared local files.

Run `/career-ops dashboard` or ask Codex in plain language to “Rebuild my Career Ops dashboard.” In [Codex](CODEX.md), you can also pass that prompt to `codex exec`.

```bash
npm run build:dashboard    # Generate the HTML file
npm run serve:dashboard    # Generate it and open it in your browser
```

<a id="external-data-directory-optional"></a>

The default output is `output/Application_Dashboard.html` in your [private data directory](DATA_CONTRACT.md#custom-data-directory). Candidate details and documents stay local. See [dashboard settings](docs/SCRIPTS.md#builddashboard) and [how to link files](modes/dashboard.md#opening-documents).
