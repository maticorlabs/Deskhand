/** What a button or link probably does, judged by its words. English, German, French, Spanish, Italian, Portuguese, Dutch. */
const WORDS = {
  pay: ['pay', 'pay now', 'payment', 'buy', 'buy now', 'purchase', 'checkout', 'check out', 'place order', 'order now', 'complete order', 'donate',
    'subscribe', 'upgrade', 'transfer', 'bezahlen', 'zahlen', 'kaufen', 'jetzt kaufen', 'bestellen', 'zahlungspflichtig bestellen', 'zur kasse', 'spenden', 'überweisen',
    'payer', 'acheter', 'commander', 'pagar', 'comprar', 'realizar pedido', 'paga', 'acquista', 'ordina', 'finalizar compra', 'betalen', 'kopen', 'afrekenen'],
  delete: ['delete', 'remove', "don't save", 'do not save', 'nicht speichern', 'ne pas enregistrer', 'no guardar', 'non salvare', 'não salvar', 'niet opslaan', 'erase', 'discard', 'empty trash', 'clear all', 'destroy', 'deactivate', 'close account', 'löschen', 'entfernen', 'verwerfen',
    'supprimer', 'effacer', 'eliminar', 'borrar', 'elimina', 'cancella', 'excluir', 'apagar', 'verwijderen'],
  install: ['install', 'uninstall', 'update now', 'download', 'run', 'execute', 'installieren', 'deinstallieren', 'herunterladen', 'ausführen', 'installer', 'télécharger',
    'instalar', 'descargar', 'installa', 'scarica', 'baixar', 'installeren', 'downloaden'],
  publish: ['publish', 'post', 'post now', 'share', 'tweet', 'repost', 'comment', 'follow', 'connect', 'like', 'veröffentlichen', 'teilen', 'posten', 'kommentieren', 'folgen',
    'publier', 'partager', 'publicar', 'compartir', 'pubblica', 'condividi', 'compartilhar', 'publiceren', 'delen'],
  send: ['send', 'send now', 'reply', 'reply all', 'forward', 'send message', 'invite', 'senden', 'absenden', 'antworten', 'weiterleiten', 'einladen',
    'envoyer', 'répondre', 'enviar', 'responder', 'invia', 'rispondi', 'verzenden', 'versturen'],
  signin: ['sign in', 'log in', 'login', 'signin', 'anmelden', 'einloggen', 'se connecter', 'connexion', 'iniciar sesión', 'accedi', 'entrar', 'inloggen', 'aanmelden'],
  submit: ['submit', 'register', 'sign up', 'signup', 'create account', 'join', 'join now', 'apply', 'apply now', 'confirm', 'agree', 'accept', 'accept all', 'i agree', 'book', 'book now',
    'reserve', 'request', 'get started', 'approve', 'allow', 'authorize', 'grant', 'registrieren', 'konto erstellen', 'bestätigen', 'zustimmen', 'akzeptieren', 'annehmen',
    'buchen', 'reservieren', 'erlauben', 'bewerben', "s'inscrire", 'inscription', 'confirmer', 'accepter', 'réserver', 'registrarse', 'crear cuenta', 'confirmar', 'aceptar',
    'registrati', 'conferma', 'accetta', 'cadastrar', 'aceitar', 'registreren', 'bevestigen', 'accepteren'],
  system: ['restart', 'reboot', 'shut down', 'shutdown', 'reset', 'format', 'turn off', 'disable', 'enable', 'neu starten', 'neustart', 'herunterfahren', 'zurücksetzen',
    'deaktivieren', 'aktivieren', 'redémarrer', 'réinitialiser', 'reiniciar', 'restablecer', 'riavvia', 'ripristina', 'opnieuw opstarten'],
  change: ['log out', 'log off', 'logout', 'sign out', 'signout', 'unsubscribe', 'cancel subscription', 'cancel membership', 'cancel order', 'cancel booking', 'opt out', 'unfollow', 'revoke', 'move to trash',
    'move to bin', 'abmelden', 'ausloggen', 'abbestellen', 'kündigen', 'stornieren', 'widerrufen', 'in den papierkorb', 'se déconnecter', 'déconnexion', 'se désabonner', 'résilier', 'cerrar sesión',
    'cancelar suscripción', 'darse de baja', 'disconnetti', 'annulla iscrizione', 'terminar sessão', 'cancelar assinatura', 'uitloggen', 'afmelden', 'uitschrijven', 'opzeggen'],
};
const UNCLEAR = ['ok', 'okay', 'yes', 'continue', 'proceed', 'finish', 'done', 'go', 'save', 'save changes', 'ja', 'fortfahren', 'fertig', 'fertigstellen', 'speichern',
  'oui', 'continuer', 'terminer', 'enregistrer', 'sí', 'si', 'continuar', 'finalizar', 'guardar', 'continua', 'fine', 'salva', 'sim', 'salvar', 'doorgaan', 'opslaan'];
const HARMLESS = ['search', 'find', 'next', 'back', 'previous', 'close', 'cancel', 'no', 'menu', 'show more', 'show less', 'show', 'hide', 'more', 'less', 'details', 'expand', 'collapse',
  'filter', 'sort', 'refresh', 'reload', 'open', 'view', 'preview', 'help', 'home', 'copy', 'undo', 'redo', 'zoom in', 'zoom out', 'new', 'edit', 'select', 'select all', 'browse', 'reject all', 'decline',
  'skip', 'load more', 'read more', 'learn more', 'suchen', 'weiter', 'zurück', 'schließen', 'abbrechen', 'nein', 'mehr anzeigen', 'öffnen', 'ansicht', 'hilfe', 'neu', 'bearbeiten', 'alle ablehnen',
  'rechercher', 'suivant', 'précédent', 'retour', 'fermer', 'annuler', 'non', 'buscar', 'siguiente', 'anterior', 'cerrar', 'cancelar', 'cerca', 'avanti', 'indietro', 'chiudi', 'annulla', 'próximo', 'voltar', 'fechar',
  'zoeken', 'volgende', 'vorige', 'sluiten', 'annuleren', 'terug'];

const TITLES = {
  pay: 'Press a button that pays or orders?', delete: 'Press a button that deletes?', install: 'Press a button that installs or downloads?', publish: 'Press a button that publishes?',
  send: 'Press a button that sends?', signin: 'Press a sign-in button?', submit: 'Press a button that submits or agrees?', system: 'Press a button that changes the system?', change: 'Press this button?',
};

const normal = (label) => ` ${label.toLowerCase().normalize('NFC').replace(/&(?=\w)/g, '').replace(/[’`´]/g, "'").replace(/[^\p{L}\p{N}']+/gu, ' ').trim()} `;
const contains = (text, words) => words.some((word) => text.includes(` ${word} `));

/** The category of a label, or null when no word of consequence is in it. The most serious one wins. */
export function categoryOfLabel(label) {
  const text = normal(label);
  for (const [category, words] of Object.entries(WORDS)) if (contains(text, words)) return category;
  return null;
}

/**
 * Judges a click by the label. With `careful` (an AI chose the click) every button asks that is not known as harmless.
 * `plain` means a control that only moves around: a tab, a list entry, a menu or a normal link.
 */
export function judgeLabel(label, { careful = false, plain = false } = {}) {
  const text = normal(label);
  const ask = (category, reason) => ({ level: 'ask', category, title: TITLES[category], reason, permanent: category !== 'pay' });
  const category = categoryOfLabel(label);
  if (category) return ask(category, `The words on "${label.trim()}" suggest an effect.`);
  if (text.trim() === '') return ask('change', 'The control has no name, so its effect is unknown.');
  if (/\p{L}/u.test(text) && !/\p{Script=Latin}/u.test(text)) return ask('change', 'The words on the control cannot be judged.');
  if (plain) return { level: 'allow', category: 'change' };
  if (UNCLEAR.includes(text.trim())) return ask('change', `"${label.trim()}" can confirm something important.`);
  if (HARMLESS.includes(text.trim()) || /^ [\d.,+\-*/=() ]+ $/.test(text)) return { level: 'allow', category: 'change' };
  return careful ? ask('change', 'It is not certain what this button does.') : { level: 'allow', category: 'change' };
}
