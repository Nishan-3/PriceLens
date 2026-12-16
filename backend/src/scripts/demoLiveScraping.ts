import { fetchHtml, HttpClientError, PRACTICE_URL } from "../ingestion/httpClient.js";
import { extractPracticeProducts } from "../extractors/practiceExtractor.js";

const start = performance.now();
try {
  const html = await fetchHtml(PRACTICE_URL);
  console.log(`Request duration: ${Math.round(performance.now() - start)} ms`);
  const products = extractPracticeProducts(html, PRACTICE_URL);
  console.log(`Products: ${products.length}`);
  console.table(products);
  if (!products.length) {
    console.warn("No product cards found. Check the page structure.");
  }
} catch (error) {
  console.error(`Elapsed: ${Math.round(performance.now() - start)} ms`);
  if (error instanceof HttpClientError) {
    console.error(error.code, error.message);
    if (error.retryAfter) console.error("Retry-After (seconds or HTTP date):", error.retryAfter);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
