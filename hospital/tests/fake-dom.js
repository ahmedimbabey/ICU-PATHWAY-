// Just enough of the DOM to render a view under node:test and to press its buttons. No parsing, no layout.
class Node {
  constructor(tagName) {
    Object.assign(this, { tagName, children: [], attributes: {}, listeners: {}, dataset: {}, parent: null, className: '', own: '' });
    this.validity = { badInput: false };
    this.labels = [];
  }

  set textContent(text) { this.children = []; this.own = String(text); }
  get textContent() { return this.own + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
  get childElementCount() { return this.children.filter(c => c instanceof Node).length; }
  get value() {
    if (this.typed !== undefined) return this.typed;
    if (this.tagName === 'select') return this.find(n => n.tagName === 'option')[0]?.value ?? '';
    return this.attributes.value ?? '';
  }
  set value(v) { this.typed = String(v); }

  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  adopt(kids) { for (const k of kids) if (k instanceof Node) k.parent = this; return kids; }
  append(...kids) { this.children.push(...this.adopt(kids)); }
  prepend(...kids) { this.children.unshift(...this.adopt(kids)); }
  replaceChildren(...kids) { this.children = []; this.own = ''; this.append(...kids); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  scrollIntoView() {}
  focus() {}
  // Only the lookup showError and actionForm make.
  querySelector() { return this.children.find(c => c.tagName === 'p' && c.className === 'alert') ?? null; }

  // Every element below this one that `test` accepts.
  find(test) {
    return this.children.filter(c => c instanceof Node).flatMap(c => [...(test(c) ? [c] : []), ...c.find(test)]);
  }

  emit(type) { for (const fn of this.listeners[type] ?? []) fn({ preventDefault() {} }); }
}

export function installDom() {
  globalThis.document = {
    createElement: tag => new Node(tag),
    querySelectorAll: () => [],
    getElementById: () => null,
    createElementNS: (_, tag) => new Node(tag),
  };
  globalThis.window = { confirm: () => true };
}

export const root = () => new Node('main');
export const byTag = (node, tag) => node.find(n => n.tagName === tag);
export const buttons = node => byTag(node, 'button').map(b => b.attributes['aria-label'] ?? b.textContent);
export const press = (node, name) => {
  const found = byTag(node, 'button').find(b => (b.attributes['aria-label'] ?? b.textContent) === name);
  if (!found) throw new Error(`No button ${name}: ${buttons(node).join(', ')}`);
  found.emit('click');
};
export const formNamed = (node, label) => byTag(node, 'form').find(f => f.attributes['aria-label'] === label);
