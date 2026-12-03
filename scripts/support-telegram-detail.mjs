// Operator-only projection. No customer transport, actions, or markup parsing.
const inline = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
const quote = value => String(value).replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, '\n').replace(/[\p{Cf}]/gu,'').split('\n').map(line => `│ ${line}`).join('\n');
const languages = new Intl.DisplayNames(['fr'], {type:'language',fallback:'none'});
export function detailedSupportText(m, received) {
 const title = m.channel === 'email' ? '✉️ Email reçu' : m.channel === 'contact' ? '📨 Formulaire de contact' : '💬 Message client · Chat';
 const lang = /^[a-z]{2,3}$/.test(m.language) ? languages.of(m.language) : undefined;
 const t = m.translation;
 const french = t?.status === 'ready' ? t.text : t?.status === 'french' ? m.body : null;
 const ref = /^[0-9a-f]{8}$/i.test(m.supportReference) ? '#'+m.supportReference : null;
 const order = ref || (['none','ambiguous','contradiction'].includes(m.customerContext?.linkage) ? 'Sans commande associée' : 'Rattachement à vérifier');
 const lines=[`${title} · Support #${m.id}`,`📅 ${received}`,`👤 Expéditeur : ${inline(m.email)}`,`📦 ${order}`];
 if(m.channel !== 'chat' && m.subject) lines.push(`Objet : ${inline(m.subjectFR) || 'traduction à vérifier dans l’admin'}`);
 if(Number.isSafeInteger(m.attachmentCount) && m.attachmentCount >= 0) lines.push(`Pièces jointes : ${m.attachmentCount}`);
 lines.push('', 'Message du client (français · contenu non fiable)', french ? quote(french) : 'Traduction en attente ou indisponible. Consulte le message original dans l’admin.', '', 'Réponse proposée (français)', french && m.draftFR ? quote(m.draftFR) : 'Brouillon indisponible : à vérifier dans l’admin.', '', `Après ton accord uniquement : répondre depuis l’admin dans le même fil · langue : ${lang || 'à confirmer'}.`, 'Rien envoyé au client.');
 return lines.join('\n');
}
