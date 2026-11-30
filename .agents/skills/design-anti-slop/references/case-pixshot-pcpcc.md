# Case studies — applying this skill (PixShot + PC Price Checker)

Real applications (2026-10-22). The lessons, so they aren't relearned.

## PixShot (pixshot.dev) — a Screenshot & OG-Image API
**Starting point:** canonical AI-slop — indigo #6366f1 accent, indigo→purple→pink
gradient headline, system fonts, and (the irony) NO screenshot of its own output.

**Direction chosen (product-first):** "the screenshot is the hero." A real capture of a
webpage (literally what PixShot produces) as the dominant hero element in a browser-chrome
frame; warm-charcoal + coral palette (NOT indigo); Space Grotesk display + Inter body +
JetBrains Mono; one primary CTA.

**What worked:**
- The browser-chrome URL bar shows the API endpoint (`api.pixshot.dev/v1/screenshot`) —
  the frame itself demos the product. A crafted idea, not decoration.
- Real output as hero, restrained single accent, mono for the price hook.

**Verified gaps (7.5–8/10):**
- The hero image had a dead empty band (the captured site's own hero) → the dominant
  visual looked half-broken. **Lesson: curate the hero capture; the product image must
  be content-rich, not a real site's empty region.**
- Display face read safe (Inter-ish) despite Space Grotesk intent → load/verify the font.
- Colored traffic-light dots = cliché; monochrome reads more refined.
- Micro nits: en dash in "40–60%", add a mono status chip ("200 OK · 380ms · 1440×900").

## PC Price Checker CO — Colombian PC-parts price comparator (Go + Templ)
**Starting point:** already a mature, deliberate design (Hanken Grotesk, oklch semantic
tokens, terracotta brand, white surface, green only for savings, verified WCAG contrast,
documented DESIGN.md that already rejected the "2026 AI cream/sand wash").

**Route:** REFINEMENT, not redesign (impeccable: "refinement preserves; redesign replaces").
Honored the terracotta brand (did NOT rip it out just because the anti-slop list bans the
*generic* crema+terracota). Applied craft rules.

**What worked:**
- Motion (hover/active/press 200ms, transform/opacity), tabular-nums on money, 65ch measure.
- Content-shaped loading skeletons (not spinners) via HTMX indicators; aria-live on verdict.
- Responsive: killed horizontal overflow at 390px across 11 routes, 44px tap targets.
- Anti-slop sweep caught 3 tracked-caps eyebrows that HAD slipped in → removed.
- Kept golden tests green (regenerated 31 goldens), repaired a broken lint gate.

**Verified gaps (85–90%):**
- Precio column: header vs cell alignment mismatched → unify (right-align + tabular-nums).
- Green overload in the winner row (tint + pill + savings text) → mute one of the three.
- Empty sidebar below the summary card → make it sticky or add a module (price history).
- Redundant eyebrow ("NVIDIA" above an H1 starting "NVIDIA"), duplicated disclaimers.

## Cross-cutting lessons
1. **Refine vs redesign is the first decision.** Established identity → polish it; don't
   replace a considered brand because a generic-ban list flags its generic variant.
2. **The product image is the hero — curate it.** A real artifact beats abstract visuals,
   but the capture must be content-rich (PixShot's dead band was the top defect).
3. **Verify with your own eyes, not the subagent/self-report.** Both projects had gaps the
   implementer didn't report (the hero dead band; the alignment/green issues). Always
   screenshot desktop + mobile and walk the gate.
4. **Keep tests green.** Golden/visual tests break on markup changes — regenerate them.
5. **Restraint + substance.** One accent, few sizes, real content, deliberate motion.
