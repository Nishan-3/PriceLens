function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function findProducts(values: unknown[]): Record<string, unknown>[] {
  const products: Record<string, unknown>[] = [];
  const stack: unknown[] = [values];

  while (stack.length > 0) {
    const value = stack.pop();
    if (Array.isArray(value)) {
      // Push from right to left so the first item is visited next.
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push(value[i]);
      }
      continue;
    }

    if (!isRecord(value)) continue;

    const type = value["@type"];
    if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) {
      products.push(value);
    }

    if ("@graph" in value) stack.push(value["@graph"]);
  }

  return products;
}
