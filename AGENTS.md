# UI/UX implementation and release checks

Apply these instructions to UI design, implementation and review. Follow the brief and the repository’s conventions. Preserve user work and unrelated behavior. For a review-only request, report findings without editing.

## 1. Establish the design system before building

- Identify the user’s main task, the primary action, what success looks like and how someone recovers from failure. Inspect actual screens, routes, shared components, tokens, breakpoints, themes and existing tests.
- For a new design, compare one or two relevant references or screenshots when available. Identify the hierarchy, spacing, type and interaction details worth adopting. Try a few font and palette combinations, choose one direction and encode those decisions in reusable styles.
- Reuse existing design tokens, components, icon sets and motion utilities. If a rule is missing, define it once. Fix inconsistencies at the shared component level when in scope. Recheck the whole screen and other uses of that component.
- **Spacing.** Choose a 4 or 8 point base for margins, padding and gaps. Use the project’s existing scale when defined. Avoid one-off spacing. Allow small optical corrections without changing the layout grid.
- **Geometry.** Define consistent container widths, gutters, control heights, padding, border radii and one elevation system. Apply the same role consistently across pages, including buttons, inputs, dialogs, cards and navigation. Use deliberate exceptions for avatars, pills and nested curves. Avoid unrelated 4, 12 and 32 px radii on equivalent controls.
- **Type.** Choose one heading face and one body face. They can be the same. Define sizes, weights, line heights and spacing for each role. Preserve a logical heading hierarchy. Avoid overly heavy headings, faint body text and inconsistent leading.
- **Color.** Define a small palette for backgrounds, surfaces, text, muted text, dividers, accents, focus and status. Use each role consistently. Keep secondary actions quieter than the primary action.

## 2. Compose the screen

- Stage one focal point at a time. Give the main task enough space, make the next action obvious and use the accent color to direct attention.
- On a landing page, communicate one concrete benefit, one primary action and a relevant product demonstration. Include secondary actions only when useful. Remove competing layers of badges, microcopy, animated cards, background imagery, shadows, gradients and Lottie effects.
- Show the real product or its output. Enlarge or crop a screenshot to the feature being explained. Simplify dense dashboard mockups and diagrams until the relevant relationship reads at a glance. Retain detail that users need to do their work.
- Group related controls using proximity. Make gaps within groups smaller than gaps between groups. Remove repeated dividers, borders and nested cards when spacing already communicates structure.
- Align shared edges, text baselines, card rows and container widths across screens. Check uneven gaps, collapsing margins and drifting sticky elements. Use left alignment for scanning where appropriate. Avoid centering every section.
- Remove filler badges, tags, pills, duplicate eyebrows above headings and decorative section numbers. Retain real steps, filters, selected values, field labels and status indicators. Show breadcrumbs only for navigable hierarchy. Remove decorative file paths and code-like labels.
- Correct for optical weight after aligning the grid. For example, shift a triangular play glyph slightly within its fixed button if it appears off-center. Keep the hit area aligned.

## 3. Write and verify content

- State what the product does, for whom and why it matters. Use concise, grounded language and verb-led labels. Replace “Build your dreams”, “Launch faster”, “Create without limits”, “Where ideas become reality” and “The future of…” with the actual outcome. Remove buzzword stacks, repeated explanations and exaggerated claims.
- Prefer “Export selected rows” to “Continue” when that is the action. Use the same term for the same object throughout navigation, forms, feedback and help text.
- Use only supplied or verifiable claims, customer quotes, identities, portraits, logos, metrics and endorsements. Flag synthetic-looking or reused faces, identical wording, generic quotes such as “Helped me so much”, vague names such as “Sarah P.” and missing roles or source links for verification. These are review signals. Respect legitimate anonymity. Omit unsupported testimonials. Never fill gaps with invented details.
- Check footer ownership, year, spelling, attribution and destinations against real project information. Remove template strings such as “Copyright 2024 YourSiteName”, “All right reversed”, “Created by yourbrand” and “Made by Me”. Remove test text, dummy URLs, sample identities and placeholder assets from production output.

## 4. Tune typography and imagery

- Inspect the rendered type at its actual sizes. Compare lowercase height (x-height), individual letter pairs (kerning), overall letter spacing (tracking) and line spacing (leading). Avoid blanket negative tracking. Inter, Poppins, Montserrat, Roboto and Instrument Serif are choices to evaluate against the brief, never automatic defaults.
- Target about 65 characters per line for extended prose. Start with `max-inline-size: 65ch`, then inspect real text. Adjust leading so the next line is easy to find.
- Balance heading wraps across widths. Keep meaningful phrases together, avoid a single stranded word and check widows and orphans at page and column boundaries. Try `text-wrap: balance` on short headings before adding manual breaks.
- Reserve italics for intentional emphasis and monospace for fixed-width content. Avoid random italic words, automatic all-caps subtitles and decorative periods on every heading. Use `font-variant-numeric: tabular-nums` for timers, changing counters and aligned numeric columns.
- Use one icon family. Match apparent stroke weight and proportions to the adjacent text. Avoid a 48 px icon overpowering a tiny label. Enlarge the hit area independently of the glyph.
- Remove decorative sparkles and emoji from headings, hero copy, pricing bullets, buttons and footers. Use consistent functional icons. Keep user-authored emoji and symbols with a real product meaning.
- Remove incidental glows, ornamental outlines, dithering, ASCII illustrations and repeated squircles unless the visual brief gives them a purpose.

## 5. Implement color, surfaces and responsive geometry

- Use OKLCH to build new palettes with more consistent perceived lightness across hues. Tint neutral grays subtly when appropriate. Check contrast separately on actual backgrounds, including muted labels, focus indicators and every supported theme. Pair status colors with text or a symbol. Avoid fading individual words through arbitrary shades and opacities.
- Avoid default gradient washes, unbranded purple accents, purple hover fills, neon text shadows and purple glow shadows. If purple belongs to the brand, separate foreground and background clearly. Use gradients only when they support hierarchy or identity. For muddy midpoints, try `background: linear-gradient(90deg in oklch, blue, orange)` with project colors.
- Use an alpha border such as `border: 1px solid rgb(0 0 0 / 0.12)` for subtle separation on a light surface. Verify the edge remains clear when it identifies an input or action. In dark mode, make raised surfaces slightly lighter than the base so elevation survives weak shadows.
- Keep curves concentric for uniformly inset elements. Compute `innerRadius = max(0, outerRadius - edgeInset)` where the inset includes padding and intervening border. An outer radius of 20 px and total inset of 8 px give 12 px. In CSS use `border-radius: max(0px, calc(var(--outer-radius) - var(--edge-inset)))` on the inner element.
- For a carousel with more content offscreen, apply `mask: linear-gradient(90deg, transparent, black 15% 85%, transparent)` to the scrolling visual layer only when helpful. Keep controls, labels, focused items and focus rings clear of the fade.
- For white-backed product photos on a light tinted surface, try `mix-blend-mode: multiply`. Check whites, shadows and product colors against every intended background. Revert if the image darkens or shifts undesirably.
- Fix narrow layouts before desktop polish. Preserve reading order when grids stack. Check zoom, long labels, translated text, button widths, clipping and accidental horizontal scrolling. Use `min-height: 100dvh` for viewport-filling web sections that can grow. Respect device safe areas, including `env(safe-area-inset-bottom)` around fixed bottom controls.
- Scroll sticky and translucent headers over light, dark and detailed content. Check drift, jitter, text contrast, focus visibility and whether the header obscures anchors. Use an opaque surface if blur and a thin border cannot keep content legible.

## 6. Apply UX principles when their conditions arise

| Trigger | Required behavior |
| --- | --- |
| Familiar tasks or navigation (Jakob’s law) | Follow platform conventions for location, labels and behavior. Make clickable, draggable and editable elements recognizable through visible affordances. |
| Small or frequent targets (Fitts’s law) | Put actions close to the point of use. Extend the clickable region around small icons without overlapping neighbors. Keep repeated actions in stable positions. |
| Many simultaneous choices (Hick’s law) | Put common choices first. Use progressive disclosure for advanced settings. Keep the primary path obvious and advanced controls discoverable. |
| Multi-step decisions (Miller’s law) | Group related information into meaningful chunks. Keep prior selections visible so users can compare without memorizing. Treat seven as a memory illustration, never a hard cap on menu length. |
| Large option sets | Offer a searchable combobox when typing would narrow the list faster than scrolling. Support keyboard selection, clearing and no-match feedback. |
| Equivalent input formats (Postel’s law) | Accept harmless differences in whitespace, case and formatting. Return a consistent display format. Preserve meaningful differences and clarify ambiguous values before acting. |
| Waiting for a response (Doherty threshold) | Acknowledge input immediately. Treat 400 ms as a rough responsiveness target. Show pending feedback before the user wonders whether the action registered. |

## 7. Implement the entire interaction

- Use native semantic controls where possible. Supply accessible names for icon-only actions, persistent form labels, visible focus, logical tab order and keyboard activation. Keep essential functionality available without hover. Trap focus in an active modal, support dismissal and restore focus to the trigger on close.
- Wire each control to its intended result. Define default, hover, focus, pressed, selected and disabled states where applicable. Omit unsupported actions or explain why a legitimate action is unavailable. Never ship inert buttons or fake navigation.
- For delayed actions, visibly change the triggering control to a pending state. Keep its dimensions stable, communicate status to assistive technology, prevent duplicate submissions and keep unrelated controls responsive.
- Reserve space for media and results. Use skeletons matching the final layout for data-heavy sections. Replace them without a white gap, abrupt pop or layout shift. Use measured progress when available and an indeterminate indicator otherwise. Investigate slow server requests, blocking work and animation lag.
- Distinguish initial loading, first-use empty, filtered no-results, success and failure. Explain what belongs in an empty view and offer a first action. For no results, offer to clear filters. Preserve user input on failure, identify what went wrong and offer recovery. Support retry and cancellation when applicable.
- Limit optimistic updates to reversible operations. Reflect the change immediately, reconcile with the confirmed response and restore the prior value on failure. Ignore stale responses after cancellation, navigation or a newer request. Keep a visible final state after any transient feedback.

## 8. Specify motion by interaction

Default to minimal motion. Use it to explain origin, state, continuity or outcome. Reduce or remove animation for frequent actions. Honor reduced-motion preferences, preserve equivalent status cues and let users pause long autoplaying content. Treat the values below as starting points for UI controls.

| Interaction | Implementation default |
| --- | --- |
| Routine transition | Keep under 300 ms. Enter promptly with ease-out. Use ease-in-out for movement between visible positions. Avoid abrupt stops. |
| Menu or dropdown | Enter in 150–250 ms. Make exit about 20% shorter. For a 250 ms entrance, use a 200 ms exit. |
| Popover | Compute the transform origin from the actual trigger position. Scale from 0.95 to 1 on entry and shrink back toward that trigger on exit. |
| Button press | Optionally scale the visual surface to 0.97 over 150 ms and restore on release or cancellation. Keep the hit region fixed. |
| List entrance | Stagger rows by about 30 ms. Cap cumulative delay on long lists. Let small details settle just after the parent to create follow-through without delaying input. |
| Icon swap | Crossfade inside the same footprint. Optionally blur only the outgoing glyph up to `filter: blur(4px)`. Keep a stable accessible name unless the action changes. |
| Moving toggle knob | If a physical effect fits, stretch up to 12% along the travel axis with compensating compression. For horizontal motion try `scale(1.12, 0.893)`, then return to normal. |
| Successful action | A single restrained pulse can emphasize a meaningful result. Pair it with a lasting checkmark or status such as “Saved”. Avoid repeating the effect on routine updates. |

- **Hover and scroll.** Limit hover feedback to interactive elements. Avoid aggressive card lifts, tilts, alignment shifts, cursor-following glow shadows, wiggles, bouncing buttons, spring overshoot and off-brand Lottie assets. Start scroll effects when the target is visible. Check for premature triggers, stutter and content flashing into place.
- **Direct manipulation.** Follow the pointer exactly while dragging. Apply easing only after release. At bounds, optional elastic resistance can indicate a limit before settling back. On rapid input, retarget from the current visual position. Cancel obsolete transitions instead of queuing them.
- **Continuity.** When a card expands into a detail view, preserve its identity. In libraries supporting shared transitions, give both representations the same stable `layoutId` per item. Briefly overlap outgoing and incoming visuals to prevent blank frames. Keep only the active view interactive. Use clips or masks for reveals and text-color changes beneath a moving selection.
- **Expressive motion.** Define starting, intermediate and ending key poses and interpolate between them. Use a small wind-up for anticipation, shallow arcs for object travel, compression on impact and stretch along the direction of movement. Preserve apparent volume, perspective and depth. Let secondary motion reinforce the main action. Omit these effects when they slow the task.

## 9. Run the full-site release audit

1. Inventory all routes, navigation destinations and controls, including those behind menus, alternate states, responsive layouts and supported themes. Run relevant build, lint, type and interaction checks. Use automation to cover repeated instances where possible.
2. Test **every button, link, social icon and interactive control across the site**, including unchanged ones. Verify the resulting destination or state. Check internal anchors, external links, redirects and 404s. Social icons must resolve to the intended profile. Reject bare `#` targets, platform homepages and placeholder accounts. Use safe test fixtures or mocks for destructive actions and external side effects.
3. Verify tabs change panels, accordions open and close, carousels advance and reverse, dialogs dismiss and return focus, theme toggles change the rendered theme, and forms validate, submit and recover. Exercise keyboard, pointer and touch paths where supported.
4. Render narrow and wide layouts and test around breakpoints. Inspect grid lines, margins, wrapping, zoom, contrast, safe areas, overflow, sticky elements and loading shifts. Test reduced motion, rapid repeat input, interrupted transitions, slow responses, failure, cancellation and retry. Check actual rendered output before claiming visual verification.
5. For each public web page, verify a descriptive page title beyond “Home”, a specific meta description, a working favicon and a valid Open Graph image. Confirm the intended preview asset loads. Check headers, footers and metadata for stale template values.
6. Where a participant is available for usability testing, observe them attempting the primary task without coaching. Record hesitation, wrong turns and failed recovery. Distinguish observed behavior from the agent’s own walkthrough.
7. Run the red-flag audit below. Fix in-scope defects and repeat affected checks. If access, tooling or scope limits coverage, list the untested routes, controls or scenarios. Never claim a full pass from a sample or code inspection.

## 10. Count anti-vibe-code red flags

Count each applicable numbered flag once across the site, even if repeated. Record a concrete example for each hit. Treat stylistic signals in context. If **5 or more** flags are present, revisit the shared design system, layout and copy before local polish, then rescore. A lower count never excuses a broken flow, inaccessible control or fabricated claim.

### Brand and visuals

1. Purple gradients without brand justification.
2. Decorative sparkle icons or emoji.
3. Hover motion across most cards or controls.
4. Emoji used as heading decoration or UI substitutes.
5. Fabricated or unsupported testimonials.
6. Oversized icons that overpower their labels.
7. Generic font combinations with no consistent type hierarchy.
8. Translucent headers that lose readability as the page scrolls.
9. Inconsistent corner radii on equivalent elements.

### UX and layout

10. Inconsistent component sizes, padding, alignment or placement.
11. Delayed actions with no visible loading state.
12. Misaligned grids, cards or shared edges.
13. Slow interactions, frozen controls or hanging requests.
14. Sticky header jitter or drift.
15. Irregular spacing between equivalent groups.

### Technical quality

16. Missing or broken Open Graph image.
17. Missing or broken favicon.
18. Nonfunctional buttons, links or controls.
19. Broken mobile layout or overflow.
20. Placeholder text, assets or destinations left in production.

### Copy

21. Generic taglines.
22. Incorrect copyright or footer attribution.
23. Stacked buzzwords or redundant marketing language.
24. No clear value proposition or task outcome.

## Completion

Report the implemented changes, checks actually run, audit count before and after fixes, and any unresolved issues or coverage gaps. Label partial counts as partial. For review-only work, report the observed count and prioritized fixes. Keep source edits within the authorized scope.
