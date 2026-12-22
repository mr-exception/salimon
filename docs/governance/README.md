# Documentation governance

[Existing documentation maintenance policy](documentation-maintenance.md) remains in force. [Authority map](authority-map.md).

- Keep [delivery status](../STATUS.md) as the capability index, [pending decisions](../pending/project-qa.md) as the question register, and GitHub as the issue/PR tracker. Distinguish browser-local, internal, integrated and qualified behavior. Do not duplicate lists of completed tasks or declare a phase complete based solely on issue closure.
- Update the existing owning specification before creating a document. New files require distinct responsibility and index entry. Keep one authoritative statement; cross-link rather than duplicate. Preserve historical reasoning in Git or concise decision records.
- Only explicit owner-approved decisions become active specifications. Separate pending questions, provisional values, proposals, implemented behavior and approved future target. Never label an entire mixed document approved. New topic files need title/domain/status frontmatter; record review date only when reviewed.
- When a decision changes, locate dependent contracts, remove or rewrite superseded active requirements, update links/indexes and implementation status. Do not retain contradictory active rules under a precedence banner.
- Keep historical provenance via immutable Git links. Existing issue links must remain usable; compatibility links contain no active requirement text.
- Authors and reviewers verify the original contracts relevant to the change and its affected dependencies at the exact reviewed revision. Review may take place in the same session where applicable. Compare the relevant contracts with source and tests and report missing or contradictory rules. Record reviewed paths, relevant sections, contradictions, pending decisions and documentation impact in the PR.
- Do not introduce a separate service, CLI, wiki or runtime dependency for this knowledge base.
