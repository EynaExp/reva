# REVA — A4 tri-fold brochure prompts

Prepared from the REVA project in this workspace. Language: English. Audience: security analysts, reverse engineers, application security teams, and researchers. Format: one A4 sheet, printed on both sides, with a conventional roll fold and six panels.

This is a prompt and copy package, not finished print artwork. The messaging below is proposed brochure copy grounded in the local implementation. All six panels are dedicated to explaining REVA's purpose, capabilities, workflow, and technical characteristics.

## 1. Brand reference to attach

Attach these assets to your design tool when supported:

- White REVA wordmark: `docs/reva-logo-white.png`
- Black REVA wordmark: `docs/reva-logo-black.png`
- App logo asset: `public/reva-logo.png`
- Optionally attach an approved screenshot of REVA's analysis workspace. Remove account details, API keys, private filenames, and confidential sample data before sharing it with an external design service.

Use the supplied logo as artwork. Preserve its distinctive angular, distressed lettering, original proportions, and spacing. Do not recreate REVA with a substitute font or add extra distress to other text. The two documentation logos have matching 2077 × 726 pixel dimensions; place them proportionally, preferably 55–70 mm wide. Use the white version against dark backgrounds and the black version against light backgrounds, after checking the supplied files' backgrounds in the design tool.

### Theme colors

The current app uses Tailwind's Zinc neutrals and white primary buttons. Emerald appears in status indicators and links. It is a secondary functional accent, not a dominant brand color.

The hex colors below are rounded sRGB equivalents of the current compiled app tokens, except the explicit light-theme background. Use these values consistently in the design prompts.

| Purpose | App token/reference | Color |
| --- | --- | --- |
| Main dark background | Zinc 950 | `#09090B` |
| Raised dark surface | Zinc 900 | `#18181B` |
| Dark divider / secondary surface | Zinc 800 | `#27272A` |
| Secondary rule | Zinc 700 | `#3F3F46` |
| Main text on dark / light button | Zinc 100 | `#F4F4F5` |
| Secondary text on dark | Zinc 200 | `#E4E4E7` |
| Supporting text on dark | Zinc 300 | `#D4D4D8` |
| Large muted labels only | Zinc 400 | `#9F9FA9` |
| Main text on light | Zinc 900 | `#18181B` |
| Light-theme background | Explicit app CSS | `#FAFAFA` |
| Secondary green accent | Emerald 400 | `#00D492` |
| Small status marker | Emerald 500 | `#00BC7D` |

For small printed text, favor `#E4E4E7` or `#D4D4D8` on dark panels. Use dark text on light panels. Reserve green for tiny markers, selected rules, or a small detail; do not use green for long text or flood-fill panels. Dark gray dividers should remain visible in a physical proof.

### Typography and design character

- The app uses a system sans-serif stack headed by the platform UI font, followed by Segoe UI, Roboto, Helvetica Neue, Noto Sans, and Arial.
- Brochure production choice: use Segoe UI where available, or Arial consistently as the portable fallback. This is a print translation of the app, not a claim that REVA has a separate custom typeface.
- Use a monospace face only for short file types, filenames, or tiny technical labels: SFMono-Regular, Menlo, Consolas, or an equivalent available monospace font.
- Cover headline: approximately 29–33 pt, semibold, adjusted to preserve the specified line breaks.
- Panel headings: approximately 17–21 pt, semibold.
- Body: 10–10.5 pt with approximately 13.5–14.5 pt leading. Never shrink body text below 9.5 pt to force a fit.
- Captions and short format labels: 8.5–9 pt, used sparingly.
- Use generous spacing, flat surfaces, thin rules, restrained corner rounding, and clear hierarchy.
- Keep the logo's texture unique to the logo. The rest of the brochure should feel precise, calm, technical, and readable.

## 2. Print dimensions and panel order

Use two separate landscape pages. Each page represents one side of the same sheet. All measurements below refer to the trimmed page, excluding bleed.

| Specification | Requirement |
| --- | --- |
| Finished flat sheet | A4 landscape, 297 × 210 mm |
| Printed sides | Outside and inside |
| Fold | Conventional roll fold / letter fold |
| Folded size | Approximately 100 × 210 mm |
| Outside panels, left to right | Fold-in flap 97 mm · back cover 100 mm · front cover 100 mm |
| Outside fold guides | 97 mm and 197 mm from the trimmed left edge |
| Inside panels, left to right | 100 mm · 100 mm · fold-in flap reverse 97 mm |
| Inside fold guides | 100 mm and 200 mm from the trimmed left edge |
| Bleed | 3 mm beyond all four outside trim edges |
| Full canvas including bleed | 303 × 216 mm per side |
| Safe area | At least 7 mm from outer trim edges and 5 mm on either side of a fold |
| Raster images | 300 ppi at final placed size |
| Text and logo | Keep editable text and vector artwork where available |
| Output | Two-page print PDF, outside first, inside second; PDF/X-4 if supported and accepted by the printer |

The inside panel widths reverse because that page shows the opposite side of the sheet. Bleed belongs around the outer sheet perimeter, not between panels. Keep guides on a nonprinting layer. Do not mirror the text. The printer's supplied dieline and fold allowance take priority over these conventional dimensions; confirm the duplex orientation with a folded proof before the print run.

For an image-only tool, the full-bleed canvas is approximately 3579 × 2551 pixels at 300 ppi. Such an output is a visual concept; exact type, geometry, and logo placement should be assembled and checked in a layout tool.

## 3. Master prompt — use in a layout or design tool

Copy the following prompt. Attach the REVA logo assets first.

```text
Create a complete, editable A4 tri-fold product brochure for REVA, using the attached REVA logos and the exact product copy supplied in the outside and inside prompts. Produce two landscape pages: page 1 is the outside spread; page 2 is the inside spread. This is an English brochure for security analysts, reverse engineers, application security teams, and researchers.

PRODUCT
REVA is an AI-assisted, sandboxed reverse engineering workbench. Users upload a file or a package, ask questions in natural language, and inspect results from real analysis tools. It supports persistent analysis sessions, evidence review, saved findings, downloadable artifacts, and Markdown conversation export. It can be self-hosted with Docker and configured with supported cloud or local AI endpoints. The selected AI endpoint determines where model prompts and responses are processed. Do not imply that every deployment is offline or that files are perfectly contained against every threat.

BRAND
Use the supplied REVA artwork, retaining its angular, distressed wordmark exactly. Use the white logo on dark surfaces and the black version on light surfaces. Do not type a replacement logo. The app's visual identity is primarily near-black, charcoal, and off-white, with tiny emerald status and link accents.

Use this fixed palette:
- Main dark background: #09090B.
- Raised dark surface: #18181B.
- Divider and secondary surface: #27272A.
- Secondary rule: #3F3F46.
- Headings and primary text on dark: #F4F4F5.
- Body text on dark: #E4E4E7 or #D4D4D8.
- Light background: #FAFAFA.
- Text on light: #18181B.
- Sparse accent: #00D492; optional small status marker: #00BC7D.

Keep at least 95% of the colored design area neutral. Green should appear only as a tiny status dot, short rule, or small technical detail. Use Segoe UI, or Arial throughout if Segoe UI is unavailable. Reserve a monospace font for short technical labels. Use a 29–33 pt cover headline, 17–21 pt panel headings, and 10–10.5 pt body type with comfortable leading. Do not reduce body type below 9.5 pt.

DESIGN DIRECTION
Create an editorial software product brochure that looks like a printed extension of REVA's interface: clear spacing, fine separators, functional outline icons, readable paragraphs, and a strong cover hierarchy. Use a near-black outside spread and a light inside spread, reflecting the app's two appearance modes. Keep the same type system, rules, and icon style across both sides. Give the design a deliberate technical character without clutter.

Use the actual app screenshot if one is attached and legible at this size. If no screenshot is attached, use a minimal abstract line diagram of a file package, a sandbox boundary, analysis tools, and evidence. An abstract diagram must not impersonate a real application screenshot. Use flat artwork; show both complete spreads straight-on. A folded mockup may be an additional preview only.

PRINT AND FOLDING
Trim size: 297 × 210 mm, landscape, per side. Add 3 mm bleed beyond every outer edge, for a 303 × 216 mm full-bleed canvas. Outside page from left to right: fold-in flap 97 mm, back cover 100 mm, front cover 100 mm. Place outside fold guides at x=97 mm and x=197 mm. Inside page from left to right: 100 mm, 100 mm, 97 mm. Place inside fold guides at x=100 mm and x=200 mm. These coordinates start at the trimmed left edge, not at the bleed edge.

Keep all text and important logo details at least 7 mm from outside trim edges and 5 mm from both sides of every fold. Never run a word, icon, or screenshot label across a fold. Background fields may continue across panels. Put all trim and fold guides on a nonprinting layer. Follow a supplied printer dieline if it differs from these conventional measurements.

COPY AND ACCURACY
Use the supplied six-panel copy verbatim. Do not invent customers, certifications, performance figures, pricing, partnerships, or guaranteed analysis outcomes. Keep the sandboxing language qualified. Analysis results require analyst review. Green status markers are visual accents and must not imply a security certification.

Use all six panels exclusively for product explanations. Include no contact or response elements, promotional calls to action, reserved blocks, or production placeholders. The back cover must explain the product, just like the other panels.

DELIVERY
Return an editable design with separate text, logo, diagram, background, and guide layers, plus a two-page print PDF if your tool supports it. Use the printer's CMYK profile during final export; preserve the specified sRGB colors in the editable master. Do not invent universal CMYK equivalents or claim screen green will reproduce identically on paper. Use 100% K for small dark text on the light inside spread where appropriate, and follow the printer's ink limits for large dark areas. Verify panel ordering, readable type, image resolution, bleed, and all fold clearances before delivery.
```

## 4. Outside spread prompt — copy and paste

This prompt is self-contained so the outside can be generated separately. Attach the white logo. If generating the inside later, attach the approved outside spread as a style reference as well.

```text
Design the OUTSIDE spread of an English A4 roll-fold brochure for REVA, an AI-assisted reverse engineering workbench. Output a complete flat landscape spread, viewed straight-on, with all three panels visible. This spread is page 1 of a two-sided brochure.

GEOMETRY
Trim: 297 × 210 mm. Add 3 mm outer bleed on every side, making the complete canvas 303 × 216 mm. Measured from the trimmed left edge, the left panel is 97 mm wide, center panel 100 mm, and right panel 100 mm. Fold guides are x=97 mm and x=197 mm. Keep all essential content 7 mm from outer trim edges and 5 mm from fold lines. Do not print the guide lines. The left panel is the fold-in flap, the center is the back cover, and the right is the front cover.

VISUAL IDENTITY
Use #09090B for the front cover, #18181B for the back cover, and #09090B for the fold-in flap, with fine #27272A or #3F3F46 separators. Use #F4F4F5 for headings and #E4E4E7 or #D4D4D8 for body copy. Restrict #00D492 to one or two tiny dots or a short rule. Use the supplied white REVA wordmark exactly, preserving its aspect ratio and distinctive texture. Use Segoe UI or Arial for all other text and a monospace font for short file-type labels. Use 10–10.5 pt body type and comfortable leading. Keep the result precise, minimal, and clearly related to a dark software workbench.

RIGHT PANEL — FRONT COVER
Place the supplied white REVA wordmark near the upper left of this panel, approximately 60–68 mm wide. Leave generous space below it.

Small descriptor:
Sandboxed reverse engineering workbench

Main headline, with these line breaks:
Your files.
Your questions.
Deeper understanding.

Use approximately 29–33 pt semibold for this headline. Adjust spacing before shrinking type.

Supporting copy:
Explore binaries and software packages with an AI analyst that uses real reverse engineering tools.

Near the bottom, add this small line:
Upload. Ask. Inspect the evidence.

Use a restrained background detail: fine gray paths connecting a small file icon to a simple sandbox outline. Keep this artwork secondary to the headline and free of fake code or invented interface text.

LEFT PANEL — FOLD-IN FLAP
Heading:
Start with a question.

Intro:
Bring a file or an entire package. Ask what matters to your investigation.

Show these three example questions as short, clearly spaced quotations, separated by thin rules:
“What does this program do?”
“Where does it handle encryption?”
“Which files contain the relevant logic?”

Closing copy:
REVA helps you move from an unfamiliar sample to a focused investigation, with tool activity and evidence available for review.

Small format line, wrapped into two or three short rows if needed:
ELF · PE · Mach-O · APK · ASAR · WASM
SQLite · PCAP · GGUF · source trees

Do not present the example questions as guaranteed analysis results. Keep this panel airy and easy to scan after opening the front cover.

CENTER PANEL — BACK COVER
Place a smaller REVA logo near the top.

Heading:
One connected analysis workspace.

Body:
REVA brings uploaded files, AI-assisted questions, analysis tools, and supporting evidence into a single browser-based workbench.

Use three compact explanatory sections with thin separators:

Package-aware analysis
Keep related files together and switch between analysis targets as the investigation develops.

Traceable findings
Review the tool activity behind an answer and save findings linked to the supporting evidence.

Continuity across sessions
Return to saved conversations, revisit earlier answers, and continue the investigation from the existing context.

Use this panel entirely for product explanation. Keep its spacing balanced with the other two panels, with no reserved blocks or response elements.

Small footer:
For authorized research and analysis. Review AI-generated conclusions against the underlying evidence.

FINAL REQUIREMENTS
Keep every word editable if the design tool supports text layers. Use the exact copy above. All three panels must contain product explanations only; include no contact or response elements, promotional calls to action, reserved blocks, or production placeholders. Do not add prices, customer logos, certifications, unsupported statistics, or extra features. Use simple monochrome outline icons only where they improve comprehension. Avoid stock hackers, hooded figures, green code rain, locks as a hero image, neon lighting, purple gradients, metallic 3D letters, excessive circuit-board decoration, and dense UI collages. Produce this complete flat outside spread first; an optional folded preview must be a separate image. This is a design concept until its text and print geometry are checked in a layout tool.
```

## 5. Inside spread prompt — copy and paste

This prompt is also self-contained. Attach the black logo and the approved outside design to keep the two sides consistent.

```text
Design the INSIDE spread of an English A4 roll-fold brochure for REVA, an AI-assisted reverse engineering workbench. Match the attached outside spread's typography, logo treatment, fine rules, spacing rhythm, and restrained visual character. Output a complete flat landscape spread viewed straight-on. This is page 2 of the same sheet.

GEOMETRY
Trim: 297 × 210 mm. Add 3 mm outer bleed on every side, making the complete canvas 303 × 216 mm. The inside panels are 100 mm, 100 mm, and 97 mm wide from left to right. Place nonprinting fold guides at x=100 mm and x=200 mm, measured from the trimmed left edge. The narrower inside panel is on the RIGHT because this is the reverse side of the outside spread. Keep essential content at least 7 mm from outer trim edges and 5 mm from either side of both fold lines. Do not mirror the text.

VISUAL IDENTITY
Use #FAFAFA as the inside background and #18181B for main text. Use #27272A or a lighter neutral rule with sufficient print contrast for dividers. Use #00BC7D or #00D492 only for a few very small markers. If using the REVA wordmark, place the supplied black artwork proportionally, without redrawing it. Use Segoe UI or Arial, matching the outside exactly. Panel headings should be approximately 17–21 pt; body copy 10–10.5 pt with comfortable leading. Keep each panel's contents independently readable. Align heading baselines across the three panels. Do not create a headline that crosses a fold.

LEFT PANEL — THE WORKFLOW
Small label:
THE WORKFLOW

Heading:
From upload to investigation.

Use three vertically stacked steps with simple file, dialogue, and evidence outline icons. The numbers are workflow steps, not brochure panel labels.

01 — Upload your files
Add a binary, multiple files, or a folder tree. Keep related files together in one analysis session.

02 — Ask in plain language
Describe what you want to understand. REVA's AI analyst can call analysis tools on the uploaded files.

03 — Inspect and continue
Review tool activity and supporting evidence, save findings, and ask the next question.

Short closing line:
Keep the investigation connected as your understanding grows.

Under the steps, optionally use a very small three-part schematic: Files → Questions → Evidence. Keep it within this panel. It illustrates the user workflow and is not a network architecture diagram.

CENTER PANEL — THE TOOLSET
Small label:
THE TOOLSET

Heading:
Go beyond a surface scan.

Use three compact capability groups with thin separators and simple monochrome icons.

Code and structure
Inspect disassembly, decompiled functions, cross-references, strings, and metadata with REA analysis tools.

Files in context
Work across binaries, app packages, captures, databases, and source trees. Switch analysis targets within a session.

Evidence and findings
Inspect tool results and save evidence-linked findings. Keep hypotheses separate from findings you have reviewed and marked verified.

Near the bottom, place a small dark inset using #18181B, white text, and a monospace label. This is a genuine explanatory text element, not a fake screenshot.

Inset label:
ASK. TRACE. VERIFY.

Inset text:
Use the evidence to guide the next question.

RIGHT PANEL — THE WORKSPACE
Small label:
THE WORKSPACE

Heading:
Control the investigation.

Use four clearly separated short sections.

Sandboxed sessions
Files are analyzed in session-specific Docker containers, with a separate analyzer container. Network access is disabled by default.

Flexible AI configuration
Connect supported cloud services or compatible local model endpoints. Model availability depends on your configuration.

Persistent work
Reopen saved sessions, review earlier answers, and continue working with your files and findings.

Useful outputs
Export conversations as Markdown and download generated artifacts individually or as a ZIP archive.

Small closing note:
Self-hosted deployment. Data handling depends on your configured AI endpoint and deployment settings.

FINAL REQUIREMENTS
Use all supplied copy verbatim. All three panels must contain product explanations only; include no contact or response elements, promotional calls to action, reserved blocks, or production placeholders. If space is tight, reduce decorative space or remove optional illustration before adjusting type; never reduce body text below 9.5 pt. Keep the inside lighter than the outside while retaining the same brand system. Use genuine supplied screenshots only if they remain legible and do not displace this copy. Otherwise rely on simple line icons and the small workflow diagram. Do not invent certifications, customer names, performance figures, automatic verification, perfect containment, offline operation in every configuration, or guaranteed results. Preserve analyst review as part of the product story. Produce a flat inside spread, not only a folded mockup. Keep text and graphics editable where supported.
```

## 6. Image-generator instruction to append, if needed

Use this addition only if your selected tool generates a single raster image rather than an editable layout:

```text
Render one high-resolution, flat brochure spread at a time, landscape ratio 303:216 including bleed, approximately 3579 × 2551 px if supported. Use the supplied logos as references without altering their letterforms. Prioritize panel composition, visual hierarchy, and the correct neutral palette. Render the exact English copy as clearly as possible, without substituting random text. Include product explanations only, with no contact or response elements or promotional calls to action. If exact text or logo reproduction is unreliable, leave those areas clean for manual placement rather than inventing new wording. This output is a visual concept. Editable typography, exact fold guides, and color conversion will be completed and checked in a layout tool. Do not describe a raster render as print-ready artwork.
```

## 7. Content review before printing

- Keep all six panels focused on the product's purpose, capabilities, workflow, and technical characteristics.
- Confirm the back cover contains the supplied explanatory copy and no reserved blocks or promotional calls to action.
- Review whether the listed file types match the exact REA build and tools you will ship. The list reflects the current app's upload-page examples, not a guarantee that every analysis technique works for every format.

## 8. Source notes and production checks

Local source references used to ground the prompts:

- `README.md`: product description, session architecture, network defaults, model settings, multi-file uploads, appearance, saved sessions, artifacts, and conversation export.
- `public/index.html`: the current product descriptor, file-format examples, primary button styling, and evidence/finding interface.
- `public/styles.css`: the explicit light background and monochrome interface styling.
- `public/vendor/tailwind.css`: the current system font stack and color token values, converted to rounded sRGB for the palette above.
- `public/app.js`, `server/analysisRecords.js`, and `server/index.js`: evidence review, user-marked finding status, artifacts, and Markdown export.
- `docs/reva-logo-white.png` and `docs/reva-logo-black.png`: supplied REVA wordmark artwork.

Before sending artwork to the printer:

1. Confirm all six panels use the supplied product explanations without added response elements or placeholders.
2. Verify that outside right is the front cover and outside center is the back cover.
3. Confirm that the 97 mm flap moves from the outside left to the inside right.
4. Make a full-size duplex paper proof and physically fold it.
5. Confirm the printer's fold allowance, duplex orientation, bleed, color profile, and ink coverage limits.
6. Inspect body type, thin rules, and dark panel contrast on paper.
7. Check all logo edges and screenshot labels, if used, at final size.
8. Keep a separate editable master and export only the agreed print pages, with guides hidden.
