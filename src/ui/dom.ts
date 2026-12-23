type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown>;

/** Creates an element. `on*` props become listeners, known properties are set directly, the rest become attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'style') el.style.cssText = v as string;
    else if (k === 'value' || k === 'checked' || k === 'disabled') (el as unknown as Props)[k] = v;
    else el.setAttribute(k === 'class' ? 'class' : k, v === true ? '' : String(v));
  }
  add(el, kids);
  return el;
}
function add(el: Element, kids: Child[]) {
  for (const c of kids) {
    if (Array.isArray(c)) add(el, c);
    else if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  }
}
export function fill(el: Element, ...kids: Child[]) { el.replaceChildren(); add(el, kids); }

let dialogs = 0;
/** Opens a modal and resolves with the pressed button's value, or '' when dismissed. */
export function ask(title: string, body: Child, buttons: { value: string; label: string; kind?: 'main' | 'danger' }[], form?: (f: HTMLFormElement) => string | null, cls = ''): Promise<string> {
  const id = `dlg-${++dialogs}`, err = h('p', { class: 'field-error', role: 'alert' });
  const f = h('form', { method: 'dialog' },
    h('h2', { id }, title), body, err,
    h('div', { class: 'row end' }, buttons.map(b => (b.value
      ? h('button', { value: b.value, class: `btn ${b.kind ?? ''}`, type: 'submit' }, b.label)
      // Not a submit button, or pressing Enter in a field would choose it.
      : h('button', { class: 'btn', type: 'button', onclick: () => d.close('') }, b.label)))));
  const d: HTMLDialogElement = h('dialog', { 'aria-labelledby': id, class: cls }, f);
  f.addEventListener('submit', e => {
    const v = ((e as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
    const problem = v ? form?.(f) : null;
    if (problem) { e.preventDefault(); err.textContent = problem; }
  });
  document.body.append(d);
  d.showModal();
  return new Promise(ok => d.addEventListener('close', () => { const v = d.returnValue; d.remove(); ok(v); }, { once: true }));
}

export function toast(text: string, bad = false) {
  const el = h('div', { class: `toast ${bad ? 'bad' : ''}`, role: bad ? 'alert' : 'status' }, h('span', {}, text));
  const close = () => el.remove();
  el.append(h('button', { type: 'button', 'aria-label': 'Close', onclick: close }, '×'));
  document.getElementById('toasts')!.append(el);
  const wait = () => setTimeout(() => (el.matches(':hover, :focus-within') ? wait() : close()), 6000);
  wait();
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A labelled group of radio buttons drawn as one segmented control. */
export function segmented<T extends string>(label: string, options: { value: T; label: string; hint?: string; icon?: Node; tip?: string; disabled?: boolean }[], value: T, onchange: (v: T) => void, cls = ''): HTMLFieldSetElement {
  const name = `seg-${++dialogs}`;
  return h('fieldset', { class: `seg ${cls}` }, h('legend', {}, label),
    h('div', {}, options.map(o => h('label', o.tip ? { 'data-tip': o.tip } : {},
      h('input', { type: 'radio', name, value: o.value, checked: o.value === value, disabled: o.disabled, 'aria-description': o.tip, onchange: () => onchange(o.value) }),
      h('span', {}, o.icon, h('b', {}, o.label), o.hint && h('small', {}, o.hint))))));
}
