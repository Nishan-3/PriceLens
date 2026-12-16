import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

export interface PracticeProduct {
  title: string | null;
  price: string | null;
  description: string | null;
  url: string | null;
  reviewCount: number | null;
}

function attr(node: Tree.Element, key: string) {
  return node.attrs.find(a => a.name === key)?.value.trim() || null;
}

function hasClass(node: Tree.Element, name: string) {
  return attr(node, "class")?.split(/\s+/).includes(name);
}

// Iterative depth-first traversal preserves page order even for deeply nested HTML.
function* walk(root: Tree.Node, skipNestedCards = false): Generator<Tree.Node> {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (skipNestedCards && node !== root && "tagName" in node && hasClass(node, "thumbnail")) {
      continue;
    }
    yield node;
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i];
        if (child) stack.push(child);
      }
    }
  }
}

function text(node: Tree.Element) {
  let value = "";
  for (const child of walk(node, true)) {
    if ("value" in child) value += child.value;
  }
  return value.replace(/\s+/g, " ").trim() || null;
}

function productUrl(href: string | null, base: string) {
  if (!href) return null;
  try {
    const url = new URL(href, base);
    return url.protocol === "https:" && url.origin === new URL(base).origin &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function extractPracticeProducts(html: string, base: string): PracticeProduct[] {
  const products: PracticeProduct[] = [];
  for (const card of walk(parse(html))) {
    if (!("tagName" in card) || !hasClass(card, "thumbnail")) continue;
    const item: PracticeProduct = {
      title: null, price: null, description: null, url: null, reviewCount: null,
    };
    for (const node of walk(card, true)) {
      if (!("tagName" in node)) continue;
      if (hasClass(node, "title")) {
        item.title = attr(node, "title") ?? text(node);
        item.url = productUrl(attr(node, "href"), base);
      }
      if (hasClass(node, "price")) item.price = text(node);
      if (hasClass(node, "description")) item.description = text(node);
      if (hasClass(node, "review-count") || attr(node, "itemprop") === "reviewCount") {
        const digits = text(node)?.match(/^(\d+)(?:\s+reviews?)?$/i)?.[1];
        if (digits && Number.isSafeInteger(Number(digits))) item.reviewCount = Number(digits);
      }
    }
    products.push(item);
  }
  return products;
}
