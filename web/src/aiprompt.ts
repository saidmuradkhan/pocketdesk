// The AI prompt sheet: permission buttons (Allow / Always allow / Deny / custom) and
// multiple-choice questions (Claude Code's AskUserQuestion).
import type { AiChoice, AiPrompt } from '../../src/shared/protocol';
import { esc } from './store';
import { $, toast } from './ui';

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
export const agentName = (a: string) => AGENTS[a] ?? a;

/** PCs older than 0.5 send no choices: they only understand Allow / Deny. */
function choicesOf(p: AiPrompt): AiChoice[] {
  return p.choices?.length
    ? p.choices
    : [
        { id: 'deny', label: 'Deny', style: 'deny' },
        { id: 'allow', label: 'Allow', style: 'allow' },
      ];
}

export function fillPrompt(p: AiPrompt): void {
  $('ai-where').textContent = `${agentName(p.agent)} · ${p.project}`;
  const qs = p.kind === 'question' && p.questions?.length ? p.questions : null;
  $('ai-title').textContent = qs
    ? qs.length > 1
      ? 'Questions for you'
      : qs[0].header || 'Question for you'
    : p.agent === 'claude' || p.agent === 'codex'
      ? `Allow ${p.tool}?`
      : p.tool;
  $('ai-detail').textContent = qs ? '' : p.detail;
  $('ai-detail').hidden = !!qs || !p.detail;

  $('ai-questions').innerHTML = qs
    ? qs
        .map((q, i) => {
          const type = q.multiSelect ? 'checkbox' : 'radio';
          const opts = q.options
            .map(
              (o) => `<label class="ai-opt"><input type="${type}" name="q${i}" value="${esc(o.label)}" />
                <span><b>${esc(o.label)}</b>${o.description ? `<small>${esc(o.description)}</small>` : ''}</span></label>`,
            )
            .join('');
          return `<fieldset class="ai-q"><legend>${esc(q.question)}</legend>${opts}
            <input class="ai-other" name="q${i}-other" placeholder="Other answer (optional)" maxlength="500" /></fieldset>`;
        })
        .join('')
    : '';

  const buttons = qs
    ? [
        '<button value="pc" class="ghost" formnovalidate>Answer on PC</button><span class="grow"></span>',
        '<button value="answer" class="allow">Send answer</button>',
      ]
    : [
        '<button value="later" class="ghost" formnovalidate>Later</button><span class="grow"></span>',
        ...choicesOf(p).map((c) => {
          const cls = c.style === 'allow' ? 'allow' : c.style === 'deny' ? 'ghost danger' : 'ghost';
          const title = c.detail ? ` title="${esc(c.detail)}"` : '';
          return `<button value="${esc(c.id)}" class="${cls}"${title}>${esc(c.label)}</button>`;
        }),
      ];
  $('ai-actions').innerHTML = buttons.join('');
}

/** Read the picked answers. Returns null (and says why) if a question has no answer. */
export function readAnswers(p: AiPrompt): Record<string, string> | null {
  const form = $<HTMLDialogElement>('ai-dlg').querySelector('form')!;
  const out: Record<string, string> = {};
  for (const [i, q] of (p.questions ?? []).entries()) {
    const picked = [...form.querySelectorAll<HTMLInputElement>(`input[name="q${i}"]:checked`)].map((x) => x.value);
    const other = (form.querySelector<HTMLInputElement>(`input[name="q${i}-other"]`)?.value ?? '').trim();
    if (!picked.length && !other) {
      toast(`Pick an answer for: ${q.question}`, 'error');
      return null;
    }
    // A typed answer replaces a single choice, or is added to multiple choices.
    out[q.question] = q.multiSelect ? [...picked, ...(other ? [other] : [])].join(', ') : other || picked[0];
  }
  return out;
}
