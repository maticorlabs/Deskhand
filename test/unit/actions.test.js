import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryOfLabel, judgeLabel } from '../../src/policy/actions.js';

test('words of consequence are recognised in several languages', () => {
  const cases = { 'Pay now': 'pay', 'Jetzt kaufen': 'pay', 'Delete account': 'delete', 'Löschen': 'delete', 'Create account': 'submit', "S'inscrire": 'submit',
    'Send ➤': 'send', 'E&xit and send': 'send', Post: 'publish', 'Sign in': 'signin', 'Enviar': 'send', 'I agree': 'submit', 'Subscribe & pay €5': 'pay', '  DELETE  ': 'delete', "Don't save": 'delete', 'Do&n’t Save': 'delete', 'Nicht speichern': 'delete' };
  for (const [label, category] of Object.entries(cases)) assert.equal(categoryOfLabel(label), category, label);
  for (const label of ['Compose', 'Sender name', 'Poster', 'Payload', 'Next']) assert.equal(categoryOfLabel(label), null, label);
});

test('leaving, ending and unsubscribing have consequences, also behind a normal link', () => {
  for (const label of ['Log out', 'Sign out', 'Unsubscribe', 'Cancel subscription', 'Abmelden', 'Se déconnecter', 'Cerrar sesión']) assert.equal(judgeLabel(label, { careful: true, plain: true }).level, 'ask', label);
  for (const label of ['Cancel', 'Cancelar', 'Outlook', 'Subscription details']) assert.equal(judgeLabel(label, { careful: true, plain: true }).level, 'allow', label);
});

test('payments can never be allowed permanently', () => {
  assert.equal(judgeLabel('Buy now').permanent, false);
  assert.equal(judgeLabel('Send').permanent, true);
});

test('unknown buttons ask when an AI chose them, unclear ones always', () => {
  assert.equal(judgeLabel('Frobnicate').level, 'allow');
  assert.equal(judgeLabel('Frobnicate', { careful: true }).level, 'ask');
  assert.equal(judgeLabel('Search', { careful: true }).level, 'allow');
  assert.equal(judgeLabel('7', { careful: true }).level, 'allow');
  for (const label of ['OK', 'Yes', '', '   ', '✓', 'Отправить', '提交']) assert.equal(judgeLabel(label).level, 'ask', label);
  assert.equal(judgeLabel('Overview', { careful: true, plain: true }).level, 'allow');
  assert.equal(judgeLabel('Delete all', { careful: true, plain: true }).level, 'ask');
});
