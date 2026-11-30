import type { DeckAction, DeckButton, MediaAction } from '../../src/shared/protocol';
import type { Conn } from './conn';
import { $, buzz, toast } from './ui';

let buttons: DeckButton[] = [];
let editing = false;
let editIndex = -1; // -1 = new button
let conn: Conn;

const rid = () => Math.random().toString(36).slice(2, 10);

const deckListeners: (() => void)[] = [];

export function setDeck(list: DeckButton[]): void {
  buttons = list;
  render();
  for (const l of deckListeners) l();
}

/** The deck buttons, for the panel's "Deck buttons" widget. */
export function deckButtons(): readonly DeckButton[] {
  return buttons;
}
export function onDeckChange(fn: () => void): void {
  deckListeners.push(fn);
}

function save(): void {
  if (!conn.send({ t: 'deck.save', buttons })) toast('Not connected', 'error');
  render();
}

function render(): void {
  const grid = $('deck');
  grid.classList.toggle('editing', editing);
  grid.replaceChildren(
    ...buttons.map((b, i) => {
      const el = document.createElement('button');
      el.className = 'deck-btn';
      el.style.setProperty('--c', b.color ?? '#6d5dfc');
      const icon = document.createElement('span');
      icon.className = 'deck-icon';
      icon.textContent = b.icon || '⬜';
      const label = document.createElement('span');
      label.className = 'deck-label';
      label.textContent = b.label;
      el.append(icon, label);
      el.onclick = () => {
        if (editing) return openEditor(i);
        buzz(12);
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        if (!conn.send({ t: 'deck.run', id: b.id })) toast('Not connected', 'error');
      };
      return el;
    }),
  );
  if (!buttons.length) {
    const p = document.createElement('p');
    p.className = 'muted center';
    p.textContent = 'No buttons yet — tap “Edit buttons” to add one.';
    grid.append(p);
  }
  $('deck-edit').classList.toggle('on', editing);
  $('deck-tools').hidden = !editing;
  fit();
}

// ------------------------------------------------------------------ fit to screen
// Pick the column count that gives the biggest square buttons while showing all of them
// without scrolling. Falls back to a scrolling grid when there are too many buttons.
const GAP = 10;
const MIN_CELL = 66;
function fit(): void {
  const grid = $('deck');
  const n = buttons.length;
  const w = grid.clientWidth;
  const h = grid.clientHeight;
  if (!n || !w || !h) return;
  let best = 0;
  let bestCols = 1;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cell = Math.min((w - GAP * (cols - 1)) / cols, (h - GAP * (rows - 1)) / rows);
    if (cell > best) {
      best = cell;
      bestCols = cols;
    }
  }
  if (best >= MIN_CELL) {
    const cell = Math.floor(Math.min(best, 170));
    grid.classList.add('fit');
    grid.style.gridTemplateColumns = `repeat(${bestCols}, ${cell}px)`;
    grid.style.gridAutoRows = `${cell}px`;
    grid.style.setProperty('--cell', `${cell}px`);
  } else {
    const cols = Math.max(1, Math.floor((w + GAP) / (84 + GAP)));
    const cell = Math.floor((w - GAP * (cols - 1)) / cols);
    grid.classList.remove('fit');
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    grid.style.gridAutoRows = `${cell}px`;
    grid.style.setProperty('--cell', `${cell}px`);
  }
}

// ------------------------------------------------------------------ editor
const form = () => $<HTMLFormElement>('editor-form');
const field = <T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name: string) =>
  form().elements.namedItem(name) as T;

function showFieldsFor(kind: string): void {
  form()
    .querySelectorAll<HTMLElement>('[data-for]')
    .forEach((el) => (el.hidden = el.dataset.for !== kind));
}

function openEditor(i: number): void {
  editIndex = i;
  const b: DeckButton = buttons[i] ?? {
    id: rid(),
    label: '',
    icon: '⭐',
    color: '#6d5dfc',
    action: { kind: 'hotkey', keys: '' },
  };
  $('editor-title').textContent = i < 0 ? 'New button' : 'Edit button';
  $('editor-delete').hidden = i < 0;
  field<HTMLInputElement>('label').value = b.label;
  field<HTMLInputElement>('icon').value = b.icon;
  field<HTMLInputElement>('color').value = b.color ?? '#6d5dfc';
  field<HTMLSelectElement>('kind').value = b.action.kind;
  field<HTMLInputElement>('keys').value = b.action.kind === 'hotkey' ? b.action.keys : '';
  field<HTMLTextAreaElement>('text').value = b.action.kind === 'text' ? b.action.text : '';
  field<HTMLInputElement>('url').value = b.action.kind === 'url' ? b.action.url : '';
  field<HTMLInputElement>('target').value = b.action.kind === 'open' ? b.action.target : '';
  field<HTMLSelectElement>('media').value = b.action.kind === 'media' ? b.action.action : 'play';
  field<HTMLTextAreaElement>('steps').value = b.action.kind === 'macro' ? b.action.steps : '';
  field<HTMLInputElement>('service').value = b.action.kind === 'ha' ? b.action.service : '';
  field<HTMLInputElement>('entity').value = b.action.kind === 'ha' ? b.action.entity : '';
  showFieldsFor(b.action.kind);
  const dlg = $<HTMLDialogElement>('editor');
  dlg.returnValue = ''; // so closing with Esc / back gesture doesn't repeat the last action
  dlg.showModal();
}

function readEditor(): DeckButton {
  const kind = field<HTMLSelectElement>('kind').value as DeckAction['kind'];
  let action: DeckAction;
  switch (kind) {
    case 'hotkey':
      action = { kind, keys: field<HTMLInputElement>('keys').value.trim() };
      break;
    case 'text':
      action = { kind, text: field<HTMLTextAreaElement>('text').value };
      break;
    case 'url':
      action = { kind, url: field<HTMLInputElement>('url').value.trim() };
      break;
    case 'open':
      action = { kind, target: field<HTMLInputElement>('target').value.trim() };
      break;
    case 'macro':
      action = { kind, steps: field<HTMLTextAreaElement>('steps').value };
      break;
    case 'ha':
      action = {
        kind,
        service: field<HTMLInputElement>('service').value.trim(),
        entity: field<HTMLInputElement>('entity').value.trim(),
      };
      break;
    default:
      action = { kind: 'media', action: field<HTMLSelectElement>('media').value as MediaAction };
  }
  const prev = buttons[editIndex];
  return {
    id: prev?.id ?? rid(),
    label: field<HTMLInputElement>('label').value.trim(),
    icon: field<HTMLInputElement>('icon').value.trim(),
    color: field<HTMLInputElement>('color').value,
    action,
  };
}

function onEditorClose(): void {
  const dlg = $<HTMLDialogElement>('editor');
  const v = dlg.returnValue;
  const i = editIndex;
  if (v === 'save') {
    const b = readEditor();
    if (i < 0) buttons.push(b);
    else buttons[i] = b;
    save();
  } else if (v === 'delete' && i >= 0) {
    buttons.splice(i, 1);
    save();
  } else if ((v === 'left' || v === 'right') && i >= 0) {
    const j = v === 'left' ? i - 1 : i + 1;
    if (j >= 0 && j < buttons.length) {
      buttons[i] = readEditor();
      [buttons[i], buttons[j]] = [buttons[j], buttons[i]];
      save();
      openEditor(j); // keep editing the same button at its new spot
    }
  }
}

export function initDeck(c: Conn): void {
  conn = c;
  document.querySelectorAll<HTMLButtonElement>('[data-media]').forEach((b) => {
    b.onclick = () => {
      buzz();
      conn.send({ t: 'media', action: b.dataset.media as MediaAction });
    };
  });
  $('deck-edit').onclick = () => {
    editing = !editing;
    render();
  };
  $('deck-done').onclick = () => {
    editing = false;
    render();
  };
  new ResizeObserver(() => fit()).observe($('deck'));
  $('deck-add').onclick = () => openEditor(-1);
  $('deck-reset').onclick = () => {
    if (confirm('Replace all buttons with the default set?')) conn.send({ t: 'deck.reset' });
  };
  field<HTMLSelectElement>('kind').onchange = (e) => showFieldsFor((e.target as HTMLSelectElement).value);
  $<HTMLDialogElement>('editor').addEventListener('close', onEditorClose);
  render();
}
