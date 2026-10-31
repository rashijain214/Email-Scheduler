import { Client } from "@elastic/elasticsearch";
import { config } from "./config";

const indexName = "emails";
const client = process.env.ELASTICSEARCH_URL
  ? new Client({ node: process.env.ELASTICSEARCH_URL, requestTimeout: 5000, maxRetries: 0 })
  : undefined;

const mapping = {
  properties: {
    id: { type: "keyword" },
    user_id: { type: "keyword" },
    recipient: { type: "text", fields: { keyword: { type: "keyword" } } },
    sender: { type: "keyword" },
    subject: { type: "text" },
    body: { type: "text" },
    status: { type: "keyword" },
    scheduled_at: { type: "date" },
    sent_at: { type: "date" },
    created_at: { type: "date" },
  },
} as const;

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function withRetry<T>(operation: () => Promise<T>, operationName: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= config.elasticsearchRetryCount; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt === config.elasticsearchRetryCount) break;
      await wait(config.elasticsearchRetryDelayMs * 2 ** attempt);
    }
  }
  throw new Error(`${operationName} failed after ${config.elasticsearchRetryCount + 1} attempts: ${lastError instanceof Error ? lastError.message : "unknown Elasticsearch error"}`);
}

export async function ensureSearchIndex() {
  if (!client) return false;
  try {
    const exists = await withRetry(() => client.indices.exists({ index: indexName }), "Elasticsearch index check");
    if (!exists) {
      await withRetry(
        () => client.indices.create({ index: indexName, mappings: mapping }),
        "Elasticsearch index creation"
      );
    }
    return true;
  } catch (error) {
    console.error("Elasticsearch is unavailable; search indexing will retry per operation", error);
    return false;
  }
}

export async function indexEmail(email: Record<string, unknown>) {
  if (!client) return false;
  try {
    await withRetry(
      () => client.index({ index: indexName, id: String(email.id), document: email, refresh: "wait_for" }),
      `Indexing email ${String(email.id)}`
    );
    return true;
  } catch (error) {
    console.error(`Elasticsearch indexing failed for email ${String(email.id)}`, error);
    return false;
  }
}

export async function searchEmails(userId: string, query: string) {
  if (!client) return [];
  try {
    const textQuery = query.trim();
    const result = await withRetry(
      () => client.search({
        index: indexName,
        size: 100,
        query: {
          bool: {
            filter: [{ term: { user_id: userId } }],
            ...(textQuery ? { must: [{ multi_match: { query: textQuery, fields: ["recipient", "subject", "body"] } }] } : { must: [{ match_all: {} }] }),
          },
        },
        sort: [{ created_at: "desc" }],
      }),
      "Elasticsearch search"
    );
    return result.hits.hits.map((hit) => hit._source);
  } catch (error) {
    console.error("Elasticsearch search failed", error);
    return [];
  }
}
