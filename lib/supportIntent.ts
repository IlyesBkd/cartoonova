import type { ParsedMail } from 'mailparser';

// Never use the forwarded history as an instruction, nor fetch its links.
export function replyText(mail: ParsedMail): string | null {
  if (!mail.inReplyTo || mail.from?.value.length !== 1 || mail.attachments?.length || !mail.text) return null;
  const lines = mail.text.split(/\r?\n/);
  const quoted = lines.findIndex(line => /^\s*>/.test(line));
  if (quoted < 1 || lines.slice(quoted).some(line => !/^\s*(?:>|$)/.test(line))) return null;
  const text = lines.slice(0, quoted).join('\n').trim()
    .replace(/(?:^|\n)(?:Le |On |Am |El |Il |Op ).{1,350}(?:a écrit|wrote|schrieb|escribió|ha scritto|schreef)\s*:\s*$/iu,'').trim();
  return !text || text.length > 700 || /https?:|www\.|@|forwarded|----|[<>]|\bMEDIA:|#\w+/iu.test(text) ? null : text;
}
