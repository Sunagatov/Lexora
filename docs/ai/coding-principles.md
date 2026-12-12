# AI coding principles

**Choose the simplest correct solution for the current requirement.** Use these
guidelines when writing or reviewing code. Relax any design guideline that makes
the flow harder to follow or maintain. Preserve correctness, security, data
integrity, reliability and the project's mandatory rules.

## Design

Apply KISS, YAGNI and SOLID pragmatically. Keep related decisions together and
separate responsibilities that change independently. Give callers small, stable
contracts that each implementation can honour. Keep business rules independent
of infrastructure where practical. Prefer composition when it simplifies the
design. Avoid dependency cycles. Introduce interfaces, factories, wrappers or
other patterns only when they solve a concrete problem today. Avoid
overengineering for hypothetical future needs.

## Structure

Keep the path from input to result easy to trace. Give each function a clear
purpose. Prefer early returns when they reduce nesting. Split large files or
methods when unrelated concerns obscure the flow. Bring tiny fragments together
when they force readers to jump between files. Remove forwarding methods that
add no meaning. Avoid arbitrary limits on lines, files or parameter counts.

## Naming

Use consistent names that explain purpose. Avoid vague labels such as `data`,
`temp`, `obj`, `helper` and `manager`, obscure abbreviations and redundant
prefixes. Prefer `startDate` and `endDate` over `date1` and `date2`. Use digits in
identifiers only when they carry domain or technical meaning, as in `UTF_8`.

## Encapsulation

Use the narrowest visibility production callers need. Never expose a class,
constructor, method, field or constant solely for tests. Keep test helpers,
fixtures and test infrastructure in test sources, where they may be public.
Prefer immutable values. Minimise shared mutable state and avoid public mutable
fields.

## Reuse

Keep a single source for each business rule. Reuse existing code where the
semantics match. A little duplication is fine when sharing code would couple
unrelated cases or make independent changes harder.

## Errors and side effects

Validate inputs and state early. Handle failures explicitly, preserve useful
context and keep sensitive information out of diagnostics. Never silently
swallow exceptions. Avoid redundant wrapping and exceptions for ordinary
control flow. Account for partial failures. Verify whether an operation already
took effect or is idempotent before retrying it.

## Comments and documentation

Let names and structure explain the steps. Document non-obvious decisions,
constraints and trade-offs. Avoid boilerplate documentation for trivial methods.
Remove stale comments and commented-out code in the changed area. Keep relevant
documentation accurate.

## Tests

Test observable behaviour against requirements. Cover meaningful success,
failure and boundary cases. Add regression tests for bug fixes. Keep tests
deterministic and independent. Avoid excessive mocking and assertions tied to
implementation details. Use integration tests where real infrastructure
behaviour matters. Avoid tests written solely to improve coverage figures.

## Dependencies and performance

Prefer the standard library and existing dependencies for simple tasks.
Consider database calls, network requests, memory use and algorithmic cost.
Optimise for a concrete benefit. Add dependencies, caching, concurrency or
asynchronous execution only when the benefit justifies the complexity.

## Scope

Respect local conventions and preserve behaviour outside the request. Avoid
unrelated refactoring and formatting changes. Remove code the change makes
obsolete. Add compatibility layers or configuration options only for current
needs.

## Required self-review

Before finishing, trace a real use case through the diff.

- Can I remove a file, class, method or abstraction and keep the solution clear?
- Can another developer follow the flow and understand each responsibility
  without extra explanation? Do names convey intent?
- Is anything unnecessarily public? Does every abstraction earn its place?
- Do the tests cover the important edge cases and failure paths?
- Did following a guideline make the solution harder to understand or change?

Choose the simpler equally correct design. In reviews, identify a concrete cost
or risk before suggesting a redesign.
