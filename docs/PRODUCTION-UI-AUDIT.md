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
| A-17 | High | Mobile composer | On ≤767px the attach and skills buttons shrank to 36px, below the 44px touch target guideline, while the model pill consumed 92px. | Attach, skills, model and Send are now 44px targets on phones; the model pill collapses to a 44px icon button with its full name in the accessible label and tooltip. |
| A-18 | Medium | Model policy | After auto-switching from `inherit` to `allowed`, unchecking the last model left the policy in an invalid `allowed` mode. | The mode now reverts to `inherit` when the last model is unchecked and the switch was automatic; manual mode changes are left untouched. |
| A-19 | Medium | Chat skills picker | Long lists had no select-all shortcut, keyboard arrow navigation or focus retention after toggling. | Added **Select all** (disabled when every visible skill is selected), Arrow/Home/End navigation, focus retention across re-renders and composed-path outside-click handling. |
| A-20 | Low | Model picker | Allowed models, account default and personal provider were a flat list with weak grouping. | Choices are now grouped under labelled sections (`ACCOUNT DEFAULT`, `MODELS ALLOWED FOR YOUR ACCOUNT`, `PERSONAL PROVIDER`; admins see `WORKSPACE MODELS`). |
| A-21 | Low | Chat skills picker | Switching sessions or entering the workbench could leave the popover open. | Session switches and workbench entry now close the skills menu. |
| A-22 | Medium | Admin panel | At phone widths the fixed sidebar left ~198px of content and clipped tables sideways. | Below 767px the sidebar becomes a horizontally scrollable tab bar above the content, the header stays compact, and skill/user tables scroll inside their card without page overflow. |
| A-23 | Low | Mobile toasts | Fixed bottom-right toasts overlapped the composer while typing. | On phones toasts are anchored below the header, spanning the viewport above the composer. |

## Open for production

| ID | Severity | Area | Finding | Recommended fix |
| --- | --- | --- | --- | --- |
| P-01 | High | Forms | Login, add/edit user and provider dialogs show inline errors but no focusable error summary with links per WCAG 2.2. | Add a `role="alert" tabindex="-1"` summary at the top of each dialog and link items to fields. |
| P-03 | Medium | Admin users | Username/password are validated only on submit; no inline blur validation. | Add blur validation with `aria-describedby` messages. |
| P-06 | Low | Admin skills | Instruction preview is shown inline in full (scrollable); very long skills make the panel tall. | Collapse instructions behind a summary, or clamp with a “Show more”. |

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
