## Summary

<!-- What does this PR change and why? Link the issue it closes, if any. -->

## Test plan

<!-- Commands run and their result. For visual/backend changes: which
     targets were verified (see AGENTS.md — parity is checked on web AND
     native, not just unit tests). -->

- [ ] `bun run typecheck` passes
- [ ] `bun run test -- <affected files>` passes
- [ ] `bun cli/check-doc-sync.mjs --check` passes
- [ ] DOM-free code has a parity test in `tests/parity/`
- [ ] Performance claims include number + date + environment

## Contract changes

<!-- Check all that apply. If none, delete this section. -->

- [ ] This PR touches a contract (IR / Display List / wire / events /
      NavState / module manifest / host ABI)
- [ ] An ADR is included (`docs/adr/`)
- [ ] The corresponding `*_VERSION` constant is bumped
- [ ] `CHANGELOG.md` is updated (if user-facing)

## Sign-off

- [ ] All commits are signed off (`git commit -s`, DCO 1.1 — see
      `CONTRIBUTING.md`)
- [ ] No tool/agent trailers in commit messages
