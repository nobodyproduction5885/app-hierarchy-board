# Hierarchy Board

Arrange ideas, documents and projects in a visual hierarchy.

## Source overview

The workspace includes `src/`, `packages/`, `src-tauri/`, `tests/`, `examples/`.

See `package.json`, `src-tauri/Cargo.toml` for dependencies and toolchain settings.

This source snapshot is under review. Some assets, datasets and local configuration may be absent. The checks below cover selected components. Full runtime behavior remains unverified.

## Local data

Keep personal workspaces, browser profiles, credentials, backups and exports outside this checkout. Use fictional test inputs. Review changes in a separate copy before sharing. Ignore rules cannot protect tracked files.

The example board uses fictional projects. Private repository binding operations are disabled.

## Local packages

Run node scripts/verify-vendor.mjs before installing. The included packages use local file dependencies. No organization registry token is required for them. Use the declared package manager for other dependencies.


## Source checks

- Use npm ci with the included install-links setting. Set HIERARCHY_NODE_LICENSE to the matching Node license file before running node scripts/desktop.mjs prepare.
- Install dependencies with npm ci --ignore-scripts and run npm run build.
- Check Rust with cargo check --locked --manifest-path src-tauri/Cargo.toml after preparing any desktop resources. This does not produce an installer.

## License

Source-available evaluation. See the root license file for the applicable terms. Third-party material retains its own terms.
