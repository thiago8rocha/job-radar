import { z } from 'zod';
import { ATS, type AtsId, type AtsTable } from '../adapters/ats.js';

const sourceToggle = z.object({
  enabled: z.boolean().default(false),
  /** Name of the secret that holds the API key, for sources that need one (Google Jobs → SERPAPI_KEY). */
  api_key_secret: z.string().optional(),
  /** Search queries for sources that take free text; defaults are built from `search.include`. */
  queries: z.array(z.string()).optional(),
  /** Cap on paid or metered requests per run (SerpAPI's free plan allows 100 searches a month). */
  max_searches: z.number().int().positive().optional(),
  /** Location passed to the source's search, e.g. "Brazil". */
  location: z.string().optional(),
  /** Google Jobs: country code of the search (`br`); defaults to `br` when Brazil is an accepted region. */
  gl: z.string().optional(),
  /** Google Jobs: language of the search; defaults to `pt-br` when Brazil is an accepted region, else `en`. */
  hl: z.string().optional(),
  /** Google Jobs: result pages read per query, 10 jobs each; every page is one search (default 1). */
  max_pages: z.number().int().positive().optional(),
  /** Google Jobs: searches allowed per calendar month, counted across runs (default 100). */
  monthly_cap: z.number().int().positive().optional(),
  /** Google Jobs: also run each query through Google's own "Remote" filter, one extra search per query. */
  remote_filter: z.boolean().optional(),
  /** Places to search, for sources that search by place (LinkedIn). */
  locations: z.array(z.string()).optional(),
  /** Pause between two requests, in ms, for sources that must be asked gently (LinkedIn). */
  delay_ms: z.number().int().nonnegative().optional(),
  /** Only postings from the last N days, for sources read on every run (LinkedIn). */
  window_days: z.number().int().positive().optional(),
  /** Cap on pages read per company by sources that crawl a sitemap (careers, default 100). */
  max_urls: z.number().int().positive().optional(),
  /** Repositories (`owner/name`) whose open issues are job postings, for `github_repos`. */
  repos: z.array(z.string()).optional(),
  /** Minutes this source may run before it stops with what it has (default 5). */
  timeout_minutes: z.number().positive().optional(),
});

export const configSchema = z.object({
  locale: z.literal('en').default('en'),

  search: z
    .object({
      include: z.array(z.string()).default([]),
      /** Include terms too generic on their own (e.g. "Analista de Qualidade"). */
      ambiguous: z.array(z.string()).default([]),
      /** Words a title matched only by an ambiguous term must also have, in the title or description. */
      ambiguous_requires: z.array(z.string()).default([]),
      /** Terms (stack, tools) listed in the issue excerpt when the description mentions them. */
      highlight: z.array(z.string()).default([]),
      exclude: z.array(z.string()).default([]),
      /** Companies whose jobs are always dropped (scams, agencies you refuse); matched on the company name, spacing and case ignored. */
      exclude_companies: z.array(z.string()).default([]),
      seniority: z.array(z.string()).default([]),
      max_age_days: z.number().int().positive().default(15),
    })
    .default({
      include: [],
      ambiguous: [],
      ambiguous_requires: [],
      highlight: [],
      exclude: [],
      exclude_companies: [],
      seniority: [],
      max_age_days: 15,
    }),

  eligibility: z
    .object({
      accept_regions: z.array(z.string()).default(['worldwide']),
      reject: z.array(z.string()).default([]),
      /** A job whose text requires one of these languages is dropped ("Spanish is a plus" is not a requirement). */
      reject_languages: z.array(z.string()).default([]),
    })
    .default({ accept_regions: ['worldwide'], reject: [], reject_languages: [] }),

  work_model: z.array(z.enum(['remote', 'hybrid', 'onsite'])).default(['remote']),

  sources: z.record(z.string(), sourceToggle).default({}),

  run: z
    .object({
      /** Minutes the whole collection may take; sources still running at the end stop with what they have. */
      budget_minutes: z.number().positive().default(20),
    })
    .default({ budget_minutes: 20 }),

  directory: z
    .object({
      /** A directory company joins the daily run once it had a relevant posting within this many days. */
      hot_days: z.number().int().positive().default(45),
    })
    .default({ hot_days: 45 }),

  discovery: z
    .object({
      enabled: z.boolean().default(false),
      queries: z.array(z.string()).default([]),
      /** Cap on SerpAPI searches per run; the free plan allows 100 a month. */
      max_searches: z.number().int().positive().default(8),
      /** Cap on Wayback Machine queries per run, which find tenants of ATS with no search of their own; 0 turns them off. */
      max_archive_queries: z.number().int().nonnegative().default(10),
      /** Days a company left out of a discovery pull request stays out before it can be proposed again. */
      forget_after_days: z.number().int().positive().default(180),
    })
    .default({ enabled: false, queries: [], max_searches: 8, max_archive_queries: 10, forget_after_days: 180 }),

  issues: z
    .object({
      max_per_run: z.number().int().positive().default(25),
      project_number: z.number().int().positive().default(1),
      /** Close the issue when its status becomes rejected, withdrawn or hired, and reopen it when it goes back. */
      close_on_final_status: z.boolean().default(true),
      /** Login that owns the Project. Defaults to the owner of the repository. */
      project_owner: z.string().optional(),
    })
    .default({ max_per_run: 25, project_number: 1, close_on_final_status: true }),

  metrics: z
    .object({
      /** An application with no answer after this many days counts as "no response" in the Metrics issue. */
      no_response_after_days: z.number().int().positive().default(60),
      /** An application still at `status:applied` with no answer after this many days gets one reminder comment; 0 turns it off. */
      follow_up_after_days: z.number().int().nonnegative().default(30),
    })
    .default({ no_response_after_days: 60, follow_up_after_days: 30 }),

  ai: z
    .object({
      enabled: z.boolean().default(false),
      /** Base URL of an OpenAI-compatible API, e.g. `https://generativelanguage.googleapis.com/v1beta/openai`. */
      base_url: z.string().url().optional(),
      /** Model id as the provider names it, e.g. `gemini-2.5-flash`. */
      model: z.string().optional(),
      max_calls_per_run: z.number().int().positive().default(30),
      profile_secret: z.string().default('JOB_RADAR_PROFILE'),
    })
    .default({
      enabled: false,
      max_calls_per_run: 30,
      profile_secret: 'JOB_RADAR_PROFILE',
    }),
});

export type Config = z.infer<typeof configSchema>;

/** A slug, a slug with the display name used in issue titles, or the board URL for ATS keyed by more than a slug. */
const company = z.union([
  z.string(),
  z.object({ slug: z.string(), name: z.string().optional() }),
  z.object({ url: z.string().url(), name: z.string().optional() }),
]);

export type CompanyEntry = z.infer<typeof company>;

export type Companies = Record<AtsId, CompanyEntry[]>;

export function buildCompaniesSchema(table: AtsTable = ATS): z.ZodType<Companies> {
  const shape = Object.fromEntries(table.map((def) => [def.id, z.array(company).default([])]));
  return z.object(shape) as unknown as z.ZodType<Companies>;
}

export const companiesSchema = buildCompaniesSchema();

export interface CompanyRef {
  slug: string;
  /** Display name when the config gives one; adapters fall back to what the source returns. */
  name?: string;
  /** Board URL, for entries written as `{ url }`; `slug` then holds the same URL. */
  url?: string;
  /** Comes from the directory: adapters may use cheaper requests (titles first, details for the survivors). */
  light?: boolean;
}

export function companyRefs(entries: CompanyEntry[] | undefined): CompanyRef[] {
  return (entries ?? []).map((entry) => {
    if (typeof entry === 'string') return { slug: entry };
    return 'url' in entry ? { slug: entry.url, url: entry.url, name: entry.name } : entry;
  });
}
