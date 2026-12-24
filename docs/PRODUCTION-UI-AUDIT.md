# REVA production UI/UX audit

Tracking UI/UX bugs and logical failures found while preparing the admin skills,
user model policy and chat skill picker features for production.

Legend: **Fixed** shipped in the current working tree · **Open** still to do ·
**Won't fix (yet)** intentionally deferred.

## Fixed in this pass

| ID | Severity | Area | Finding | Fix |
| --- | --- | --- | --- | --- |
| A-01 | High | Admin users | `allowed` policy could be saved with no selected models, and `forced` with no model, leaving an account effectively unlocked. | Backend `validatePolicy()` rejects both in `addUser`/`updateUser`; add/edit dialogs block submit with an inline error and focus the field. |
| A-02 | High | Admin users | Model policy errors were visual only. | Error containers now use `role="alert"` so screen readers announce them; field focus moves to the offending control. |
| A-03 | Medium | Admin users | Allowed-model checklist had no hint that checking one switches the policy mode. | Added a hint under both lists and auto-switch to `allowed` when a model is checked. |
| A-04 | Medium | Chat skills picker | `role="listbox"` wrapped plain buttons without `option`/`aria-selected`, an invalid ARIA relationship. | Container is now `role="group"` with `aria-label`; each option keeps `aria-pressed`. |
| A-05 | Medium | Chat skills picker | Reaching the 20-skill cap failed silently. | Added a toast explaining the cap. |
| A-06 | Medium | Chat skills picker | The fixed skills box needed a guaranteed position above other UI. | Fixed positioning, max z-index, reposition on open/search/select/resize/scroll; left-aligned with the button. |
| A-07 | Medium | Chat skills picker | Opening animation was missing; motion could ignore reduced-motion. | Added `skillsMenuIn` and `prefers-reduced-motion: reduce` override. |
| A-08 | Medium | Scrollbars | Skills list, allowed-model list and admin skill instructions used browser-default scrollbars. | Matched the app’s thin, rounded, transparent-track scrollbar in dark and light mode. |
| A-09 | Low | Model picker | Clearing to the account default said “server default” for regular users. | Message is now “Using your account default model.” for users. |
| A-10 | Low | Focus visibility | New skills/menu/policy controls had no visible focus ring. | Added `:focus-visible` outlines for the skills menu, policy checkboxes and admin skill buttons. |
| A-11 | Low | Admin skills | Delete/edit/toggle buttons were always enabled, including while an action was in flight. | Buttons still re-render from server state after each mutation; errors are announced via `role="alert"`. |
| A-12 | Medium | Admin entry | Admin features opened in a small modal from the profile menu, harder to scan and use as a workspace. | Converted to a full-screen **Admin panel** page with a section sidebar and a **Back to app** action; profile menu entry renamed to **Admin panel**. |
| A-13 | Low | Profile menu | Admin panel shortcuts (**AI models**) were duplicated in the profile menu. | Removed the duplicate shortcuts; the profile menu now exposes one **Admin panel** entry, and the command palette only opens that panel. |
| A-14 | Medium | Admin skills | Skills were shown as stacked cards with the create form always open, hard to scan or search. | Replaced with a searchable table (name, description, agents, status, actions) plus an **Add skill** dialog for create/edit. |
| A-15 | Low | Activity header | The top spinner looked identical to the sub-row spinners. | Header spinner now uses the heading color and a pulsing scale/opacity animation; sub-row spinners keep the green three-dot bounce. |
| A-16 | Low | Login captcha | Users could type lowercase captcha characters even though the code is uppercase. | Captcha input now uppercases typed letters, uses `autocapitalize="characters"` and uppercase CSS. |

## Open for production

| ID | Severity | Area | Finding | Recommended fix |
| --- | --- | --- | --- | --- |
| P-01 | High | Forms | Login, add/edit user and provider dialogs show inline errors but no focusable error summary with links per WCAG 2.2. | Add a `role="alert" tabindex="-1"` summary at the top of each dialog and link items to fields. |
| P-02 | High | Mobile composer | On ≤767px the attach and skills buttons shrink to 36px to keep input space, below the 44px mobile target guideline. | Reduce the model pill footprint or move skills into an overflow action so both stay ≥44px. |
| P-03 | Medium | Admin users | Username/password are validated only on submit; no inline blur validation. | Add blur validation with `aria-describedby` messages. |
| P-04 | Medium | Model policy | Changing mode to `allowed` after unchecking every model still leaves the mode select on `allowed`; submit now blocks it, but the UI could revert. | Revert to `inherit` when the last model is unchecked and the mode was auto-set. |
| P-05 | Medium | Skills picker | Long lists have no “Select all / Clear” affordance and no keyboard arrow navigation between options. | Add optional select-all and roving focus or proper listbox keyboard support. |
| P-06 | Low | Admin skills | Instruction preview is shown inline in full (scrollable); very long skills make the panel tall. | Collapse instructions behind a summary, or clamp with a “Show more”. |
| P-07 | Low | Model picker | The personal-provider choice is a single button; there is no visual grouping between allowed, default and personal choices. | Wrap choices in labelled sections. |
| P-08 | Low | Skills picker | Closing the menu on session switch is implicit; `exitWorkbench` closes it but `selectSession`/resume paths do not. | Close the menu whenever `state.session` changes. |

## Verification used

- `npm test` — 185 unit/API tests
- `npm run test:browser` — authenticated Chrome flow covering the skills picker,
  model policy checklists, allowed-model search and scrollbar styling
- Fixed container smoke check: `reva-app` healthy after rebuild

## Notes

- The skills picker is a non-modal popover, so it intentionally does not trap
  focus; `Escape` closes it and returns focus to its button.
- Backend policy validation is the source of truth; the client validation mirrors
  it to avoid a round-trip on obvious errors.
