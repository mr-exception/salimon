# Salimon agent instructions

Applies to all coding, documentation and review work across this repository.

## Mandatory preflight
1. Read [docs/README.md](docs/README.md), [authority map](docs/governance/authority-map.md), [documentation governance](docs/governance/README.md), and [coding conventions](docs/engineering/coding-conventions.md).
2. Read assigned issue, acceptance criteria, blockers and relevant source/test owners. Search the checked-out docs for all affected domains, synonyms and interfaces; use domain indexes. Open and read full relevant documents, not only search snippets, issue summaries or previous agent notes.
3. Follow cross-references to impacted dependencies, including persistence, multiplayer, inventory, power and UI as appropriate. Identify current approval, predecessor behavior and unresolved decisions. Do not implement from redirects, historical examples or speculative values.
4. If approved requirements conflict or are missing, cite exact files/sections, report blocker and do not implement affected behavior by assumption. Continue only independent approved work.
5. Implement approved scope and verify against relevant acceptance policy. Update owning documentation and implementation status in same PR where affected; follow documentation governance.
6. In PR, list reviewed paths and sections, checked dependencies, unresolved decisions/conflicts, deviations, documentation impact and tested revision. State no-impact with evidence if appropriate.

## Independent review
At the actual head/base, verify the original contracts relevant to the change and its affected dependencies, then compare the diff and tests with those requirements. Review may take place in the same session where applicable. The verification scope follows the affected contracts. Check cross-domain omissions, stale or conflicting rules, and unapproved assumptions. Record blocking findings; do not approve based on author's checklist alone. A path checklist is evidence of claimed reading, not proof of understanding.
