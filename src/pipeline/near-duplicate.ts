import { extractFullDescription } from '../github/issue-body.js';
import { normalizeText } from '../util/text.js';

const SHINGLE_WORDS = 3;
/** Short descriptions share boilerplate with unrelated jobs, so they are never compared. */
const MIN_SHINGLES = 30;
/**
 * Measured on real issues: copies of one posting share 0.80 to 1.00 of their word triples,
 * different jobs with the same title at most 0.03.
 */
export const NEAR_DUPLICATE_SIMILARITY = 0.75;

const TITLE = /^\[[^\]]+\]\s*(.+)$/;

export interface DescribedJob {
  issue: number;
  role: string;
  shingles: Set<string>;
}

export interface NearDuplicate {
  issue: number;
  similarity: number;
}

function shingles(text: string): Set<string> {
  const words = normalizeText(text).split(' ').filter(Boolean);
  const result = new Set<string>();
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) result.add(words.slice(i, i + SHINGLE_WORDS).join(' '));
  return result;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const shingle of a) if (b.has(shingle)) shared++;
  return shared / (a.size + b.size - shared);
}

export function describeJob(issue: number, role: string, description: string): DescribedJob {
  return { issue, role: normalizeText(role), shingles: shingles(description) };
}

/** Issues written by the collector, keyed by role (the title without the company) and description. */
export function describedIssues(issues: Array<{ number: number; title: string; body?: string | null }>): DescribedJob[] {
  return issues.flatMap((issue) => {
    const role = TITLE.exec(issue.title)?.[1];
    const description = extractFullDescription(issue.body);
    return role && description ? [describeJob(issue.number, role, description)] : [];
  });
}

/**
 * The known issue that is most likely the same posting under another company name: same role and
 * nearly the same description. Only a hint: the company + title rule in dedup stays the only one that drops jobs.
 */
export function findNearDuplicate(job: { title: string; description: string }, known: DescribedJob[]): NearDuplicate | undefined {
  const candidate = describeJob(0, job.title, job.description);
  if (candidate.shingles.size < MIN_SHINGLES) return undefined;
  let best: NearDuplicate | undefined;
  for (const other of known) {
    if (other.role !== candidate.role || other.shingles.size < MIN_SHINGLES) continue;
    const similarity = jaccard(candidate.shingles, other.shingles);
    if (similarity >= NEAR_DUPLICATE_SIMILARITY && similarity > (best?.similarity ?? 0)) best = { issue: other.issue, similarity };
  }
  return best;
}
