# Craft criteria by surface

Apply the relevant criteria within the approved brief and existing design system.
Use SKILL.md for severity; a suggested scale or aesthetic is not itself a release
requirement. Source keys refer to [design-skills-map.md](design-skills-map.md).

## Typography and hierarchy

- Start from the existing type system. Choose roles, sizes and weights that distinguish
  content without adding families merely for variety. Check the actual font loads.
- Use a coherent scale, readable line lengths and line-height, and responsive wrapping.
  Validate long headings, localisation and real data instead of enforcing a word count
  or a maximum number of sizes on every surface.
- For prices and comparable numbers, use tabular numerals and consistent column
  alignment. Let the task determine density; a data table is not a marketing hero.
- Give each view a clear focal task or content. Keep supporting actions subordinate
  without hiding necessary controls. Tracking and capitals follow meaning and brand,
  not an anti-slop keyword match. [I, D, A]

## Colour, surfaces and accessibility

- Reuse semantic tokens for backgrounds, text, controls and states. Keep component
  styles tied to the system rather than introducing unrelated literal colours.
- Check WCAG AA text contrast: 4.5:1 for normal text and 3:1 for large text. Check
  applicable non-text controls/indicators at 3:1 and provide non-colour state cues.
  Measure actual pairs in affected themes and states; these checks are not a full
  accessibility audit.
- Establish hierarchy with restrained surface, border and elevation roles. Multiple
  data-series or semantic colours can be necessary; a single accent is a useful
  starting point, not a cap on truthful data visualisation.
- Choose dark surfaces for readability and the intended material. Pure black, off-white
  and tinted neutrals need contextual contrast checks, not blanket approval or bans.
  A named palette alone proves nothing about accessibility. [I, H, D, V]

## Spacing, layout and responsive behaviour

- Follow the project's spacing scale. Make space within a group smaller than space
  between groups; allow optical adjustments where they improve alignment.
- Choose measure, columns and density from the content. Preserve useful symmetry in
  tools and tables; introduce variation where it helps explain a marketing narrative.
- For fullscreen layouts, test viewport units and safe areas on the target mobile
  browsers. Use dynamic viewport height when the surface should track browser chrome;
  small/stable viewport units may suit other layouts better.
- Inspect narrow and wide views, long values and 200% zoom. Avoid page-wide accidental
  overflow. Keep necessary comparison-table scrolling contained and discoverable.
- Aim for 44 by 44 CSS-pixel touch targets where practical; assess applicable platform
  and accessibility requirements, including exceptions, rather than shrinking frequent
  actions to fit decoration. [I, D, B, V]

## Product controls and states

- Reuse the project's components first. For complex keyboard/focus behavior, compose
  an established accessible primitive rather than hand-rolling a styled substitute.
- Design the states the control and data actually reach: default, hover where available,
  active, focus, disabled, loading, empty and failure. Give icon-only controls names.
- Choose loading feedback that fits the task. Content-shaped skeletons suit uncertain
  content; progress or a spinner may be more honest for another operation.
- Put actionable errors where recovery happens. Retain user input and context after
  failure; expose important feedback to assistive technology.
- For destructive operations, match confirmation and recovery to consequence. Confirm
  actual completion rather than treating the click or animation as success. [D, B, O]

## Motion and interaction

Decide whether the action needs motion before choosing an effect. Frequent tool
operations often benefit from immediate feedback; an occasional spatial transition
may benefit from motion that preserves context. A landing can earn one expressive
moment without animating every section. [E, H]

- Match duration and easing to distance, input and purpose. Roughly 100 to 200ms is a
  starting range for small feedback, not a universal ceiling or minimum. Keep direct
  manipulation responsive; longer expressive sequences need a reason in the brief.
- Prefer transform/opacity for compositor-friendly movement. When layout, clipping or
  paint is necessary, measure the actual effect rather than assuming GPU acceleration.
- Let interactions interrupt or reverse cleanly. Place popover origins near their
  triggers, handle rapid open/close, and test keyboard and touch without hover.
- Honour reduced-motion preferences with usable content and state feedback. Pause
  irrelevant off-screen loops and keep content available when decorative JS fails.
- Operate changed controls at normal speed, then inspect frames or slowed playback
  when diagnosing a defect. Test relevant reduced-motion, repeated input, focus return
  and gestures; a static screenshot does not demonstrate any of these.
- Run existing performance checks when motion is material to the change. Report the
  device, viewport and build used for performance claims. [E, B, V]

## New work versus refinement

For new Persuade work, establish a product-specific first viewport and inspect it
before repeating the system across the page. For Operate work, start from the key task,
realistic density and component states. For refinement, inventory affected behavior
and keep the incumbent system unless a change was approved. Persist useful decisions
in the project's existing design notes, not in a competing system. [H, I, D, U]

Keep existing checks green. Compare changed visual baselines with the intended design
before updating them; regenerating goldens alone is not verification. [I, O]
