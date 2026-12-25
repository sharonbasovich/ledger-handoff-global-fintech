'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

// Exercise the shipped inline script in a minimal DOM fixture, not a browser.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length, 1, 'this fixture expects one inline runtime script');

let document;
class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.value = '';
    this.className = '';
    this._text = '';
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  replaceChildren(...children) {
    this._text = '';
    this.children = children;
  }
  append(...children) { this.children.push(...children); }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  querySelector(selector) {
    assert.equal(selector, 'button', 'unsupported fixture selector');
    return this.children.find(child => child.tagName === 'BUTTON') ?? null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(type, listener) {
    assert.equal(this.listeners[type], undefined, 'unexpected duplicate listener');
    this.listeners[type] = listener;
  }
  emit(type) {
    assert.ok(this.listeners[type], 'missing ' + type + ' listener');
    this.listeners[type]({ preventDefault() {} });
  }
  click() { this.emit('click'); }
  focus() { document.activeElement = this; }
}
const ids = Object.fromEntries([
  'check', 'gate', 'reason', 'draft', 'custom-status', 'suggestion',
  'receipt', 'approval', 'reset', 'custom', 'custom-form', 'note',
  'classify', 'clear',
].map(id => [id, new Element(['receipt','approval','reset','clear'].includes(id) ? 'button' : 'div')]));
document = {
  activeElement: null,
  getElementById(id) {
    assert.ok(ids[id], 'unexpected fixture element: ' + id);
    return ids[id];
  },
  createElement(tag) { return new Element(tag); },
};
vm.runInContext(scripts[0][1], vm.createContext({ document }));

const text = name => ids[name].textContent;
const entries = () => ids.check.children.map(item => {
  assert.equal(item.children.length, 2);
  return {
    label: item.children[0].textContent,
    state: item.children[1].textContent,
    ariaLabel: item.children[1].attributes['aria-label'] ?? null,
    className: item.children[1].className,
  };
});
const snapshot = () => JSON.stringify({
  entries: entries(), gate: text('gate'), reason: text('reason'),
  draft: text('draft'), receiptPressed: ids.receipt.attributes['aria-pressed'],
  approvalPressed: ids.approval.attributes['aria-pressed'],
});
const assertHeld = (present, total) => {
  assert.equal(text('gate'), 'Held · ' + present + '/' + total + ' checks present');
  assert.match(text('draft'), /Status: Hold for evidence/);
  assert.match(text('draft'), /Not sent\. Not approved\.$/);
};
const assertReady = total => {
  assert.equal(text('gate'), 'Sample checklist complete · ' + total + '/' + total + ' marked. Authorization not verified.');
  assert.match(text('draft'), /Status: Ready for human review/);
  assert.match(text('draft'), /Not sent\. Not approved\.$/);
};
const noteCases = [
  ['', /Enter a fictional note/],
  ['invoice', /Not enough distinct evidence words/],
  ['invoice lists printing paper and tax', /^Suggestion: receipt · .*Verify it manually\.$/],
  ['club lead approved the expense', /^Suggestion: approval · .*Verify it manually\.$/],
  ['invoice lists paper but approval pending', /Negation or qualification/],
  ['invoice lists printing paper and tax; supervisor signed the spending approval', /Mixed evidence words/],
  ['unsigned invoice lists printing paper and tax', /Draft, repeated, or incomplete evidence/],
  ['invoice lists printing paper and tax maybe', /Negation or qualification/],
  ['I think invoice lists printing paper and tax', /Negation or qualification/],
  ['sample receipt attached but no approval', /Negation or qualification/],
  // Explicit hearsay or uncertainty is not reliable evidence, even for a tag suggestion.
  ['The invoice lists paper and tax, allegedly', /Negation or qualification/],
  ['Reportedly the club lead approved the expense', /Negation or qualification/],
  ['Purportedly the invoice lists printing paper and tax', /Negation or qualification/],
  ['Supposedly the club lead approved the expense', /Negation or qualification/],
  ['Apparently the invoice lists paper and tax', /Negation or qualification/],
  ['The club lead possibly approved the expense', /Negation or qualification/],
];
function checkNotes() {
  for (const [note, expected] of noteCases) {
    const before = snapshot();
    ids.note.value = note;
    ids.note.emit('input');
    assert.equal(text('suggestion'), '', 'editing a note clears the old suggestion');
    assert.equal(snapshot(), before, 'note input changed checklist, gate, reason or draft: ' + note);
    ids.classify.emit('submit');
    assert.match(text('suggestion'), expected, 'unexpected advisory outcome for: ' + note);
    assert.equal(snapshot(), before, 'note suggestion changed checklist, gate, reason or draft: ' + note);
  }
  const beforeFallback = snapshot();
  ids.clear.click();
  assert.equal(ids.note.value, '');
  assert.match(text('suggestion'), /verify sample evidence manually/);
  assert.equal(snapshot(), beforeFallback, 'manual fallback changed checklist, gate, reason or draft');
}
function add(name) {
  ids.custom.value = name;
  ids['custom-form'].emit('submit');
}
function control(label) {
  const row = ids.check.children.find(item => item.children[0].textContent === label);
  assert.ok(row, 'missing custom row: ' + label);
  return row.children[1];
}

assertHeld(0, 2);
assert.deepEqual(entries().map(e => e.label), ['Itemized receipt', 'Club lead approval']);
checkNotes();
for (const [name, expected] of [
  ['   ', /Enter a name/], [' ITEMIZED RECEIPT ', /already exists/],
]) {
  const before = snapshot();
  add(name);
  assert.match(text('custom-status'), expected);
  assert.equal(snapshot(), before, 'invalid custom item changed packet');
}
add('Budget code');
assertHeld(0, 3);
assert.equal(document.activeElement, control('Budget code'));
assert.match(text('custom-status'), /Requirement added: Budget code/);
const beforeDuplicate = snapshot();
add(' budget CODE ');
assert.match(text('custom-status'), /already exists/);
assert.equal(snapshot(), beforeDuplicate);
add('Purpose note'); add('Policy limit');
assertHeld(0, 5);
const beforeOverflow = snapshot();
add('Fourth extra');
assert.match(text('custom-status'), /Three additional checks are already present/);
assert.equal(snapshot(), beforeOverflow);

ids.receipt.click(); ids.approval.click();
assertHeld(2, 5);
let present = 2;
for (const label of ['Budget code','Purpose note','Policy limit']) {
  assert.equal(control(label).textContent, 'Mark sample checked');
  control(label).click();
  present++;
  if (present < 5) assertHeld(present, 5); else assertReady(5);
  assert.equal(control(label).textContent, 'Clear sample check');
  assert.equal(document.activeElement, control(label));
  assert.ok(text('draft').includes(label + ': Sample manual check recorded (not externally verified)'));
}
// All the same suggestions and manual fallback remain advisory in the ready state.
checkNotes();
control('Budget code').click();
assertHeld(4, 5);
assert.equal(control('Budget code').textContent, 'Mark sample checked');
assert.equal(document.activeElement, control('Budget code'));
assert.equal(text('reason'), 'Missing: Budget code.');
assert.match(text('draft'), /Budget code: not present/);
ids.note.value = 'invoice lists printing paper and tax';
ids.classify.emit('submit');
assertHeld(4, 5);
ids.reset.click();
assertHeld(0, 2);
assert.deepEqual(entries().map(e => e.label), ['Itemized receipt', 'Club lead approval']);
assert.equal(ids.note.value, '');
assert.equal(ids.custom.value, '');
assert.equal(text('suggestion'), '');
assert.equal(text('custom-status'), '');
assert.equal(ids.receipt.attributes['aria-pressed'], 'false');
assert.equal(ids.approval.attributes['aria-pressed'], 'false');
console.log('PASS: 32 fictional-note checks + manual fallbacks never change checklist/gate/reason/draft; custom validation, focus, readiness, withdrawal and reset. Minimal DOM fixture only.');
