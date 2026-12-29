# Hierarchy Board

**Application** · Source under review

Arrange ideas, documents and projects in an interactive board with fictional examples.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`examples/nested.json`](examples/nested.json).

Check parent and child ordering on the fictional board. Review the [operator commands](docs/OPERATOR_CLI.md) before exporting. Desktop preparation needs the matching Node license via `HIERARCHY_NODE_LICENSE`.

## Scope and data

The sample board uses fictional projects. Private repository bindings are disabled. Verify the local packages before installation.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
node scripts/verify-vendor.mjs
npm ci --ignore-scripts
npm run check:public
```

Verifies the bundled files, builds the web app and tests the board, operator, review policy, runtime and service. Native Windows acceptance and repository integration fixtures are separate. This command uses the checked-out source and its declared dependencies. It needs no additional repository access.

Run the vendor verifier before installation. The included install-links setting is part of the npm configuration.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
