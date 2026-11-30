# Diagnose patterns, then classify findings

Use the Blocker / Reflex / Finish definitions in SKILL.md. The invariant is that a
finding needs evidence and context: visual similarity to a generated default is not
proof of a defect. Preserve explicit brand choices while fixing demonstrated harm.

Sources below use the dated source keys in [design-skills-map.md](design-skills-map.md).
These are attributed heuristics, not a validated authorship detector or a universal
quality benchmark. Earlier local percentages attributed to a 247-site study have
been removed because dataset, method and revision were not revalidated.

## Functional and integrity failures

| Finding | Evidence to seek | Correction and validation | Sources |
| --- | --- | --- | --- |
| A form reports success without submitting, or a control does nothing | Operate it and inspect the resulting request, saved record or destination; source may prove a missing handler | Connect the real action or make the prototype limitation explicit; verify the observable outcome | H, O |
| Invented customer quotes, logos, metrics or case studies appear as real proof | Compare each claim with supplied or attributable material | Remove the unsupported claim or obtain the source; plausible data is not factual evidence | H, A |
| Authentic assets or citations imply unsupported proof | Check the actual relationship, source passage, benchmark conditions and chart data against the surrounding claim; a vendor logo does not establish endorsement | Correct the claim or supply matching evidence; review headings, placement and accessible text as well as asset authenticity | W, S |
| Drafting instructions or unresolved placeholders reach shipped content | Inspect visible copy, tooltips and accessible descriptions; distinguish internal instructions from useful helper text or honest prototype disclosures | Replace unfinished copy with accurate guidance or remove it if redundant; inspect the delivered surface, not just the draft | W |
| A task regresses after visual work | Compare affected links, fields, routes and states with the before inventory | Restore the behavior and run the existing functional checks | H, I, O |

Treat a demonstrated failure in this group as a blocker. A screenshot alone cannot
establish that a backend action succeeded; suspected failures remain unverified
until source or runtime evidence decides them. A clearly disclosed simulated example
is not false evidence merely because its data is synthetic; judge what it claims.

## Accessibility and usability failures

| Finding | Evidence to seek | Correction and validation | Sources |
| --- | --- | --- | --- |
| Unreadable text or state shown by colour alone | Measured contrast, actual foreground/background pairs, labels and state indicators | Adjust tokens and add a non-colour cue; verify affected themes and states | H, E, V |
| Keyboard users lose focus or cannot complete an interaction | Walk Tab, Enter, Escape and relevant arrow navigation through the real primitive | Reuse accessible primitives; restore visible focus, navigation and focus return | D, B, V |
| Content is clipped, covered or unreachable | Inspect narrow widths, long values, zoom and fixed overlays | Fix the owning layout; keep necessary table scrolling inside its container | I, O, V |
| Motion hides content or prevents use under reduced motion | Run the reduced-motion state and operate the affected control | Provide usable final content and feedback without relying on that motion | H, E |

Classify measured requirement failures as blockers. Do not infer a WCAG pass from a
screenshot, a colour name or a detector with incomplete stylesheet coverage.

## Contextual reflexes

Read these as questions, not a replacement palette or font blacklist.

| Pattern | Question and useful correction | Sources |
| --- | --- | --- |
| Repeated icon-heading-blurb cards, symmetrical feature grids, decorative bento cells | Does each container group useful content? Use the real comparison, workflow or artifact when it communicates better; legitimate grids can remain | H, G, U |
| Tracked uppercase eyebrows, decorative 01/02/03 markers, redundant labels | Does the label add context, or the number encode a real sequence? Remove redundant scaffolding; preserve useful navigation and brand typography | H, G, A |
| Purple-blue gradients, cream-and-terracotta, neon dark SaaS, broadsheet styling | Did the brief choose this treatment? Judge its fit and execution, not its hue; approved identity is not a reason to redesign | I, A |
| Accented headline words, reflex font pairings or mono labels everywhere | Does the treatment clarify hierarchy or express the product? One well-set family can be sufficient, including Inter or a system face | A, I, G |
| Glows, nested cards, status dots, browser frames, texture and ornamental badges | What information does each encode? Keep effects or frames that demonstrate the real product; quiet decoration that competes with the task | H, G, U |
| A default hero, stock-looking proof, thin sections or excessive empty bands | Is there enough real substance for this visitor? Curate a useful product capture or revise the composition rather than padding with claims or arbitrary images | H, I, U |
| Fade-up on every section, automatic loops and hover effects on every element | Does each motion explain change or earn attention? Reduce repetition and verify it does not obstruct frequent tasks | E, H |
| Vague CTAs, promotional filler and repetitive metadata | Can the visitor predict the action and understand the offer? Use specific product language and truthful state labels | A, U, G |

A reflex becomes a blocker only when evidence shows a requirement failure, such as
contrast, misleading meaning or a broken task. Intentional style can remain with a
scoped reason. Avoid changing a good screen merely to make it look different.

## Finish candidates

Consider optical alignment, tabular price columns, image cropping, proportionate
radii, hierarchy of whitespace and redundant emphasis. Identify the visible benefit
before editing. A historic case-study finding is a prompt to inspect, not proof that
the present screen still has it. [U, D, I]

## Quality is not authorship detection

Use editorial signs to investigate substance, not to decide who wrote or generated
content. Wikipedia's field guide is descriptive and scoped to Wikipedia; its Markdown,
punctuation and vocabulary observations are not UI requirements. Preserve truthful
uncertainty, useful helper text and deliberate brand choices. Demonstrate a defect
before escalating it, whether the content came from a person or a model. [W, S, K]

## Detector boundary

Gesso documents static HTML/CSS guards; Hallmark documents browser-backed checks.
Use the installed version's supported input and output, preserve its coverage warnings
and separate its findings from your judgment. JSX source, external styles, images,
interaction outcomes and the brief may be outside a given detector's view. A clean
report means only that its checks found no matching issue in what they could inspect.
Do not apply an autofix until its diff preserves the approved design and meaning.
