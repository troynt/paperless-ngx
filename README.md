# Paperless-ngx — troynt’s fork

**[troynt/paperless-ngx](https://github.com/troynt/paperless-ngx)** is an independent fork of
[Paperless-ngx](https://github.com/paperless-ngx/paperless-ngx), a self-hosted document archive.
This fork lets you merge duplicate tags, correspondents and document types without breaking
imports that use their old names. It also reduces database work and skips unnecessary background jobs.

Looking for the official project? Use the [upstream releases](https://github.com/paperless-ngx/paperless-ngx/releases)
and [official documentation](https://docs.paperless-ngx.com/).

## What this fork adds

These changes are relative to the [upstream v3.6.3 code this fork builds on](https://github.com/paperless-ngx/paperless-ngx/tree/37537671a24f47a4aba01801cea4b786d9a6337d).

### Merge duplicates and keep old names working

Suppose some invoices are tagged **Utility bill** and others **Utilities**.
In **Tags**, select both, click **Merge** and keep **Utilities**. The merge updates
documents (including those in the trash), saved views, workflows and mail rules.
The same action works in **Correspondents** and **Document types**.

By default, **Utility bill** becomes a synonym. Typing it in the tag picker finds
**Utilities**, imports can still use the old name, and API clients can still assign
the old ID. You can also add, rename or reassign synonyms without merging anything.

**Merges cannot be undone.** Only the item you keep retains its settings and permissions.
See [Merging duplicates](docs/usage.md#merging-duplicates) and [Managing synonyms](docs/usage.md#managing-synonyms).

### Performance and deployment changes

| Area | What changes |
| --- | --- |
| Tags | The web app loads document counts on demand. API clients can [skip counts or fetch them separately](docs/api.md#tag-document-counts). |
| Document lists and search | Requests such as `GET /api/documents/?fields=id` skip database queries for unrequested tags, notes, custom fields and versions. |
| Background jobs | The scheduler skips mail, workflow, classifier and AI jobs when there's no work configured. Tantivy handles index merging without a separate scheduled job. |
| PDFs | PDFium replaces Poppler for embedded text extraction and rendering. See the [PDF benchmarks](docs/development.md#benchmarking-pdf-processing). |
| Packaging | The Docker image deduplicates frontend files. Source installations require Python 3.14, matching the image. |

## Run this fork

The upstream installer and the [Compose templates](docker/compose) use the **official image** by default.
Follow the [Docker Compose guide](docs/setup.md#docker-compose-install-docker), replacing the `image`
line under `services.webserver` **before starting the containers**:

```yaml
image: ghcr.io/troynt/paperless-ngx:latest
```

`latest` is the most recent [manual build of `main`](https://github.com/troynt/paperless-ngx/actions/workflows/ci-docker.yml), not every commit.
To pin a build, replace `latest` with its full commit SHA. Look for `#performance` next to the version in the web interface.

> **Back up your database and documents before switching an existing installation.**
> Paperless-ngx stores documents unencrypted on disk. Use a trusted host and keep regular [backups](docs/administration.md#making-backups-backup).

## Contributing

Target `main` in **troynt/paperless-ngx** and follow the [fork's contribution guidelines](CONTRIBUTING.md#this-fork).
Please report bugs upstream only if you can reproduce them on an official build.
