# Troy's Paperless-ngx Fork

**[troynt/paperless-ngx](https://github.com/troynt/paperless-ngx)** is an independent fork of
[Paperless-ngx](https://github.com/paperless-ngx/paperless-ngx), a self-hosted document archive.

Looking for the official project? Use the [upstream releases](https://github.com/paperless-ngx/paperless-ngx/releases)
and [official documentation](https://docs.paperless-ngx.com/).

## Why fork?

Performance is the priority. Small fixes add up when a query runs for every
document in a list or a background job wakes up regularly with nothing to do.

This fork also takes a lighter approach to contributions than upstream.
**Improvements don't need a prior issue or discussion.** Open a pull request
directly, explain what changed and share how you checked it.

## What this fork adds

These changes are relative to the [upstream v3.6.3 code this fork builds on](https://github.com/paperless-ngx/paperless-ngx/tree/37537671a24f47a4aba01801cea4b786d9a6337d).

| Area                      | What changes                                                                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tags                      | The web app loads document counts on demand. API clients can [skip counts or fetch them separately](docs/api.md#tag-document-counts).                                  |
| Document lists and search | Requests such as `GET /api/documents/?fields=id` skip database queries for unrequested tags, notes, custom fields and versions.                                        |
| Background jobs           | The scheduler skips mail, workflow, classifier and AI jobs when there's no work configured. Tantivy handles index merging without a separate scheduled job.            |
| PDFs                      | PDFium replaces Poppler for embedded text extraction and rendering. See the [PDF benchmarks](docs/development.md#benchmarking-pdf-processing).                         |
| Packaging                 | The Docker image deduplicates frontend files. Source installations require Python 3.14, matching the image.                                                            |
| Metadata                  | [Merge duplicate tags, correspondents and document types](docs/usage.md#merging-duplicates) and keep old names and IDs as [synonyms](docs/usage.md#managing-synonyms). |

## Run this fork

Use the [Docker Compose guide](docs/setup.md#docker-compose-install-docker) or
[this fork's installer](install-paperless-ngx.sh). Both use the [fork's Compose templates](docker/compose).
If you're switching from upstream, change `services.webserver.image` in your existing Compose file to:

```yaml
image: ghcr.io/troynt/paperless-ngx:latest
```

`latest` is the most recent [manual build of `main`](https://github.com/troynt/paperless-ngx/actions/workflows/ci-docker.yml), not every commit.
To pin a build, replace `latest` with its full commit SHA. Look for `#performance` next to the version in the web interface.

> **Back up your database and documents before switching an existing installation.**
> Paperless-ngx stores documents unencrypted on disk. Use a trusted host and keep regular [backups](docs/administration.md#making-backups-backup).

## Contributing

Target `main` in **troynt/paperless-ngx** and follow the [fork's contribution guidelines](CONTRIBUTING.md).
Please report bugs upstream only if you can reproduce them on an official build.
