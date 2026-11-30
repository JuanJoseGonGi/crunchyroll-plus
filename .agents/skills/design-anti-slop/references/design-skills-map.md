# Design sources and execution boundaries

Design-skill sources reviewed 2026-11-14; contextual/editorial sources added 2026-11-15.
Mechanisms are documented
upstream, not independently benchmarked here. Popularity and a clean lint report are
not evidence of superior visual quality. Source keys in this file connect the rule
groups in anti-slop-tells.md and craft-rules.md to their provenance.

## Primary rule sources

| Key and source | Mechanism to study | Scope and limits | Licence |
| --- | --- | --- | --- |
| **I: [Impeccable](https://github.com/pbakaus/impeccable/blob/main/.agents/skills/impeccable/SKILL.md)**, reviewed v4.9.1 | Surface modes, brief-first craft, PRODUCT.md / DESIGN.md, refinement versus replacement, review and polish commands | Preferred executor when installed. Follow its actual version and playbooks; do not assume its launcher or hooks exist | Apache-2.0 |
| **H: [Hallmark](https://github.com/Nutlope/hallmark/blob/main/skills/hallmark/SKILL.md)**, reviewed v2.0.0 | Floor / Reflex / Finish gates, hero-first review, fresh-context review, anatomy from the visitor's job, recorded visual choices | Strong new-page source; existing designs require explicit scope. Its exact bans and theme-dealing policy are its own, not this rulebook's universal laws | MIT |
| **U: [Unslop](https://github.com/heydamir/unslop/blob/main/skills/unslop/SKILL.md)**, by **Damir Sokolovsky** | None/light/heavy diagnosis, product-derived direction, quiet chrome and concentrated visual richness, ordered remediation | Existing UI and refinement. Retain approved identity rather than importing its palette preferences. Attribution for this adaptation: Unslop by Damir Sokolovsky, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); ideas are paraphrased and scoped here, not copied as a workflow | CC-BY-4.0 |
| **G: [Gesso Anti-slop](https://github.com/Gesso-Build/skills/blob/main/skills/anti-slop/SKILL.md)** and [rule definitions](https://github.com/Gesso-Build/skills/blob/main/skills/anti-slop/references/rules.md) | Documented guards, FIX / GATE / FLAG / BASE distinctions, per-rule exceptions, deterministic report separate from opinion | Static HTML with inline CSS or style blocks; not JSX/TSX or a browser. External CSS not incorporated limits coverage. Review autofix diffs | MIT |
| **E: [Emil Kowalski: Design Engineering](https://github.com/emilkowalski/skills/blob/main/skills/emil-design-eng/SKILL.md)** and [collection](https://github.com/emilkowalski/skills) | Purpose and frequency of motion, interruption, gestures, origins, reduced motion, performance, removing unnecessary animation | Interaction craft, not a universal art-direction preset. Verify behavior in motion rather than screenshots alone | MIT |
| **D: [Interface Design](https://github.com/Dammyjay93/interface-design/blob/main/.claude/skills/interface-design/SKILL.md)** | Domain-derived structure, density, reusable primitives, persistent design system; swap, squint, signature and token tests | Product tools, admin and dashboards; explicitly not a marketing workflow. Reuse the project's system of record | MIT |
| **O: [Oil UI](https://github.com/oil-oil/oil-ui/blob/main/SKILL.md)** | Task-derived direction, scoped exploration, fresh visual review, separate UX walkthrough and observable action outcomes | Useful review discipline; keep the project's build/test requirements rather than importing upstream's narrower default check policy | MIT |
| **A: [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)** | Subject-derived identity, comparison with a neighbouring brief, one memorable focus, purposeful copy; the brief wins | Prompting and design judgment, not an executable release gate. Check upstream licence before redistributing source text | See upstream LICENSE.txt |
| **B: [UI Skills: baseline-ui](https://github.com/ibelick/ui-skills/blob/main/skills/baseline-ui/SKILL.md)** | Accessible primitives, safe areas, truthful states, local errors, motion and performance baseline | Some requirements assume Tailwind and motion/react. Keep portable principles, not an unrequested stack migration | MIT |
| **V: [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/main/command.md)** and [review skill](https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/SKILL.md) | Interaction/accessibility review with concrete locations and a canonical rules source | Engineering baseline, not an originality detector or full visual sign-off. Fetch current rules when conducting that audit | Check the relevant upstream repository |

The local Blocker / Reflex / Finish vocabulary is a synthesis. It does not claim
that upstream classifications coincide. In particular, Hallmark's non-waivable Floor
also contains aesthetic decisions; this rulebook reserves blockers for demonstrated
requirement failures. Record those distinctions when adopting an upstream detector.

## Contextual and editorial sources

Reviewed 2026-11-15. These inform content-integrity checks; they do not establish a
visual style standard or a reliable authorship classifier. The UI applications are
local interpretations, not recommendations tested by these sources. Summaries here
are paraphrased, not copied from Wikipedia's field guide.

| Key and source | Contribution | Evidence boundary |
| --- | --- | --- |
| **W: Wikipedia contributors, [Signs of AI writing, revision 1385748220](https://en.wikipedia.org/w/index.php?title=Wikipedia:Signs_of_AI_writing&oldid=1385748220)** | Its opening distinguishes symptoms from underlying problems. Content, Citations and Communication intended for the user sections motivate checks for unsupported inference, misused references and leaked drafting instructions | Community field guide for Wikipedia; explicitly descriptive, not prescriptive. Its historical or genre-specific signals are not design bans. Do not remove truthful uncertainty or useful helper text to evade a stylistic signal |
| **S: [AI slop, revision 1384670855](https://en.wikipedia.org/w/index.php?title=AI_slop&oldid=1384670855)**, Wikipedia contributors; [Simon Willison, 2024-05-08](https://simonwillison.net/2024/May/8/slop/) | Broad context; Willison distinguishes AI-generated content from unreviewed output imposed on others | Encyclopedia is a secondary/tertiary overview. Willison is a primary opinion source, not a UI experiment; useful AI assistance is not inherently a defect |
| **K: Kommers et al., [Why Slop Matters](https://arxiv.org/html/2601.06060)**, sections 3 to 5 | Superficial competence can mask a lack of substance; aesthetic value and context complicate the slop label | Conceptual primary source, not detector validation. Production speed, low effort or surrealism alone are not UI release failures |

Full reading notes and revision metadata are in
`docs/research/design-anti-slop-wikipedia-2026-11-15.md` in this repository. An installed
copy of the skill does not depend on that research file.

## Specialist references, loaded only for the task

| Source | Reach for it when | Boundary |
| --- | --- | --- |
| [Taste Skill](https://github.com/Leonxlnx/taste-skill/blob/main/skills/taste-skill/SKILL.md), reviewed v2.5.1 | Studying page-kind planning, copy lint and browser-backed finish gates | Its fixed section heights, mandatory moments and hover policies are not general product requirements. Earlier local study percentages remain unverified |
| [Huashu Design](https://github.com/alchaincyf/huashu-design/blob/main/SKILL.md), reviewed v3.3.0 | Exploring distinct concepts, using real brand assets, remembering preferences and avoiding repetitive deliveries | Prototypes and HTML visual artifacts, not production Web Apps. Its mandatory three directions are disproportionate for small polish |
| [Auteur](https://github.com/agiwhitelist/auteur/blob/main/SKILL.md), reviewed v1.3.1 | Planning expressive builds, motion budgets, antireferences or cross-route system consistency | Build/redesign oriented; excludes polish of someone else's UI. Validate its toolchain before use |
| [UI/UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Looking for candidate systems, palettes, type pairings and implementation guidance | A catalogue can inform a direction; selecting a preset is not proof of product specificity |
| [Kami](https://github.com/tw93/Kami/blob/main/skills/kami/SKILL.md) | Designing editorial documents, decks, one-pagers and brand artifacts | Template/content contracts; not an auditor or restyler for an existing product |
| [Sumi](https://github.com/phazurlabs/sumi) | Investigating reference provenance, capture measurements and the distinction between measurement and judgment | README-level review only; its engine was not audited or compared here |

## What is actually available

Check the current runtime's skill list before routing. Impeccable is the preferred
executor, not a required installation. Existing ux-laws, craft-design-engineering,
claude-design, og-social-preview or sketch skills may help with their named tasks if
listed; these historical names are not proof of availability. Otherwise work through
existing project tools and state missing capabilities.

When using an external detector, confirm the installed version, supported input,
browser requirements and output before choosing the command. Static findings and
subjective review remain separate. A check that could not run is unverified.

## Maintaining provenance

For a new rule, add its primary file, reviewed version/date, applicable surface and
evidence boundary here, then cite its source key beside the rule group. Label measured
facts separately from author heuristics and local policy. Revalidate quantitative
claims against a dataset and method before including them. Upstream main-branch links
move; reviewed versions describe this reading, not necessarily a later installation.

Hallmark's [evaluation harness](https://github.com/Nutlope/hallmark/tree/main/eval)
is upstream's own conformance/prompting research. It does not establish a visual-quality
ranking of the skills above. The investigation details and limitations are retained
in `docs/research/design-anti-slop-sources-2026-11-14.md` in this repository; that note
is not required for an installed copy of this skill to work.
