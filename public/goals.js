export function createGoalsMenu({ api, getSession, isBusy, onRun, onError }) {
  const panel = document.getElementById('goalsPanel');
  const list = document.getElementById('goalsList');
  const form = document.getElementById('goalForm');
  const input = document.getElementById('goalInput');
  const count = document.getElementById('goalCount');
  const run = document.getElementById('runGoalsBtn');
  const status = document.getElementById('goalStatus');
  let sessionId, saving = false, editing = null;
  const button = (label, action, className = '') => {
    const node = document.createElement('button');
    node.type = 'button'; node.textContent = label; node.className = className;
    node.addEventListener('click', action);
    return node;
  };
  const busy = () => saving || isBusy();
  function refreshBusy() {
    const locked = busy();
    panel.querySelectorAll('input, textarea, button').forEach(node => { node.disabled = node.type === 'checkbox' || locked; });
    run.disabled = locked || !(getSession()?.goals || []).some(goal => !goal.done) || editing !== null;
    input.disabled = locked || (getSession()?.goals || []).length >= 30;
    form.querySelector('button').disabled = input.disabled;
    status.textContent = saving ? 'Saving…' : isBusy() ? 'REVA is working on your active goals.' : '';
  }
  async function change(payload, focusAfter) {
    if (busy()) return;
    const id = getSession()?.id;
    if (!id) return;
    saving = true; refreshBusy();
    try {
      const result = await api(`/api/sessions/${encodeURIComponent(id)}/goals`, { method: 'PATCH', body: JSON.stringify(payload) });
      if (getSession()?.id !== id) return;
      getSession().goals = result.goals;
      editing = null;
      if (payload.action === 'add' && focusAfter === 'input') input.value = '';
      render();
      status.textContent = 'Saved';
      if (!focusAfter) return true;
      requestAnimationFrame(() => {
        if (getSession()?.id !== id) return;
        if (focusAfter === 'input') input.focus();
        else [...list.querySelectorAll('[data-goal-id]')].find(row => row.dataset.goalId === payload.id)?.querySelector(focusAfter || 'input')?.focus();
      });
    } catch (err) { onError(err.message); }
    finally { saving = false; refreshBusy(); }
  }
  function render() {
    const session = getSession();
    if (sessionId !== session?.id) { sessionId = session?.id; input.value = ''; editing = null; }
    const goals = session?.goals || [];
    const done = goals.filter(goal => goal.done).length;
    count.textContent = goals.length ? `${done}/${goals.length}` : '';
    count.setAttribute('aria-label', `${done} of ${goals.length} goals completed`);
    list.replaceChildren();
    for (const goal of goals) {
      const row = document.createElement('li'); row.className = 'goal-row'; row.dataset.goalId = goal.id;
      if (editing === goal.id) {
        const editor = document.createElement('form'); editor.className = 'goal-editor';
        const field = document.createElement('textarea'); field.value = goal.text; field.maxLength = 500; field.required = true; field.rows = 2;
        field.setAttribute('aria-label', 'Edit goal');
        const save = document.createElement('button'); save.type = 'submit'; save.textContent = 'Save';
        const cancel = button('Cancel', () => { editing = null; render(); focusEdit(goal.id); });
        const submit = () => { if (field.value.trim()) void change({ action: 'edit', id: goal.id, text: field.value }, 'button'); };
        editor.addEventListener('submit', event => { event.preventDefault(); submit(); });
        field.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.preventDefault(); editing = null; render(); focusEdit(goal.id); }
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
        });
        editor.append(field, save, cancel); row.append(editor);
        requestAnimationFrame(() => { if (field.isConnected) field.focus(); });
      } else {
        const label = document.createElement('label'); label.className = 'goal-label';
        const check = document.createElement('input'); check.type = 'checkbox'; check.checked = goal.done;
        check.disabled = true;
        check.title = goal.done ? 'Verified complete by REVA' : 'REVA will check this after verification';
        const text = document.createElement('span'); text.textContent = goal.text;
        if (goal.done) { row.classList.add('goal-done'); text.title = goal.completedBy === 'model' ? `Verified by REVA: ${goal.completionReason}` : 'Previously completed'; }
        label.append(check, text);
        const edit = button('Edit', () => { editing = goal.id; render(); }, 'goal-edit'); edit.setAttribute('aria-label', `Edit goal: ${goal.text}`);
        const remove = button('×', () => void change({ action: 'remove', id: goal.id }, 'input'), 'goal-remove'); remove.setAttribute('aria-label', `Remove goal: ${goal.text}`);
        row.append(label, edit, remove);
      }
      list.append(row);
    }
    refreshBusy();
  }
  function focusEdit(id) { [...list.children].find(row => row.dataset.goalId === id)?.querySelector('.goal-edit')?.focus(); }
  form.addEventListener('submit', event => { event.preventDefault(); if (input.value.trim()) void change({ action: 'add', text: input.value }, 'input'); });
  run.addEventListener('click', () => {
    if (busy() || editing !== null) return;
    onRun('Work through all unfinished goals in my checklist in order. Complete and verify the first goal before moving to the next. Continue until all goals are verified or report a concrete blocker.');
  });
  return { render, refreshBusy, async addSelection(text) {
    if (busy() || editing !== null) return 'Finish the active goal or edit first.';
    return await change({ action: 'add', text }) ? 'Added to Goals.' : 'Could not add this goal.';
  } };
}
