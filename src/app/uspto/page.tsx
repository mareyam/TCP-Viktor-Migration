"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileSearch,
  ImageOff,
  Loader2,
  RotateCw,
  Search,
  SearchX,
  X,
  XCircle,
} from "lucide-react";

/**
 * Shape of each dataset row from the Apify actor memo23/uspto-trademark-scraper
 * (id I8OU0bg6CIVnxTz9G). Confirmed against the actor's build input/output docs
 * on 2026-11-29 (https://api.apify.com/v2/acts/I8OU0bg6CIVnxTz9G/builds/default).
 * `status` is the actor's own raw LIVE/DEAD value — never treat it as
 * Registered/Abandoned; derive that separately from the date/number fields.
 */
type ApifyTrademarkRecord = {
  serialNumber: string | null;
  wordmark: string | null;
  pseudoMark: string | null;
  status: string | null; // raw "LIVE" | "DEAD" from the actor
  alive: boolean | null;
  markType: string[] | null;
  registrationNumber: string | null;
  registrationType: string[] | null;
  filedDate: string | null;
  registrationDate: string | null;
  abandonDate: string | null;
  cancelDate: string | null;
  owners: string[] | null;
  ownerType: string | null;
  goodsAndServices: string[] | null;
  internationalClasses: string[] | null;
  usClasses: string[] | null;
  coordinatedClasses: string[] | null;
  markDescription: string[] | null;
  designCodes: string[] | null;
  drawingCode: number | null;
  disclaimer: string | null;
  translation: string | null;
  currentBasis: string[] | null;
  attorney: string | null;
  markImageUrl: string | null;
  tsdrUrl: string | null;
  relevanceScore: number | null;
};

type ApifySearchResponse = { records: ApifyTrademarkRecord[] } | { error: string; detail?: string };

/**
 * Derived lifecycle bucket — NOT the actor's raw LIVE/DEAD status. Built only
 * from registrationNumber/abandonDate/cancelDate/filedDate per the explicit
 * instruction not to auto-map LIVE→Registered or DEAD→Abandoned.
 */
type DerivedStatus = "Registered" | "Pending" | "Abandoned" | "Cancelled" | "Unknown";

function deriveStatus(r: ApifyTrademarkRecord): DerivedStatus {
  // Cancellation/abandonment override a registration number: a mark can be
  // registered and later cancelled or abandoned, and that later event is
  // the current status (confirmed against TSDR's own "DEAD/REGISTRATION/
  // Cancelled" wording, e.g. serial 76234539 — registered 2004, cancelled
  // 2010 for failing to file a Section 8 declaration).
  if (r.cancelDate) return "Cancelled";
  if (r.abandonDate) return "Abandoned";
  if (r.registrationNumber) return "Registered";
  if (r.filedDate) return "Pending";
  return "Unknown";
}

type MatchKind = "exact" | "similar";

function matchKind(record: ApifyTrademarkRecord, query: string): MatchKind {
  const q = query.trim().toLowerCase();
  const wm = (record.wordmark ?? "").trim().toLowerCase();
  return q && wm === q ? "exact" : "similar";
}

type ApifyFilterKey = "all" | "live" | "dead" | "registered" | "pending" | "exact" | "similar";

const FILTERS: { key: ApifyFilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "live", label: "Live" },
  { key: "dead", label: "Dead" },
  { key: "registered", label: "Registered" },
  { key: "pending", label: "Pending" },
  { key: "exact", label: "Exact Matches" },
  { key: "similar", label: "Similar Matches" },
];

function matchesFilter(r: ApifyTrademarkRecord, filter: ApifyFilterKey, query: string): boolean {
  switch (filter) {
    case "live":
      return r.status === "LIVE";
    case "dead":
      return r.status === "DEAD";
    case "registered":
      return deriveStatus(r) === "Registered";
    case "pending":
      return deriveStatus(r) === "Pending";
    case "exact":
      return matchKind(r, query) === "exact";
    case "similar":
      return matchKind(r, query) === "similar";
    default:
      return true;
  }
}

type SortKey = "relevance_desc" | "relevance_asc" | "filing_newest" | "filing_oldest";

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "relevance_desc", label: "Highest relevance" },
  { key: "relevance_asc", label: "Lowest relevance" },
  { key: "filing_newest", label: "Newest filing date" },
  { key: "filing_oldest", label: "Oldest filing date" },
];

function sortRecords(records: ApifyTrademarkRecord[], sortKey: SortKey): ApifyTrademarkRecord[] {
  const withIndex = records.map((r, i) => ({ r, i }));
  withIndex.sort((a, b) => {
    if (sortKey === "relevance_desc" || sortKey === "relevance_asc") {
      const av = a.r.relevanceScore;
      const bv = b.r.relevanceScore;
      if (av === null && bv === null) return a.i - b.i;
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortKey === "relevance_desc" ? bv - av : av - bv;
    }
    const ad = a.r.filedDate;
    const bd = b.r.filedDate;
    if (ad === null && bd === null) return a.i - b.i;
    if (ad === null) return 1;
    if (bd === null) return -1;
    return sortKey === "filing_newest" ? bd.localeCompare(ad) : ad.localeCompare(bd);
  });
  return withIndex.map((x) => x.r);
}

export default function USPTOPage() {
  const [apifyQuery, setApifyQuery] = useState("");
  const [apifyLoading, setApifyLoading] = useState(false);
  const [apifyError, setApifyError] = useState<string | null>(null);
  const [apifyRecords, setApifyRecords] = useState<ApifyTrademarkRecord[] | null>(null);
  const [apifySearchedQuery, setApifySearchedQuery] = useState("");
  const [apifyFilter, setApifyFilter] = useState<ApifyFilterKey>("all");
  const [sortKey, setSortKey] = useState<SortKey>("relevance_desc");
  const [recentQueries, setRecentQueries] = useState<string[]>([]);
  const [activeRecord, setActiveRecord] = useState<ApifyTrademarkRecord | null>(null);
  const [page, setPage] = useState(1);
  const PER_PAGE = 10;

  async function runSearch(query: string) {
    if (!query.trim()) return;
    const trimmed = query.trim();
    setApifyLoading(true);
    setApifyError(null);
    setApifyRecords(null);
    setApifyFilter("all");
    setApifySearchedQuery(trimmed);
    setPage(1);
    try {
      const res = await fetch("/api/uspto/apify-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "search", searchTerms: [trimmed], exactMatch: true, maxItems: 5 }),
      });
      const body = (await res.json()) as ApifySearchResponse;
      if ("error" in body) {
        setApifyError(body.detail ?? body.error);
      } else {
        setApifyRecords(body.records);
        setRecentQueries((prev) => [trimmed, ...prev.filter((q) => q.toLowerCase() !== trimmed.toLowerCase())].slice(0, 6));
      }
    } catch {
      setApifyError("network_error");
    } finally {
      setApifyLoading(false);
    }
  }

  function onApifySearch(e: React.FormEvent) {
    e.preventDefault();
    runSearch(apifyQuery);
  }

  const apifyLiveCount = apifyRecords?.filter((r) => r.status === "LIVE").length ?? 0;
  const apifyDeadCount = apifyRecords?.filter((r) => r.status === "DEAD").length ?? 0;

  const filterCounts = useMemo(() => {
    const counts: Record<ApifyFilterKey, number> = {
      all: 0,
      live: 0,
      dead: 0,
      registered: 0,
      pending: 0,
      exact: 0,
      similar: 0,
    };
    if (!apifyRecords) return counts;
    for (const r of apifyRecords) {
      for (const f of FILTERS) {
        if (matchesFilter(r, f.key, apifySearchedQuery)) counts[f.key] += 1;
      }
    }
    return counts;
  }, [apifyRecords, apifySearchedQuery]);

  const apifyFilteredRecords = useMemo(() => {
    if (!apifyRecords) return [];
    return apifyRecords.filter((r) => matchesFilter(r, apifyFilter, apifySearchedQuery));
  }, [apifyRecords, apifyFilter, apifySearchedQuery]);

  const apifySortedRecords = useMemo(
    () => sortRecords(apifyFilteredRecords, sortKey),
    [apifyFilteredRecords, sortKey],
  );

  const pageCount = Math.max(1, Math.ceil(apifySortedRecords.length / PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pageRecords = apifySortedRecords.slice((currentPage - 1) * PER_PAGE, currentPage * PER_PAGE);

  function setFilter(key: ApifyFilterKey) {
    setApifyFilter(key);
    setPage(1);
  }

  function setSort(key: SortKey) {
    setSortKey(key);
    setPage(1);
  }

  return (
    <main className="min-h-screen bg-white">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        {/* Header / search */}
        <header className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-brand-dark sm:text-3xl" style={{ fontFamily: "var(--font-heading), ui-sans-serif, system-ui, sans-serif" }}>
            Trademark Research
          </h1>
          <p className="mt-1 text-sm text-slate-500 sm:text-base">
            Search and investigate existing USPTO trademarks.
          </p>

          <form onSubmit={onApifySearch} className="mt-6 flex flex-col gap-3 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
              <input
                value={apifyQuery}
                onChange={(e) => setApifyQuery(e.target.value)}
                placeholder="Search by wordmark, e.g. BRIGHT SPARK"
                className="w-full rounded-xl border border-slate-200 bg-white py-3.5 pl-12 pr-4 text-base text-brand-dark placeholder:text-slate-400 shadow-sm outline-none transition focus:border-brand-primary focus:ring-2 focus:ring-brand-primary/20"
              />
            </div>
            <button
              type="submit"
              disabled={apifyLoading || !apifyQuery.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand-primary px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-50"
            >
              {apifyLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              {apifyLoading ? "Searching…" : "Search"}
            </button>
          </form>

          {recentQueries.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-400">Recent:</span>
              {recentQueries.map((q) => (
                <button
                  key={q}
                  onClick={() => {
                    setApifyQuery(q);
                    runSearch(q);
                  }}
                  className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-brand-primary/40 hover:bg-brand-primary/5 hover:text-brand-primary"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
        </header>

        {apifyLoading && <SkeletonResults />}

        {apifyError && <ErrorState message={apifyError} onRetry={() => runSearch(apifySearchedQuery || apifyQuery)} />}

        {!apifyLoading && apifyRecords && apifyRecords.length === 0 && !apifyError && (
          <EmptyState query={apifySearchedQuery} />
        )}

        {!apifyLoading && apifyRecords && apifyRecords.length > 0 && (
          <div>
            {/* Statistics cards */}
            <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatCard
                label="Total trademarks"
                value={apifyRecords.length}
                icon={FileSearch}
                tint="bg-brand-primary/10 text-brand-primary"
              />
              <StatCard
                label="Live trademarks"
                value={apifyLiveCount}
                icon={CheckCircle2}
                tint="bg-emerald-50 text-emerald-600"
              />
              <StatCard
                label="Dead trademarks"
                value={apifyDeadCount}
                icon={XCircle}
                tint="bg-red-50 text-red-600"
              />
            </div>

            {/* Filters + sort */}
            <div className="mb-6 flex flex-col gap-3 border-b border-slate-100 pb-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-1.5">
                {FILTERS.map((f) => (
                  <button
                    key={f.key}
                    onClick={() => setFilter(f.key)}
                    className={
                      "rounded-lg px-3 py-1.5 text-sm font-medium transition " +
                      (apifyFilter === f.key
                        ? "bg-brand-primary text-white shadow-sm"
                        : "text-slate-600 hover:bg-slate-100")
                    }
                  >
                    {f.label}
                    <span
                      className={
                        "ml-1.5 text-xs " + (apifyFilter === f.key ? "text-white/70" : "text-slate-400")
                      }
                    >
                      {filterCounts[f.key]}
                    </span>
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-500">
                Sort
                <select
                  value={sortKey}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-brand-dark outline-none transition focus:border-brand-primary focus:ring-2 focus:ring-brand-primary/20"
                >
                  {SORT_OPTIONS.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <p className="mb-4 text-sm text-slate-500">
              Showing{" "}
              <span className="font-medium text-brand-dark">
                {apifySortedRecords.length === 0 ? 0 : (currentPage - 1) * PER_PAGE + 1}–
                {Math.min(currentPage * PER_PAGE, apifySortedRecords.length)}
              </span>{" "}
              of {apifySortedRecords.length} result{apifySortedRecords.length === 1 ? "" : "s"} (
              {apifyRecords.length} total). Nothing is removed for having a low relevance score — use the
              filters above to narrow the view.
            </p>

            {apifySortedRecords.length === 0 ? (
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-8 text-center text-sm text-slate-500">
                No records match this filter.
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3">
                  {pageRecords.map((r, i) => (
                    <TrademarkCard
                      key={r.serialNumber ?? `row-${i}`}
                      record={r}
                      query={apifySearchedQuery}
                      onViewDetails={() => setActiveRecord(r)}
                    />
                  ))}
                </div>

                {pageCount > 1 && (
                  <div className="mt-6 flex items-center justify-between gap-3">
                    <button
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage <= 1}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      Previous
                    </button>
                    <span className="text-sm text-slate-500">
                      Page <span className="font-medium text-brand-dark">{currentPage}</span> of {pageCount}
                    </span>
                    <button
                      onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                      disabled={currentPage >= pageCount}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {activeRecord && <DetailsModal record={activeRecord} query={apifySearchedQuery} onClose={() => setActiveRecord(null)} />}
    </main>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  tint,
}: {
  label: string;
  value: number;
  icon: typeof FileSearch;
  tint: string;
}) {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
      <div className={"flex h-11 w-11 shrink-0 items-center justify-center rounded-lg " + tint}>
        <Icon className="h-5 w-5" />
      </div>
      <div>
        <div className="text-2xl font-semibold text-brand-dark">{value}</div>
        <div className="text-xs font-medium text-slate-500">{label}</div>
      </div>
    </div>
  );
}

function SkeletonResults() {
  return (
    <div>
      <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[72px] animate-pulse rounded-xl border border-slate-100 bg-slate-50" />
        ))}
      </div>
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex animate-pulse gap-4 rounded-xl border border-slate-100 bg-white p-4">
            <div className="h-14 w-14 shrink-0 rounded-lg bg-slate-100" />
            <div className="flex-1 space-y-2.5 py-1">
              <div className="h-4 w-40 rounded bg-slate-100" />
              <div className="h-3 w-56 rounded bg-slate-100" />
              <div className="h-3 w-32 rounded bg-slate-100" />
            </div>
            <div className="h-14 w-24 shrink-0 rounded bg-slate-100" />
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState({ query }: { query: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-slate-100 bg-slate-50 px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
        <SearchX className="h-6 w-6" />
      </div>
      <p className="text-sm font-medium text-brand-dark">No trademarks found for &quot;{query}&quot;</p>
      <p className="mt-1 text-sm text-slate-500">Try a different wordmark or a broader search term.</p>
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-100 bg-red-50 px-6 py-10 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-full bg-red-100 text-red-600">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <div>
        <p className="text-sm font-medium text-red-700">Something went wrong</p>
        <p className="mt-1 text-sm text-red-600/80">{message}</p>
      </div>
      <button
        onClick={onRetry}
        className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-700 transition hover:bg-red-50"
      >
        <RotateCw className="h-3.5 w-3.5" />
        Retry
      </button>
    </div>
  );
}

function rawStatusBadgeClasses(status: string | null): string {
  if (status === "LIVE") return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  if (status === "DEAD") return "bg-red-50 text-red-700 ring-red-600/20";
  return "bg-slate-100 text-slate-600 ring-slate-500/20";
}

function derivedStatusBadgeClasses(status: DerivedStatus): string {
  switch (status) {
    case "Registered":
      return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
    case "Pending":
      return "bg-blue-50 text-blue-700 ring-blue-600/20";
    case "Abandoned":
      return "bg-amber-50 text-amber-700 ring-amber-600/20";
    case "Cancelled":
      return "bg-red-50 text-red-700 ring-red-600/20";
    default:
      return "bg-slate-100 text-slate-600 ring-slate-500/20";
  }
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span
      className={"inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset " + className}
    >
      {children}
    </span>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      title="Copy to clipboard"
      className="inline-flex items-center justify-center rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-brand-primary focus:outline-none focus:ring-2 focus:ring-brand-primary/30"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function MarkThumb({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-300">
        <ImageOff className="h-5 w-5" />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      width={64}
      height={64}
      className="h-16 w-16 shrink-0 rounded-lg border border-slate-200 object-contain p-1"
      onError={() => setFailed(true)}
    />
  );
}

function TrademarkCard({
  record: r,
  query,
  onViewDetails,
}: {
  record: ApifyTrademarkRecord;
  query: string;
  onViewDetails: () => void;
}) {
  const derived = deriveStatus(r);
  const match = matchKind(r, query);

  return (
    <div className="group rounded-xl border border-slate-100 bg-white p-4 shadow-sm transition hover:border-brand-primary/30 hover:shadow-md sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <MarkThumb src={r.markImageUrl} alt={r.wordmark ?? "Trademark image"} />

        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-brand-dark">{r.wordmark ?? "(no wordmark)"}</h3>
            <Badge className={match === "exact" ? "bg-brand-accent/10 text-brand-accent ring-brand-accent/20" : "bg-slate-100 text-slate-600 ring-slate-500/20"}>
              {match === "exact" ? "Exact Match" : "Similar Match"}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {r.owners && r.owners.length ? r.owners.join(", ") : "Owner not available"}
          </p>
          <p className="mt-1 text-xs font-medium text-slate-400">
            {r.internationalClasses && r.internationalClasses.length
              ? r.internationalClasses.join(" · ")
              : "No class data"}
          </p>
          {r.goodsAndServices && r.goodsAndServices.length > 0 && (
            <p
              className="mt-2 text-sm text-slate-600"
              style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}
            >
              {r.goodsAndServices.join(" ")}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end sm:text-right">
          <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
            <Badge className={rawStatusBadgeClasses(r.status)}>{r.status ?? "UNKNOWN"}</Badge>
            <Badge className={derivedStatusBadgeClasses(derived)}>{derived}</Badge>
          </div>
          <p className="text-xs text-slate-400">Filed {r.filedDate ?? "—"}</p>
          <button
            onClick={onViewDetails}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-primary px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-dark"
          >
            View Details
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1">
          Serial <span className="font-mono text-slate-600">{r.serialNumber ?? "—"}</span>
          {r.serialNumber && <CopyButton value={r.serialNumber} />}
        </span>
        {r.registrationNumber && (
          <span className="inline-flex items-center gap-1">
            Reg. <span className="font-mono text-slate-600">{r.registrationNumber}</span>
            <CopyButton value={r.registrationNumber} />
          </span>
        )}
      </div>
    </div>
  );
}

function fmt(value: string | null | undefined): string {
  return value ? value : "Not available";
}

function fmtList(values: string[] | null | undefined, sep = ", "): string {
  return values && values.length ? values.join(sep) : "Not available";
}

function ModalSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-slate-100 py-5 last:border-b-0">
      <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</h4>
      {children}
    </section>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className="mt-0.5 text-sm text-brand-dark">{value}</dd>
    </div>
  );
}

function DetailsModal({
  record: r,
  query,
  onClose,
}: {
  record: ApifyTrademarkRecord;
  query: string;
  onClose: () => void;
}) {
  const derived = deriveStatus(r);
  const match = matchKind(r, query);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-brand-dark/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-5">
          <div className="flex items-center gap-3">
            <MarkThumb src={r.markImageUrl} alt={r.wordmark ?? "Trademark image"} />
            <div>
              <h2 className="text-lg font-semibold text-brand-dark">{r.wordmark ?? "(no wordmark)"}</h2>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <Badge className={rawStatusBadgeClasses(r.status)}>{r.status ?? "UNKNOWN"}</Badge>
                <Badge className={derivedStatusBadgeClasses(derived)}>{derived}</Badge>
                <Badge className={match === "exact" ? "bg-brand-accent/10 text-brand-accent ring-brand-accent/20" : "bg-slate-100 text-slate-600 ring-slate-500/20"}>
                  {match === "exact" ? "Exact Match" : "Similar Match"}
                </Badge>
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-brand-dark"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6">
          <ModalSection title="Trademark Overview">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field label="Mark type" value={fmtList(r.markType)} />
              <Field label="Registration type" value={fmtList(r.registrationType)} />
              <Field label="Relevance score" value={r.relevanceScore ?? "Not available"} />
            </dl>
          </ModalSection>

          <ModalSection title="Identification">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field
                label="Serial number"
                value={
                  r.serialNumber ? (
                    <span className="inline-flex items-center gap-1 font-mono">
                      {r.serialNumber}
                      <CopyButton value={r.serialNumber} />
                    </span>
                  ) : (
                    "Not available"
                  )
                }
              />
              <Field
                label="Registration number"
                value={
                  r.registrationNumber ? (
                    <span className="inline-flex items-center gap-1 font-mono">
                      {r.registrationNumber}
                      <CopyButton value={r.registrationNumber} />
                    </span>
                  ) : (
                    "Not available"
                  )
                }
              />
              <Field label="Filing date" value={fmt(r.filedDate)} />
              <Field label="Registration date" value={fmt(r.registrationDate)} />
              <Field label="Abandonment date" value={fmt(r.abandonDate)} />
              <Field label="Cancellation date" value={fmt(r.cancelDate)} />
            </dl>
          </ModalSection>

          <ModalSection title="Ownership Information">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Owner(s)" value={fmtList(r.owners, "; ")} />
              <Field label="Owner type" value={fmt(r.ownerType)} />
              <Field label="Attorney" value={fmt(r.attorney)} />
            </dl>
          </ModalSection>

          <ModalSection title="Goods & Services">
            <dl className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="International classes" value={fmtList(r.internationalClasses)} />
              <Field label="US classes" value={fmtList(r.usClasses)} />
              <Field label="Coordinated classes" value={fmtList(r.coordinatedClasses)} />
            </dl>
            {r.goodsAndServices && r.goodsAndServices.length > 0 ? (
              <ul className="space-y-2">
                {r.goodsAndServices.map((g, i) => (
                  <li key={i} className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
                    {g}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-400">Not available</p>
            )}
          </ModalSection>

          <ModalSection title="Trademark Design Information">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Pseudo mark" value={fmt(r.pseudoMark)} />
              <Field label="Drawing code" value={r.drawingCode ?? "Not available"} />
              <Field label="Design codes" value={fmtList(r.designCodes)} />
              <Field label="Disclaimer" value={fmt(r.disclaimer)} />
              <Field label="Translation" value={fmt(r.translation)} />
              <Field label="Mark description" value={fmtList(r.markDescription, "; ")} />
            </dl>
          </ModalSection>

          <ModalSection title="Application Information">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Current filing basis" value={fmtList(r.currentBasis)} />
              <Field label="Registration type" value={fmtList(r.registrationType)} />
            </dl>
          </ModalSection>

          <ModalSection title="Official Documents">
            <p className="mb-3 text-sm text-slate-500">
              No document files are provided by this data source — only the official USPTO record link below.
            </p>
            {r.tsdrUrl ? (
              <a
                href={r.tsdrUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-lg bg-brand-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-dark"
              >
                View Official USPTO Record
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : (
              <p className="text-sm text-slate-400">No official record link available.</p>
            )}
          </ModalSection>
        </div>
      </div>
    </div>
  );
}
