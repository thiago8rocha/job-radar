import type { Job } from '../domain/job.js';
import { extractMarker } from '../github/issue-body.js';
import { normalizeText } from '../util/text.js';
import { canonicalUrl } from './url.js';

/** Legal and descriptive suffixes that differ between sources for the same company ("Stefanini" / "Stefanini Group"). */
const COMPANY_SUFFIX =
  /\b(inc|ltda|ltd|limited|llc|corp|corporation|co|company|sa|s a|gmbh|group|grupo|holding|brasil|brazil|technologies|technology|tecnologia|solutions|solucoes|innovation)\b/g;

/** "Banco Plata" on one source is "Plata" on another. */
const COMPANY_PREFIX = /^(?:banco|bank|grupo|group|the)\s+/;

/** Spaces are dropped and "&" read as "and", so "CI&T" and the slug "ciandt" match. Sources append the legal entity after a comma ("Banco Plata, S.A., Institución de Banca Múltiple"). */
export function companyKey(company: string): string {
  const name = normalizeText((company.split(',')[0] ?? company).replace(/&/g, ' and '));
  const stripped = name.replace(COMPANY_SUFFIX, ' ').replace(/\s+/g, ' ').trim().replace(COMPANY_PREFIX, '');
  return (stripped || normalizeText(company)).replace(/\s+/g, '');
}

/** Company + title, normalized: the same job shows up on its ATS, Himalayas, Gupy and Google Jobs. */
export function jobKey(company: string, title: string): string {
  return `${companyKey(company)}|${normalizeText(title)}`;
}

const ANNOTATION = /[(\[{]\s*([^()[\]{}]*?)\s*[)\]}]/g;
const POSTING_CODE = /^(?:(?:job|req|ref|id|vaga|cod|codigo)\s+)?#?(\d{3,})$/;
const YEAR = /^(?:19|20)\d{2}$/;
const EXCLUSIVE = /\b(?:pcd|pwd|exclusiv[oa]s?|afirmativ[oa]s?)\b/;
const REGION_TAG = /^(?:remote\s+)?(?:brazil|brasil|latam|latin america|americas|worldwide|global)(?:\s+based)?$/;
const REGION_SUFFIX = /\s*[-–—|,]\s*(?:remote\s+)?(?:brazil|brasil|latam|latin america|americas|worldwide|global)(?:\s+based)?\s*$/i;

/**
 * The same posting is sometimes republished with a requisition code or an audience tag in the
 * title ("... (13865)", "[Job - 32255] ...", "... [Exclusiva PCD]") or a region tag ("... - Brazil",
 * "... (LATAM based)"), which defeats an exact title match.
 * The keys of a job are its exact key, the key without those annotations and, when the title carries
 * one, the keys of its posting code. Any of them being known makes the job a duplicate.
 */
export function jobKeys(company: string, title: string): string[] {
  let code: string | undefined;
  const bare = title.replace(ANNOTATION, (whole, inner: string) => {
    const text = normalizeText(inner);
    const match = POSTING_CODE.exec(text)?.[1];
    if (match && !YEAR.test(match)) {
      code ??= match;
      return ' ';
    }
    return EXCLUSIVE.test(text) || REGION_TAG.test(text) ? ' ' : whole;
  }).replace(REGION_SUFFIX, '');

  const keys = [jobKey(company, title)];
  const bareKey = jobKey(company, bare);
  if (normalizeText(bare) && !keys.includes(bareKey)) keys.push(bareKey);
  // Aggregators name a company differently from its own ATS ("ciandt" / "CI&T"), so the code also pairs with the title alone.
  if (code) keys.push(`${companyKey(company)}|code:${code}`, `code:${code}|${normalizeText(bare)}`);
  return keys;
}

export interface KnownJobs {
  ids: Set<string>;
  urls: Set<string>;
  keys: Set<string>;
}

export function emptyKnown(): KnownJobs {
  return { ids: new Set(), urls: new Set(), keys: new Set() };
}

const TITLE = /^\[([^\]]+)\]\s*(.+)$/;
const APPLY = /\*\*Apply:\*\*\s*(\S+)/;

/**
 * Everything the repo already knows about, taken from its issues (open or closed): the hidden
 * marker, the application link and the `[Company] Role` title. This also covers jobs entered
 * by hand or imported from the spreadsheet, whose markers differ from the collector's.
 */
export function knownFromIssues(issues: Array<{ title: string; body?: string | null }>, known = emptyKnown()): KnownJobs {
  for (const issue of issues) {
    const id = extractMarker(issue.body);
    if (id) known.ids.add(id);

    const url = canonicalUrl(APPLY.exec(issue.body ?? '')?.[1] ?? '');
    if (url) known.urls.add(url);

    const title = TITLE.exec(issue.title);
    if (title) for (const key of jobKeys(title[1]!, title[2]!)) known.keys.add(key);
  }
  return known;
}

/** The source of the job a duplicate matched in this run, or `known` when it matched an existing issue or seen id. */
export const KNOWN_SOURCE = 'known';

export interface Duplicate {
  job: Job;
  reason: string;
  of: string;
  /** The company + title key (or posting code key) that matched, when that was the reason. */
  key?: string;
}

export interface DedupResult {
  fresh: Job[];
  duplicates: Duplicate[];
}

/**
 * Splits jobs into new and already known. Known = seen id, then canonical URL, then company + title or posting code.
 * Within one run the first occurrence wins, and jobs applied to on the company's own ATS go first,
 * so an aggregator listing never shadows the direct link.
 */
export function dedupe(jobs: Job[], known: KnownJobs): DedupResult {
  const ids = new Set(known.ids);
  const urls = new Set(known.urls);
  const keys = new Set(known.keys);
  const result: DedupResult = { fresh: [], duplicates: [] };
  const sourceOf = new Map<string, string>();

  const ordered = [...jobs].sort((a, b) => Number(b.atsApply) - Number(a.atsApply));
  for (const job of ordered) {
    const url = canonicalUrl(job.applyUrl) ?? job.applyUrl;
    const candidates = jobKeys(job.company, job.title);
    const knownKey = candidates.find((key) => keys.has(key));
    const keyReason = knownKey?.includes('code:') ? 'company and posting code' : 'company and title';
    const reason = ids.has(job.id) ? 'id' : urls.has(url) ? 'url' : knownKey ? keyReason : undefined;
    if (reason) {
      const matched = reason === 'id' ? job.id : reason === 'url' ? `url:${url}` : knownKey!;
      result.duplicates.push({ job, reason, of: sourceOf.get(matched) ?? KNOWN_SOURCE, key: reason === 'id' || reason === 'url' ? undefined : knownKey });
      continue;
    }
    ids.add(job.id);
    urls.add(url);
    sourceOf.set(job.id, job.source);
    sourceOf.set(`url:${url}`, job.source);
    for (const key of candidates) {
      keys.add(key);
      sourceOf.set(key, job.source);
    }
    result.fresh.push(job);
  }
  return result;
}
