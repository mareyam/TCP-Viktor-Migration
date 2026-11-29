import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Apify actor memo23/uspto-trademark-scraper (id I8OU0bg6CIVnxTz9G).
 * Input schema confirmed via https://api.apify.com/v2/acts/I8OU0bg6CIVnxTz9G/builds/default
 * on 2026-11-29 — do not change these field names without re-checking that schema.
 */
const ACTOR_ID = "I8OU0bg6CIVnxTz9G";
const VALID_OPERATIONS = ["search", "owner-search", "goods-services-search", "serial-lookup"] as const;
type Operation = (typeof VALID_OPERATIONS)[number];

type ApifyRunInput = {
  operation: Operation;
  searchTerms?: string[];
  serialNumbers?: string[];
  exactMatch?: boolean;
  liveDead?: "all" | "live" | "dead";
  internationalClasses?: string[];
  maxItems?: number;
};

export async function POST(request: Request) {
  const token = process.env.APIFY_API_TOKEN;
  if (!token) {
    return NextResponse.json(
      { error: "not_configured", detail: "APIFY_API_TOKEN is not set." },
      { status: 503 },
    );
  }

  const body = await request.json().catch(() => null);
  const operation = (body as { operation?: unknown })?.operation;
  if (typeof operation !== "string" || !VALID_OPERATIONS.includes(operation as Operation)) {
    return NextResponse.json(
      { error: "invalid_input", detail: `operation must be one of ${VALID_OPERATIONS.join(", ")}` },
      { status: 400 },
    );
  }

  const searchTerms = (body as { searchTerms?: unknown })?.searchTerms;
  const serialNumbers = (body as { serialNumbers?: unknown })?.serialNumbers;
  const exactMatch = (body as { exactMatch?: unknown })?.exactMatch;
  const liveDead = (body as { liveDead?: unknown })?.liveDead;
  const internationalClasses = (body as { internationalClasses?: unknown })?.internationalClasses;
  const maxItems = (body as { maxItems?: unknown })?.maxItems;

  if (operation === "serial-lookup") {
    if (!Array.isArray(serialNumbers) || serialNumbers.length === 0) {
      return NextResponse.json(
        { error: "invalid_input", detail: "serialNumbers is required for serial-lookup." },
        { status: 400 },
      );
    }
  } else if (!Array.isArray(searchTerms) || searchTerms.length === 0) {
    return NextResponse.json(
      { error: "invalid_input", detail: "searchTerms is required for this operation." },
      { status: 400 },
    );
  }

  const input: ApifyRunInput = { operation: operation as Operation };
  if (Array.isArray(searchTerms)) input.searchTerms = searchTerms.filter((t) => typeof t === "string");
  if (Array.isArray(serialNumbers)) input.serialNumbers = serialNumbers.filter((t) => typeof t === "string");
  if (typeof exactMatch === "boolean") input.exactMatch = exactMatch;
  if (liveDead === "all" || liveDead === "live" || liveDead === "dead") input.liveDead = liveDead;
  if (Array.isArray(internationalClasses)) {
    input.internationalClasses = internationalClasses.filter((t) => typeof t === "string");
  }
  if (typeof maxItems === "number" && maxItems > 0) input.maxItems = Math.min(maxItems, 1000);
  else input.maxItems = 100;

  const url = `https://api.apify.com/v2/acts/${ACTOR_ID}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch {
    return NextResponse.json({ error: "provider_error", detail: "Could not reach Apify." }, { status: 503 });
  }

  const text = await response.text();
  if (!response.ok) {
    return NextResponse.json(
      { error: "provider_error", detail: text.slice(0, 2000) },
      { status: response.status === 404 ? 404 : 503 },
    );
  }

  let items: unknown;
  try {
    items = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "provider_error", detail: "Apify returned a non-JSON body." }, { status: 503 });
  }

  if (!Array.isArray(items)) {
    return NextResponse.json({ error: "provider_error", detail: "Apify dataset was not an array." }, { status: 503 });
  }

  return NextResponse.json({ records: items });
}
