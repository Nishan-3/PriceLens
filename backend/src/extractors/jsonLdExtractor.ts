import { parse, type DefaultTreeAdapterTypes } from "parse5";

function isJsonLdScript(node: DefaultTreeAdapterTypes.Element): boolean {
  return node.tagName === "script" &&
    node.attrs.some(({ name, value }) =>
      name === "type" && value.trim().toLowerCase() === "application/ld+json"
    );
}

export function extractJsonLd(html: string): unknown[] {
  const values: unknown[] = [];
  const stack: DefaultTreeAdapterTypes.Node[] = [parse(html)];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || !("childNodes" in node)) continue;

    if ("tagName" in node && isJsonLdScript(node)) {
      const text = node.childNodes
        .map(child => "value" in child ? child.value : "")
        .join("");

      try {
        const value: unknown = JSON.parse(text);
        values.push(value);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      continue;
    }

    // parse5 stores template children in a separate document fragment.
    const children = "content" in node ? node.content.childNodes : node.childNodes;
    // Push siblings in reverse so the first child is visited next.
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }

  return values;
}
