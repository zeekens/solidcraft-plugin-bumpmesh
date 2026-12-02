# Contributing

Treat every branch and tag as eligible for eventual public release. Use small commits with one purpose and write summaries that describe the change. Review the staged diff and tracked filenames before committing. Keep unrelated work, personal notes, copied chat transcripts, and local build artifacts outside the tracked tree.

## Fixtures and diagnostics

- Generate synthetic geometry and heightmaps from source where possible. If a binary fixture is necessary, record its generator, provenance, and license, inspect its metadata, and add an exact ignore exception for the reviewed file.
- Keep credentials, private hostnames, user-specific paths, customer models, local configuration, screenshots with identifying details, and raw logs out of commits, issues prepared for publication, and release assets. Document configuration with placeholders. Use synthetic values in tests and scrub paths and model names from shared diagnostics.
- Give any copied code or texture asset a provenance record and verify redistribution terms before committing it. Code derived from CNC Kitchen’s BumpMesh follows that project’s AGPL-3.0-only terms. Resolve the package’s licensing and include the applicable source and notices before distributing a build. [BumpMesh contribution and licensing rules](https://github.com/CNCKitchen/stlTexturizer/blob/main/CONTRIBUTING.md)

## Commit and release review

- Use an intentionally public-safe Git author, committer, email, and signing identity. Check commit trailers, annotated tags, branch names, signed identities, binary metadata, and generated patches as well as file contents. A Git ignore rule only applies to untracked files.
- Before any public mirror or release, scan the committed history and refs being published, the working tree, and unpacked release artifacts. Review scanner findings without echoing secret values. Audit for private URLs and machine paths separately from the secret scan.
- If a credential enters Git, stop publication, revoke or rotate the credential, and review the affected refs. Remove sensitive content from the history and artifacts that would be published before syncing. Coordinate any rewrite of shared history with the repository owners.
- Keep publication and signing credentials in protected release automation with narrowly scoped access. Ordinary tests and builds use synthetic data and need no deployment credentials.
