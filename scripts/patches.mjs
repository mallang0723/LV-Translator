// Build-only anchors: pinned vendor files are never written.
export const UUID_PATCHES = ['note', 'custom'].map((prefix) => ({
  id: `uuid-${prefix}`,
  before: 'return `' + prefix + '-${crypto.randomUUID()}`;',
  after: 'return `' + prefix + '-${marinara.newId()}`;',
}));

export const LEGACY_UUID_PATCHES = [{
  id: 'uuid-legacy-note',
  before: UUID_PATCHES[0].before,
  after: 'return `note-${newId(host)}`;',
}];

export const KEPT_TAG_PATCHES = [{
  id: "collect-units-kept-card-resolution",
  before: [
    "    const names = keptTagNames();",
    "    // Display cards often retain the source name in a namespaced class, e.g.",
    "    // <scene_plan> becomes <details class=\"dem-card dem-scene-plan\">.",
    "    // Resolve that representation internally; the setting still accepts tags only.",
    "    const represented = new Map();",
    "    for (const node of [root, ...root.querySelectorAll(\"*\")]) {",
    "      for (const name of names) {",
    "        const alias = name.replace(/_/g, \"-\");",
    "        if (node.localName === name || [...node.classList].some((c) => c === alias || c.endsWith(`-${alias}`))) {",
    "          node.setAttribute(\"data-ptx-kept\", \"\");",
    "          represented.set(name, (represented.get(name) || 0) + 1);",
    "        }",
    "      }",
    "    }",
    "    const isKept = (node) => names.has(node.localName) || node.hasAttribute(\"data-ptx-kept\");",
    "    // Display regexes can replace the original tags with cards, reorder fields and",
    "    // insert labels. DOM tag matching alone cannot establish what may be sent.",
    "    const ranges = keptRanges(content, names);",
    "    const unresolved = ranges.some(([start]) => {",
    "      const name = /^<\\s*([a-z][\\w:-]*)/i.exec(content.slice(start))?.[1]?.toLowerCase();",
    "      const count = represented.get(name) || 0;",
    "      if (count) represented.set(name, count - 1);",
    "      return !count;",
    "    });",
    "    const sourceKey = (value) => normalizeForKey(String(value).replace(/<[^>]*>/g, \"\")).replace(/\\s/g, \"\");",
    "    const allowed = [];",
    "    const excluded = [];",
    "    let cursor = 0;",
    "    for (const [start, end] of ranges) {",
    "      allowed.push(sourceKey(content.slice(cursor, start)));",
    "      excluded.push(sourceKey(content.slice(start, end)));",
    "      cursor = end;",
    "    }",
    "    allowed.push(sourceKey(content.slice(cursor)));",
    "",
  ].join("\n"),
  after: String.raw`    const names = keptTagNames();
    const sourceKey = (value) => normalizeForKey(String(value).replace(/<[^>]*>/g, "")).replace(/\s/g, "");
    const elements = [...root.querySelectorAll("*")];
    const represented = new Map();
    const claimed = new Set();
    const aliasMatches = (token, alias) => {
      const words = alias.split("-");
      let at = 0;
      for (const word of token.split("-")) {
        if (word === words[at]) at++;
      }
      return at === words.length;
    };
    for (const node of [root, ...elements]) {
      for (const name of names) {
        const alias = name.replace(/_/g, "-");
        if (node.localName === name || [...node.classList].some((c) => aliasMatches(c, alias))) {
          node.setAttribute("data-ptx-kept", "");
          // Nested matching wrappers represent one card, not two source ranges.
          const cards = represented.get(name) || [];
          if (!cards.some((card) => card.contains(node))) cards.push(node);
          represented.set(name, cards);
          claimed.add(node);
        }
      }
    }
    const isKept = (node) => names.has(node.localName) || node.hasAttribute("data-ptx-kept");
    const ranges = keptRanges(content, names);
    const allowed = [];
    const excluded = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
      allowed.push(sourceKey(content.slice(cursor, start)));
      excluded.push(sourceKey(content.slice(start, end)));
      cursor = end;
    }
    allowed.push(sourceKey(content.slice(cursor)));
    const keyed = elements.map((node) => ({ node, key: sourceKey(node.textContent) }));
    const hasAllowedText = (node) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const key = sourceKey(walker.currentNode.textContent);
        if (key && allowed.some((part) => part.includes(key))) return true;
      }
      return false;
    };
    // Require 100% coverage: either the entire key, or every newline/tag-delimited
    // field in disjoint substrings (reordering/inserted labels are allowed).
    // Reordered matching needs >=12 key characters and >=4 per field; no fuzzy
    // percentage can declare a partly missing excluded block safe to translate.
    const covers = (key, innerKey, fields) => {
      if (key.includes(innerKey)) return true;
      if (innerKey.length < 12 || fields.some((field) => field.length < 4)) return false;
      let rest = key;
      for (const field of [...fields].sort((a, b) => b.length - a.length)) {
        const at = rest.indexOf(field);
        if (at < 0) return false;
        rest = rest.slice(0, at) + "\0".repeat(field.length) + rest.slice(at + field.length);
      }
      return true;
    };
    // First reserve named cards for every range so content matching cannot reuse
    // a card belonging to a later range. Unmatched ranges retain the safe fallback.
    const unmatched = ranges.filter(([start]) => {
      const name = /^<\s*([a-z][\w:-]*)/i.exec(content.slice(start))?.[1]?.toLowerCase();
      return !represented.get(name)?.shift();
    });
    let unresolved = false;
    for (const [start, end] of unmatched) {
      const inner = content.slice(start, end);
      const innerKey = sourceKey(inner);
      const fields = inner.replace(/<[^>]*>/g, "\n").split(/\r?\n/).map(sourceKey).filter(Boolean);
      const candidates = innerKey ? keyed.filter(({ node, key }) =>
        ![...claimed].some((card) => card.contains(node) || node.contains(card))
        && covers(key, innerKey, fields) && !hasAllowedText(node)) : [];
      // Prefer the deepest covering element. Separate equal-content candidates
      // are ambiguous: leave the original provenance fallback in force.
      const smallest = candidates.filter(({ node }) =>
        !candidates.some((other) => other.node !== node && node.contains(other.node)));
      if (smallest.length !== 1) { unresolved = true; continue; }
      const card = smallest[0].node;
      card.setAttribute("data-ptx-kept", "");
      claimed.add(card);
    }
`,
}];

export const ORIGINAL_PATCHES = [...UUID_PATCHES, ...KEPT_TAG_PATCHES];

export function applyAnchors(source, patches) {
  for (const { id, before, after } of patches) {
    if (source.split(before).length !== 2) throw new Error(`Expected exactly one anchor: ${id}`);
    source = source.replace(before, after);
  }
  return source;
}

export const patchOriginal = (source) => applyAnchors(source, ORIGINAL_PATCHES);
export const patchLegacyAssembly = (source) => "import { newId } from '../../uuid';\n" + applyAnchors(source, LEGACY_UUID_PATCHES);

export const originalUUIDPlugin = {
  name: 'original-uuid-compat',
  setup(build) {
    build.onLoad({ filter: /[/\\]tt-1\.8\.0[/\\]assembly\.ts$/ }, async ({ path }) => ({
      contents: patchLegacyAssembly(await Bun.file(path).text()),
      loader: 'ts',
    }));
    build.onLoad({ filter: /[/\\]tt-1\.10\.0[/\\]personal-extension[/\\]extension\.js$/ }, async ({ path }) => ({
      contents: `export default ${JSON.stringify(patchOriginal(await Bun.file(path).text()))};`,
      loader: 'js',
    }));
  },
};
