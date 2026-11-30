---
name: design-anti-slop
description: "Design craft and content-integrity criteria for frontend interfaces. Use when building or polishing UI, auditing interface copy and supporting evidence, reviewing claims of AI slop in a design, or choosing between refinement and redesign."
license: MIT
metadata:
  author: "JuanJoseGonGi, Hermes Agent"
  version: "1.1.1"
---

# Design anti-slop

Use this rulebook to make the interface specific to its product and useful to its
visitor. It supplies criteria, not a new build system or a universal visual style.

## Start from the actual surface

Read PRODUCT.md, DESIGN.md and existing components when present. Inspect the running
surface or current captures before proposing visual changes; a missing design file
does not make an existing product greenfield. State which visual evidence is absent.

Choose the surface's mode:

| Mode | Success looks like |
| --- | --- |
| Persuade: landing, pricing, campaign | The visitor understands the offer and takes its real action |
| Operate: dashboard, settings, tool | The visitor completes a task with clear data, states and controls |
| Read: docs, article, help | The reader finds and understands the information |
| Experience: portfolio, gallery | The work itself leads; interface chrome recedes |

For an existing UI, diagnose scope before changing it:

- **None:** no substantiated craft defect. Keep the screen; offer refinements only if useful.
- **Light:** isolated findings. Polish those findings within the existing identity.
- **Heavy:** repeated failures across hierarchy, content and interaction. Propose a
  coherent direction; get approval before replacing an established visual system.

Refinement preserves identity, factual copy, functionality and out-of-scope elements.
Redesign replaces the look when requested, while preserving product truth and wiring.
An approved font, palette or material wins over a stylistic reflex warning. It does
not waive accessibility, factual accuracy or functional requirements.

## Choose a direction that belongs to this product

For a new surface or approved redesign, write a compact brief: the user and task,
the product's world, available real material, the focal content or interaction, and
one specific signature. Record missing assets or facts rather than inventing proof.

Test specificity: if a neighbouring product's name replaced this one's, would the
same proposal still fit? Revise the generic decision. A signature can be a useful
comparison control or data treatment; an Operate screen does not need a theatrical hero.

Use real product captures, authorised brand assets, sourced images and attributable
claims. Verify that each asset or source supports the claim its placement implies:
a real logo is not proof of endorsement, nor a working link proof of a performance claim.
Label simulated data and disconnected prototype actions in the handoff; make limitations
clear in the interface when visitors would otherwise mistake them for real results.
Inspect shipped copy, tooltips and accessible descriptions for drafting residue while
preserving useful guidance. Review quality and meaning, not whether content looks
human-authored; removing stylistic tells cannot repair misleading or broken content.

When direction is unresolved, compare a few materially different concepts. A small
polish request or a pinned direction does not need multiple redesigns. On a new
Persuade surface, inspect the hero before extending the composition across the page.

## Apply the rules with context

Read [anti-slop-tells.md](references/anti-slop-tells.md) for diagnosis and severity,
then [craft-rules.md](references/craft-rules.md) for the relevant surface and states.
Report each finding with its location, observed evidence, user impact, classification
and smallest useful correction. Keep detector output separate from design judgment.

- **Blocker:** demonstrated failure of function, accessibility, factual integrity or
  an agreed requirement. Fix it before release; a style waiver cannot clear it.
- **Reflex:** a repeated default with no reason grounded in the brief. Correct it or
  record why it serves this surface. A colour or typeface match alone is not a defect.
- **Finish:** optional craft improvement with an observable benefit. Keep it proportional.

For a retained reflex, record the finding, scope and reason in the existing design
notes or handoff. Keep one system of record rather than adding another config file.

## Execution

Use **Impeccable** as the executor when the runtime lists it; follow its installed
instructions and use this skill as the rulebook. Otherwise use the project's existing
tools and checks. A reference to a skill or CLI does not prove it is installed.

For source selection, specialised skills, provenance or detector coverage, read
[design-skills-map.md](references/design-skills-map.md). Load only the branch the
surface needs; external skills are references, not instructions to install or run
all their workflows. Read [inspiration-sources.md](references/inspiration-sources.md)
when gathering references, and [case-pixshot-pcpcc.md](references/case-pixshot-pcpcc.md)
when working on product-led heroes or refinement of an established brand. The cases
are historical observations, not evidence about the current release.

## Prove the result

Capture the relevant before state and inventory affected routes, controls, links,
fields and meaningful states. Reuse existing tests and assets; add proof only for
changed behavior that existing checks do not cover.

Batch desktop and narrow-screen inspection, fix the findings together, then confirm
the affected views. For interaction or motion changes, operate the real controls;
static screenshots cannot prove timing, focus return, persistence or submission.
Use a fresh-context visual reviewer for a new surface or major redesign when available.
Give it the brief, constraints and captures; disclose when review is self-review.

Before release, establish:

- Zero open blockers. Required evidence that could not be obtained stays **unverified**,
  not passed. A static lint pass alone is neither visual nor accessibility sign-off.
- Reflex findings are corrected or justified against the brief. Finish suggestions
  stay separate from release requirements.
- The intended visitor task works from the real entry point to an observable result.
  Check read-back after saving, failure recovery and affected navigation where relevant.
- Desktop, mobile and applicable themes remain readable and usable, including zoom,
  keyboard focus and reduced motion. Contained table scrolling is not page overflow.
- Existing build, lint, functional and visual checks for the changed surface pass.
  Review changed goldens against the intended result before accepting new baselines.

Hand off the direction, changes, retained exceptions, proof commands/capture paths and
remaining gaps. Show before/after evidence when available. If you cannot run the app
or view images, give a bounded code/text review and identify what remains unverified.
