# Hierarchy Board · Current scope

Arrange ideas, documents and projects in an interactive board with fictional examples.

The sample board uses fictional projects. Private repository bindings are disabled. Verify the local packages before installation.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../examples/nested.json). Compare the observed result with the expected behavior before relying on it.

Run the vendor verifier before installation. The included install-links setting is part of the npm configuration.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Disabled** · Private repository binding operations are disabled by design. [Source](../packages/core/repository-crosswalk.mjs)

## Test references

- [`tests/choice-labels.test.mjs`](../tests/choice-labels.test.mjs)
- [`tests/core.test.mjs`](../tests/core.test.mjs)
- [`tests/desktop-dependencies.test.mjs`](../tests/desktop-dependencies.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
