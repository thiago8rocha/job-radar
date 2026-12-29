import { readFileSync } from 'node:fs';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ashby } from '../src/adapters/ashby.js';
import { Octokit } from 'octokit';
import { githubRepos } from '../src/adapters/github-repos.js';
import { freehire } from '../src/adapters/freehire.js';
import { getonbrd } from '../src/adapters/getonbrd.js';
import { greenhouse } from '../src/adapters/greenhouse.js';
import { himalayas } from '../src/adapters/himalayas.js';
import { hnHiring } from '../src/adapters/hn-hiring.js';
import { inhire } from '../src/adapters/inhire.js';
import { jobicy } from '../src/adapters/jobicy.js';
import { lever } from '../src/adapters/lever.js';
import { linkedin } from '../src/adapters/linkedin.js';
import { quickin } from '../src/adapters/quickin.js';
import { recruitee } from '../src/adapters/recruitee.js';
import { smartrecruiters } from '../src/adapters/smartrecruiters.js';
import { solides } from '../src/adapters/solides.js';
import { teamtailor } from '../src/adapters/teamtailor.js';
import { workday } from '../src/adapters/workday.js';
import { workable } from '../src/adapters/workable.js';
import { SchemaError, type FetchContext } from '../src/adapters/types.js';
import { parseConfig } from '../src/config/load.js';
import { checkEligibility } from '../src/pipeline/eligibility.js';
import { createFilter } from '../src/pipeline/filter.js';
import { createHttpClient } from '../src/util/http.js';

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const config = parseConfig(`
search:
  include: ["QA", "Quality"]
  seniority: [senior]
eligibility:
  accept_regions: [worldwide, brazil]
`);

function context(companies: string[] = [], overrides: Partial<FetchContext> = {}) {
  const warnings: string[] = [];
  const filter = createFilter(config);
  const ctx: FetchContext = {
    http: createHttpClient({ backoffMs: 1, retries: 2 }),
    config,
    companies: companies.map((slug) => ({ slug })),
    now: new Date('2026-10-15T12:00:00Z'),
    worthDetails: (candidate) => filter.worthDetails(candidate),
    warn: (message) => warnings.push(message),
    ...overrides,
  };
  return { ctx, warnings };
}

describe('inhire', () => {
  const list = fixture('inhire-list.json');
  const qa = list.jobsPage.find((job: any) => /QA/.test(job.displayName));

  function mock(detailBody: unknown = fixture('inhire-detail.json')) {
    const detailCalls: string[] = [];
    server.use(
      http.get('https://api.inhire.app/job-posts/public/pages', ({ request }) => {
        expect(request.headers.get('x-tenant')).toBe('luby');
        expect(request.headers.get('x-inhire-client')).toBe('web-inhire');
        return HttpResponse.json(list);
      }),
      http.get('https://api.inhire.app/job-posts/public/pages/:id', ({ params }) => {
        detailCalls.push(params.id as string);
        const item = list.jobsPage.find((job: any) => job.jobId === params.id);
        return HttpResponse.json({ ...(detailBody as any), jobId: params.id, displayName: item?.displayName });
      }),
    );
    return detailCalls;
  }

  it('drops the talent pool and only requests details for jobs that pass the title filter', async () => {
    const detailCalls = mock();
    const { ctx } = context(['luby']);
    const raws = await inhire.fetch(ctx);

    expect(raws.some((raw) => /Banco de Talentos/.test(raw.item.displayName))).toBe(false);
    expect(raws).toHaveLength(list.jobsPage.length - 1);
    expect(detailCalls).toEqual([qa.jobId]);
    expect(raws.find((raw) => raw.item.jobId === qa.jobId)?.detail).toBeDefined();
  });

  it('builds the application link from the job id and a readable slug', async () => {
    mock();
    const { ctx } = context(['luby']);
    const raw = (await inhire.fetch(ctx)).find((item) => item.item.jobId === qa.jobId)!;
    const job = inhire.normalize(raw);

    expect(job.applyUrl).toBe(`https://luby.inhire.app/vagas/${qa.jobId}/profissional-qa-automacao-senior-especialista-remoto`);
    expect(job.company).toBe('Luby');
    expect(job.workModel).toBe('remote');
    expect(job.id).toMatch(/^inhire:luby:[0-9a-f]{8}$/);
    expect(job.locations).toEqual(['BR']);
  });

  it('fails the source when the response format changes', async () => {
    server.use(http.get('https://api.inhire.app/job-posts/public/pages', () => HttpResponse.json({ jobs: [] })));
    await expect(inhire.fetch(context(['luby']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });

  it('keeps going when one company fails, and fails when all of them do', async () => {
    server.use(
      http.get('https://api.inhire.app/job-posts/public/pages', ({ request }) =>
        request.headers.get('x-tenant') === 'ghost' ? new HttpResponse(null, { status: 404 }) : HttpResponse.json(list),
      ),
      http.get('https://api.inhire.app/job-posts/public/pages/:id', () => HttpResponse.json(fixture('inhire-detail.json'))),
    );
    const partial = context(['ghost', 'luby']);
    expect((await inhire.fetch(partial.ctx)).length).toBeGreaterThan(0);
    expect(partial.warnings.join()).toContain('inhire/ghost');

    await expect(inhire.fetch(context(['ghost']).ctx)).rejects.toThrow('HTTP 404');
  });
});

describe('greenhouse', () => {
  it('validates the postings and normalizes them', async () => {
    server.use(
      http.get('https://boards-api.greenhouse.io/v1/boards/airbnb/jobs', ({ request }) => {
        expect(new URL(request.url).searchParams.get('content')).toBe('true');
        return HttpResponse.json(fixture('greenhouse.json'));
      }),
    );
    const { ctx } = context(['airbnb']);
    const raws = await greenhouse.fetch(ctx);
    const jobs = raws.map((raw) => greenhouse.normalize(raw));
    const brazil = jobs.find((job) => /Quality Platform/.test(job.title))!;

    expect(brazil.company).toBe('Airbnb');
    expect(brazil.locations).toEqual(['Brazil']);
    expect(brazil.applyUrl).toContain('careers.airbnb.com');
    expect(brazil.postedAt).toMatch(/^2026-/);
    expect(brazil.description).not.toMatch(/&lt;|<div/); // HTML decoded and stripped
    expect(brazil.atsApply).toBe(true);
  });

  it('skips a malformed posting with a warning but fails when none is valid', async () => {
    const data = fixture('greenhouse.json');
    server.use(
      http.get('https://boards-api.greenhouse.io/v1/boards/airbnb/jobs', () =>
        HttpResponse.json({ jobs: [...data.jobs, { id: 'oops' }] }),
      ),
    );
    const { ctx, warnings } = context(['airbnb']);
    expect(await greenhouse.fetch(ctx)).toHaveLength(data.jobs.length);
    expect(warnings.join()).toContain('1 of');

    server.use(http.get('https://boards-api.greenhouse.io/v1/boards/airbnb/jobs', () => HttpResponse.json({ jobs: [{ id: 'x' }] })));
    await expect(greenhouse.fetch(context(['airbnb']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('lever', () => {
  it('normalizes workplace type, locations and the posting date', async () => {
    server.use(http.get('https://api.lever.co/v0/postings/acme', () => HttpResponse.json(fixture('lever.json'))));
    const raws = await lever.fetch(context(['acme']).ctx);
    const job = lever.normalize(raws[0]!);

    expect(job.company).toBe('Acme');
    expect(job.workModel).toBe('hybrid');
    expect(job.locations).toEqual(['Singapore, Singapore']);
    expect(job.postedAt).toBe(new Date(fixture('lever.json')[0].createdAt).toISOString());
    expect(job.applyUrl).toMatch(/^https:\/\/jobs\.lever\.co\//);
  });

  it('keeps the sections Lever returns as lists, between the intro and the closing text', async () => {
    server.use(http.get('https://api.lever.co/v0/postings/acme', () => HttpResponse.json(fixture('lever.json'))));
    const raws = await lever.fetch(context(['acme']).ctx);
    const { description } = lever.normalize(raws[0]!);

    expect(description).toContain('What We Require\n• At least three years');
    expect(description.indexOf('A World-Changing Company')).toBeLessThan(description.indexOf('What We Require'));
    expect(description.indexOf('What We Require')).toBeLessThan(description.indexOf('Life at Palantir'));
  });

  it('fails when the response is not a list', async () => {
    server.use(http.get('https://api.lever.co/v0/postings/acme', () => HttpResponse.json({ error: 'x' })));
    await expect(lever.fetch(context(['acme']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('ashby', () => {
  it('reads compensation and workplace type', async () => {
    server.use(
      http.get('https://api.ashbyhq.com/posting-api/job-board/ramp', ({ request }) => {
        expect(new URL(request.url).searchParams.get('includeCompensation')).toBe('true');
        return HttpResponse.json(fixture('ashby.json'));
      }),
    );
    const jobs = (await ashby.fetch(context(['ramp']).ctx)).map((raw) => ashby.normalize(raw));
    const paid = jobs.find((job) => job.compensation)!;

    expect(paid.compensation).toMatch(/\$/);
    expect(paid.company).toBe('Ramp');
    expect(paid.applyUrl).toMatch(/^https:\/\/jobs\.ashbyhq\.com\/ramp\//);
    expect(jobs.every((job) => job.postedAt)).toBe(true);
  });
});

describe('workable', () => {
  it('reads the whole board in one request and maps locations and remote work', async () => {
    let calls = 0;
    server.use(
      http.get('https://apply.workable.com/api/v1/widget/accounts/huggingface', ({ request }) => {
        calls++;
        expect(new URL(request.url).searchParams.get('details')).toBe('true');
        return HttpResponse.json(fixture('workable.json'));
      }),
    );
    const jobs = (await workable.fetch(context(['huggingface']).ctx)).map((raw) => workable.normalize(raw));

    expect(calls).toBe(1);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]!.company).toBe('Hugging Face');
    expect(jobs[0]!.workModel).toBe('remote');
    expect(jobs[0]!.locations).toEqual(['Paris, Île-de-France, France']);
    expect(jobs[0]!.contracts).toEqual(['Full-time']);
    expect(jobs[0]!.postedAt).toBe('2026-05-29');
    expect(jobs[0]!.applyUrl).toMatch(/^https:\/\/apply\.workable\.com\/j\//);
  });

  it('reads a board listed by its URL', async () => {
    let requested = '';
    server.use(
      http.get('https://apply.workable.com/api/v1/widget/accounts/:slug', ({ params }) => {
        requested = String(params.slug);
        return HttpResponse.json(fixture('workable.json'));
      }),
    );
    const { ctx } = context([], { companies: [{ slug: 'hf', url: 'https://huggingface.workable.com/' }] });
    await workable.fetch(ctx);
    expect(requested).toBe('huggingface');
  });

  it('fails when the response has no jobs list', async () => {
    server.use(http.get('https://apply.workable.com/api/v1/widget/accounts/huggingface', () => HttpResponse.json({ name: 'x' })));
    await expect(workable.fetch(context(['huggingface']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('workday', () => {
  const entry = { slug: 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite', url: 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite', name: 'NVIDIA' };

  function mock() {
    const searches: Array<{ searchText: string; offset: number; limit: number }> = [];
    const detailCalls: string[] = [];
    server.use(
      http.post('https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs', async ({ request }) => {
        searches.push((await request.json()) as (typeof searches)[number]);
        return HttpResponse.json(fixture('workday-list.json'));
      }),
      http.get('https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/*', ({ request }) => {
        detailCalls.push(new URL(request.url).pathname);
        return HttpResponse.json(fixture('workday-detail.json'));
      }),
    );
    return { searches, detailCalls };
  }

  it('searches each include term and reads the detail only for postings that could pass the filters', async () => {
    const { searches, detailCalls } = mock();
    const { ctx } = context([], { companies: [entry], worthDetails: (candidate) => /Networking/.test(candidate.title) });
    const jobs = (await workday.fetch(ctx)).map((raw) => workday.normalize(raw));

    expect(searches.map((search) => [search.searchText, search.offset, search.limit])).toEqual([['QA', 0, 20], ['Quality', 0, 20]]);
    expect(jobs).toHaveLength(3);
    expect(detailCalls).toHaveLength(1);
    const detailed = jobs.find((job) => /Networking SW QA/.test(job.title))!;
    expect(detailed.company).toBe('NVIDIA');
    expect(detailed.postedAt).toBe('2026-11-24');
    expect(detailed.contracts).toEqual(['Full time']);
    expect(detailed.applyUrl).toBe('https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Israel-Tel-Hai/Networking-SW-QA-Engineer_JR2029939');
    expect(detailed.description.length).toBeGreaterThan(0);
  });

  it('turns the relative posting date of the list into a date, and drops 30+ days', async () => {
    mock();
    const jobs = (await workday.fetch(context([], { companies: [entry], worthDetails: () => false }).ctx)).map((raw) => workday.normalize(raw));
    const senior = jobs.find((job) => /Senior Software QA/.test(job.title))!;

    expect(senior.postedAt).toBe(new Date(Date.parse('2026-10-15T12:00:00Z') - 22 * 86_400_000).toISOString());
    expect(jobs.find((job) => /Intern/.test(job.title))!.postedAt).toBeUndefined();
  });

  it('fails the company when the entry has no career site URL', async () => {
    const { ctx, warnings } = context(['nvidia']);
    await expect(workday.fetch(ctx)).rejects.toThrow(/career site URL/);
    expect(warnings[0]).toMatch(/workday\/nvidia/);
  });

  it('fails when the response has no postings list', async () => {
    server.use(http.post('https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs', () => HttpResponse.json({ errorCode: 'x' })));
    await expect(workday.fetch(context([], { companies: [entry] }).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('solides', () => {
  it('reads the company vacancies in pages of 25 and links to the public vacancy page', async () => {
    const pages: string[] = [];
    server.use(
      http.get('https://apigw.solides.com.br/jobs/v3/companies/solides/vacancies', ({ request }) => {
        const url = new URL(request.url);
        pages.push(`${url.searchParams.get('take')}|${url.searchParams.get('page')}`);
        return HttpResponse.json(fixture('solides.json'));
      }),
    );
    const jobs = (await solides.fetch(context(['solides']).ctx)).map((raw) => solides.normalize(raw));
    const remote = jobs.find((job) => /CIBERN/.test(job.title))!;

    expect(pages).toEqual(['25|1']);
    expect(jobs).toHaveLength(3);
    expect(remote.company).toBe('Sólides Tecnologia');
    expect(remote.workModel).toBe('remote');
    expect(remote.contracts).toEqual(['CLT']);
    expect(remote.locations).toEqual(['Belo Horizonte, MG']);
    expect(remote.applyUrl).toMatch(/^https:\/\/solides\.vagas\.solides\.com\.br\/vaga\/\d+$/);
    expect(jobs.find((job) => /JOVEM/.test(job.title))!.workModel).toBe('onsite');
  });

  it('shows the pay range only when the posting makes it public', async () => {
    const body = fixture('solides.json');
    body.data[0].salary = { showRangeToApplicant: true, initialRange: 5000, finalRange: 7000 };
    body.data[1].salary = { showRangeToApplicant: false, initialRange: 9000, finalRange: 9500 };
    server.use(http.get('https://apigw.solides.com.br/jobs/v3/companies/solides/vacancies', () => HttpResponse.json(body)));
    const jobs = (await solides.fetch(context(['solides']).ctx)).map((raw) => solides.normalize(raw));

    expect(jobs[0]!.compensation).toBe('BRL 5,000 – 7,000');
    expect(jobs[1]!.compensation).toBeUndefined();
  });

  it('fails when the response has no data list', async () => {
    server.use(http.get('https://apigw.solides.com.br/jobs/v3/companies/solides/vacancies', () => HttpResponse.json({ message: 'x' })));
    await expect(solides.fetch(context(['solides']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('quickin', () => {
  const page = readFileSync(new URL('./fixtures/quickin-page.html', import.meta.url), 'utf8');
  const ACCOUNT = '686d6f9812b3d7001359e95c';

  it('resolves the account id from the career page once, then reads the jobs API', async () => {
    let pageCalls = 0;
    server.use(
      http.get('https://jobs.quickin.io/quickin', () => (pageCalls++, HttpResponse.text(page))),
      http.get(`https://api.quickin.io/public/${ACCOUNT}/jobs`, ({ request }) => {
        expect(new URL(request.url).searchParams.get('sort')).toBe('-created_at');
        return HttpResponse.json(fixture('quickin.json'));
      }),
    );
    const resolved: Record<string, string> = {};
    const first = (await quickin.fetch(context(['quickin'], { resolved }).ctx)).map((raw) => quickin.normalize(raw));
    await quickin.fetch(context(['quickin'], { resolved }).ctx);

    expect(pageCalls).toBe(1);
    expect(resolved).toEqual({ 'quickin:quickin': ACCOUNT });
    expect(first).toHaveLength(2);
    expect(first[0]!.company).toBe('Quickin');
    expect(first[0]!.workModel).toBe('hybrid');
    expect(first[0]!.locations).toEqual(['São Paulo, SP, BR']);
    expect(first[0]!.postedAt).toBe('2026-07-08T13:34:36.097Z');
    expect(first[0]!.applyUrl).toBe('https://jobs.quickin.io/quickin/jobs/6a4e51ec02c66d001271132a');
    expect(first[0]!.description).toContain('Sobre a vaga');
  });

  it('takes an account id written as the slug without loading the page', async () => {
    server.use(http.get(`https://api.quickin.io/public/${ACCOUNT}/jobs`, () => HttpResponse.json(fixture('quickin.json'))));
    expect(await quickin.fetch(context([ACCOUNT]).ctx)).toHaveLength(2);
  });

  it('fails when the career page does not carry an account id', async () => {
    server.use(http.get('https://jobs.quickin.io/ghost', () => HttpResponse.text('<html></html>')));
    await expect(quickin.fetch(context(['ghost']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });

  it('reads the salary the posting states', async () => {
    const body = fixture('quickin.json');
    body.docs[0].remuneration = '8.000';
    body.docs[0].currency = 'BRL';
    server.use(http.get(`https://api.quickin.io/public/${ACCOUNT}/jobs`, () => HttpResponse.json(body)));
    const jobs = (await quickin.fetch(context([ACCOUNT]).ctx)).map((raw) => quickin.normalize(raw));
    expect(jobs[0]!.compensation).toBe('BRL 8,000');
  });
});

describe('teamtailor', () => {
  const rss = readFileSync(new URL('./fixtures/teamtailor.rss', import.meta.url), 'utf8');

  it('reads the RSS feed: remote status, city and country, publication date', async () => {
    server.use(http.get('https://career.teamtailor.com/jobs.rss', () => HttpResponse.text(rss, { headers: { 'content-type': 'application/rss+xml' } })));
    const jobs = (await teamtailor.fetch(context(['career']).ctx)).map((raw) => teamtailor.normalize(raw));

    expect(jobs).toHaveLength(3);
    expect(jobs[0]!.company).toBe('Teamtailor');
    expect(jobs[0]!.workModel).toBeUndefined();
    expect(jobs[0]!.locations).toEqual(['Stockholm, Sweden']);
    expect(jobs[1]!.workModel).toBe('hybrid');
    expect(jobs[0]!.postedAt).toBe('2026-11-24T09:33:49.000Z');
    expect(jobs[0]!.applyUrl).toBe('https://career.teamtailor.com/jobs/8786914-integration-success-specialist');
  });

  it('falls back to the JSON feed when there is no RSS feed, on a company domain too', async () => {
    const requested: string[] = [];
    server.use(
      http.get('https://careers.hemnet.se/jobs.rss', () => (requested.push('rss'), new HttpResponse(null, { status: 404 }))),
      http.get('https://careers.hemnet.se/jobs.json', () => (requested.push('json'), HttpResponse.json(fixture('teamtailor.json')))),
    );
    const { ctx, warnings } = context([], { companies: [{ slug: 'https://careers.hemnet.se', url: 'https://careers.hemnet.se' }] });
    const jobs = (await teamtailor.fetch(ctx)).map((raw) => teamtailor.normalize(raw));

    expect(requested).toEqual(['rss', 'json']);
    expect(warnings.some((warning) => /jobs\.rss failed/.test(warning))).toBe(true);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.company).toBe('Hemnet');
    expect(jobs[0]!.locations).toEqual(['Stockholm, SE']);
    expect(jobs[0]!.contracts).toEqual(['FULL_TIME']);
  });

  it('fails when neither feed has the expected shape', async () => {
    server.use(
      http.get('https://career.teamtailor.com/jobs.rss', () => HttpResponse.text('<html></html>')),
      http.get('https://career.teamtailor.com/jobs.json', () => HttpResponse.json({ oops: true })),
    );
    await expect(teamtailor.fetch(context(['career']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('recruitee', () => {
  it('reads the whole board from the public career site API', async () => {
    let calls = 0;
    server.use(
      http.get('https://bunq.recruitee.com/api/offers/', () => {
        calls++;
        return HttpResponse.json(fixture('recruitee.json'));
      }),
    );
    const jobs = (await recruitee.fetch(context(['bunq']).ctx)).map((raw) => recruitee.normalize(raw));

    expect(calls).toBe(1);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]!.company).toBe('bunq');
    expect(jobs[0]!.workModel).toBe('remote');
    expect(jobs[0]!.locations).toEqual(['Paris, France']);
    expect(jobs[0]!.postedAt).toBe('2026-11-10T07:45:05.000Z');
    expect(jobs[0]!.applyUrl).toBe('https://careers.bunq.com/o/reporting-agent-france-3');
    expect(jobs[1]!.workModel).toBe('hybrid');
    expect(jobs[1]!.locations).toEqual(['Amsterdam, Noord-Holland, Netherlands']);
  });

  it('shows the salary when the offer publishes one and skips offers that are not published', async () => {
    const body = fixture('recruitee.json');
    body.offers[0].salary = { min: '4000', max: '5000', currency: 'EUR', period: 'month' };
    body.offers[1].status = 'archived';
    server.use(http.get('https://bunq.recruitee.com/api/offers/', () => HttpResponse.json(body)));
    const jobs = (await recruitee.fetch(context(['bunq']).ctx)).map((raw) => recruitee.normalize(raw));

    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.compensation).toBe('EUR 4,000 – 5,000 / month');
  });

  it('fails when the response has no offers list', async () => {
    server.use(http.get('https://bunq.recruitee.com/api/offers/', () => HttpResponse.json({ error: 'Not Found' })));
    await expect(recruitee.fetch(context(['bunq']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('smartrecruiters', () => {
  function mock(onList?: (url: URL) => void) {
    const detailCalls: string[] = [];
    server.use(
      http.get('https://api.smartrecruiters.com/v1/companies/BoschGroup/postings', ({ request }) => {
        onList?.(new URL(request.url));
        return HttpResponse.json(fixture('smartrecruiters-list.json'));
      }),
      http.get('https://api.smartrecruiters.com/v1/companies/BoschGroup/postings/:id', ({ params }) => {
        detailCalls.push(String(params.id));
        return HttpResponse.json(fixture('smartrecruiters-detail.json'));
      }),
    );
    return detailCalls;
  }

  it('searches each include term with the case-sensitive company id and reads detail only for likely matches', async () => {
    const queries: string[] = [];
    const detailCalls = mock((url) => queries.push(`${url.searchParams.get('q')}|${url.searchParams.get('limit')}|${url.searchParams.get('offset')}`));
    const raws = await smartrecruiters.fetch(context(['BoschGroup']).ctx);
    const jobs = raws.map((raw) => smartrecruiters.normalize(raw));

    expect(queries).toEqual(['QA|100|0', 'Quality|100|0']);
    expect(jobs).toHaveLength(3);
    expect(detailCalls).toEqual(['744000162542319', '744000162238119']);
    const qa = jobs.find((job) => /QA Engineer/.test(job.title))!;
    expect(qa.company).toBe('Bosch Group');
    expect(qa.applyUrl).toBe('https://jobs.smartrecruiters.com/BoschGroup/744000162238119-qa-engineer-tester-servicenow-platform');
    expect(qa.contracts).toEqual(['Full-time']);
    expect(qa.description.length).toBeGreaterThan(0);
    const skipped = jobs.find((job) => /Android/.test(job.title))!;
    expect(skipped.applyUrl).toMatch(/^https:\/\/jobs\.smartrecruiters\.com\/BoschGroup\/744000162493309$/);
  });

  it('pages with offset until totalFound', async () => {
    const offsets: number[] = [];
    const one = fixture('smartrecruiters-list.json').content.slice(0, 1);
    server.use(
      http.get('https://api.smartrecruiters.com/v1/companies/BoschGroup/postings', ({ request }) => {
        const offset = Number(new URL(request.url).searchParams.get('offset'));
        offsets.push(offset);
        return HttpResponse.json({ offset, limit: 100, totalFound: 150, content: one });
      }),
    );
    const config = parseConfig('search:\n  include: ["QA"]\n');
    await smartrecruiters.fetch(context(['BoschGroup'], { config, worthDetails: () => false }).ctx);
    expect(offsets).toEqual([0, 100]);
  });

  it('fails when the response has no content list', async () => {
    server.use(http.get('https://api.smartrecruiters.com/v1/companies/BoschGroup/postings', () => HttpResponse.json({ error: 'x' })));
    await expect(smartrecruiters.fetch(context(['BoschGroup']).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('hn_hiring', () => {
  function mock(comments: unknown = fixture('hn-hiring-comments.json')) {
    const searches: Array<Record<string, string>> = [];
    server.use(
      http.get('https://hn.algolia.com/api/v1/search_by_date', ({ request }) => {
        const params = Object.fromEntries(new URL(request.url).searchParams);
        searches.push(params);
        return HttpResponse.json(params.tags === 'story,author_whoishiring' ? fixture('hn-hiring-threads.json') : comments);
      }),
    );
    return searches;
  }

  it('finds the latest hiring thread and keeps its top-level comments as postings', async () => {
    const searches = mock();
    const jobs = (await hnHiring.fetch(context().ctx)).map((raw) => hnHiring.normalize(raw));

    expect(searches.map((search) => search.tags)).toEqual(['story,author_whoishiring', 'comment,story_50338728']);
    expect(jobs).toHaveLength(3);
    const radar = jobs.find((job) => job.company === 'Radar Labs')!;
    expect(radar.title).toMatch(/QA\)$/);
    expect(radar.workModel).toBe('remote');
    expect(radar.locations.join()).toContain('Remote (US)');
    expect(radar.applyUrl).toBe('https://news.ycombinator.com/item?id=50357486');
    expect(radar.postedAt).toBe('2026-11-03T20:09:59Z');
    const hybrid = jobs.find((job) => job.company === 'outGoing')!;
    expect(hybrid.workModel).toBe('hybrid');
    expect(hybrid.locations).toContain('Lisbon, Portugal');
    expect(hybrid.description).toContain("Lisbon's local events scene");
  });

  it('fails when no hiring thread is found or the response changed', async () => {
    server.use(http.get('https://hn.algolia.com/api/v1/search_by_date', () => HttpResponse.json({ hits: [{ objectID: '1', title: 'Ask HN: Who wants to be hired? (November 2026)' }] })));
    await expect(hnHiring.fetch(context().ctx)).rejects.toBeInstanceOf(SchemaError);
    server.use(http.get('https://hn.algolia.com/api/v1/search_by_date', () => HttpResponse.json({ oops: true })));
    await expect(hnHiring.fetch(context().ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('github_repos', () => {
  const github = () => new Octokit({ request: { fetch } });
  const config = parseConfig('search:\n  include: ["QA"]\n  max_age_days: 30\nsources:\n  github_repos: { enabled: true, repos: ["backend-br/vagas"] }\n');

  it('reads open issues since the age limit and maps title, labels and company', async () => {
    let since: string | null = null;
    server.use(
      http.get('https://api.github.com/repos/backend-br/vagas/issues', ({ request }) => {
        since = new URL(request.url).searchParams.get('since');
        return HttpResponse.json([...fixture('github-issues.json'), { number: 1, html_url: 'https://github.com/backend-br/vagas/pull/1', title: 'A pull request', created_at: '2026-10-01T00:00:00Z', pull_request: {} }]);
      }),
    );
    const { ctx } = context([], { config, github: github() });
    const jobs = (await githubRepos.fetch(ctx)).map((raw) => githubRepos.normalize(raw));

    expect(since).toBe('2026-09-15T12:00:00.000Z');
    expect(jobs).toHaveLength(3);
    const remote = jobs.find((job) => /Product Engineer/.test(job.title))!;
    expect(remote).toMatchObject({ company: 'JotPsych', workModel: 'remote', seniority: ['senior'], contracts: ['PJ'], applyUrl: 'https://github.com/backend-br/vagas/issues/12495' });
    const pleno = jobs.find((job) => /Backend Pleno/.test(job.title))!;
    expect(pleno).toMatchObject({ company: 'Mimix AI', title: 'Desenvolvedor(a) Backend Pleno - White Label e Plataforma', seniority: ['mid'] });
    const hybrid = jobs.find((job) => /Joinville/.test(job.locations.join()))!;
    expect(hybrid.locations).toEqual(['Joinville/SC']);
    expect(hybrid.workModel).toBe('hybrid');
    expect(hybrid.company).not.toBe('Unknown');
  });

  it('drops issues marked as closed jobs and warns about a repository that is not owner/name', async () => {
    server.use(
      http.get('https://api.github.com/repos/backend-br/vagas/issues', () =>
        HttpResponse.json([{ number: 5, html_url: 'https://github.com/backend-br/vagas/issues/5', title: '[VAGA FECHADA] QA na Acme', created_at: '2026-10-10T00:00:00Z' }]),
      ),
    );
    const { ctx, warnings } = context([], { config: parseConfig('sources:\n  github_repos: { enabled: true, repos: ["backend-br/vagas", "nonsense"] }\n'), github: github() });

    expect(await githubRepos.fetch(ctx)).toEqual([]);
    expect(warnings[0]).toMatch(/nonsense/);
  });

  it('fails without a GitHub client', async () => {
    await expect(githubRepos.fetch(context([], { config }).ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('jobicy', () => {
  function mock(onJobs?: (url: URL) => void) {
    server.use(
      http.get('https://jobicy.com/api/v2/remote-jobs', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('get') === 'locations') return HttpResponse.json(fixture('jobicy-locations.json'));
        onJobs?.(url);
        return HttpResponse.json(fixture('jobicy.json'));
      }),
    );
  }

  it('asks once per accepted region and include term, only for regions Jobicy lists', async () => {
    const queries: string[] = [];
    mock((url) => queries.push(`${url.searchParams.get('geo')}|${url.searchParams.get('tag')}|${url.searchParams.get('count')}`));
    const raws = await jobicy.fetch(context().ctx);

    expect(queries).toEqual(['anywhere|QA|100', 'anywhere|Quality|100', 'brazil|QA|100', 'brazil|Quality|100', 'latam|QA|100', 'latam|Quality|100']);
    expect(raws).toHaveLength(5);
  });

  it('keeps the posting page as the apply link and reads region, level and pay', async () => {
    mock();
    const jobs = (await jobicy.fetch(context().ctx)).map((raw) => jobicy.normalize(raw));
    const qa = jobs.find((job) => /^Semi Sr/.test(job.title))!;
    const manager = jobs.find((job) => /^Manager, Production/.test(job.title))!;
    const anywhere = jobs.find((job) => /Finnish/.test(job.title))!;

    expect(qa.applyUrl).toMatch(/^https:\/\/jobicy\.com\/jobs\/\d+-/);
    expect(qa.locations).toEqual(['Brazil']);
    expect(qa.seniority).toEqual(['senior']);
    expect(qa.workModel).toBe('remote');
    expect(manager.restrictions).toEqual(['LATAM', 'USA']);
    expect(manager.compensation).toBe('USD 3,000 / monthly');
    expect(manager.contracts).toEqual(['Contract']);
    expect(anywhere.restrictions).toEqual([]);
    expect(anywhere.locations).toEqual(['Worldwide']);
    expect(anywhere.seniority).toEqual(['junior']);
  });

  it('still searches when the list of locations cannot be read', async () => {
    const queries: string[] = [];
    server.use(
      http.get('https://jobicy.com/api/v2/remote-jobs', ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get('get') === 'locations') return new HttpResponse(null, { status: 404 });
        queries.push(String(url.searchParams.get('geo')));
        return HttpResponse.json(fixture('jobicy.json'));
      }),
    );
    const { ctx, warnings } = context();
    await jobicy.fetch(ctx);

    expect(new Set(queries)).toEqual(new Set(['brazil', 'latam', 'anywhere']));
    expect(warnings[0]).toMatch(/list of locations/);
  });

  it('fails when the response has no jobs list', async () => {
    server.use(
      http.get('https://jobicy.com/api/v2/remote-jobs', ({ request }) =>
        new URL(request.url).searchParams.get('get') ? HttpResponse.json(fixture('jobicy-locations.json')) : HttpResponse.json({ success: false }),
      ),
    );
    await expect(jobicy.fetch(context().ctx)).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('himalayas', () => {
  it('searches each include term, newest first, with the Brazil scope', async () => {
    const queries: string[] = [];
    server.use(
      http.get('https://himalayas.app/jobs/api/search', ({ request }) => {
        const url = new URL(request.url);
        queries.push(`${url.searchParams.get('q')}|${url.searchParams.get('country')}|${url.searchParams.get('sort')}`);
        return HttpResponse.json(fixture('himalayas.json'));
      }),
    );
    const { ctx } = context([], { now: new Date('2026-10-15T12:00:00Z') });
    const raws = await himalayas.fetch(ctx);

    expect(queries).toContain('QA|BR|recent');
    expect(queries).toContain('Quality|BR|recent');
    // the same postings come back for both terms but are de-duplicated by guid
    expect(raws).toHaveLength(new Set(raws.map((raw) => raw.guid)).size);
  });

  it('stops paging once a page reaches the age limit', async () => {
    const calls = vi.fn();
    server.use(
      http.get('https://himalayas.app/jobs/api/search', () => {
        calls();
        return HttpResponse.json(fixture('himalayas.json'));
      }),
    );
    const { ctx } = context([], { now: new Date('2027-06-01T00:00:00Z') }); // everything recorded is older than 15 days
    await himalayas.fetch(ctx);
    expect(calls).toHaveBeenCalledTimes(2); // one page per term
  });

  it('normalizes eligibility, seniority and the link back', async () => {
    const [first] = fixture('himalayas.json').jobs;
    const job = himalayas.normalize(first);
    expect(job.workModel).toBe('remote');
    expect(job.atsApply).toBe(false);
    expect(job.applyUrl).toContain('himalayas.app');
    expect(job.seniority).toContain('senior');
    expect(job.id).toMatch(/^himalayas:/);
  });
});

describe('freehire', () => {
  const SEARCH = 'https://freehire.me/api/v1/agent/jobs/search';

  it('searches titles in one OR query, scoped to the accepted regions and the age limit', async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get(SEARCH, ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json(fixture('freehire.json'));
      }),
    );
    const { ctx } = context();
    const raws = await freehire.fetch(ctx);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.get('q')).toBe('title:"QA" OR title:"Quality"');
    expect(seen[0]!.getAll('regions')).toEqual(['global']);
    expect(seen[0]!.getAll('countries')).toEqual(['br']);
    expect(seen[0]!.get('work_mode')).toBe('remote');
    expect(seen[0]!.get('posted_within_days')).toBe('15');
    expect(raws).toHaveLength(fixture('freehire.json').data.length);
  });

  it('drops postings whose apply link is a Telegram post', async () => {
    const [first, ...rest] = fixture('freehire.json').data;
    const telegram = { ...first, public_slug: 'tg-1', url: 'https://t.me/some_channel/580' };
    server.use(http.get(SEARCH, () => HttpResponse.json({ data: [telegram, first, ...rest] })));
    const raws = await freehire.fetch(context().ctx);

    expect(raws).toHaveLength(fixture('freehire.json').data.length);
    expect(raws.some((raw) => raw.public_slug === 'tg-1')).toBe(false);
  });

  it('follows the redirect of a posting without a url, only when it could become an issue', async () => {
    const [first] = fixture('freehire.json').data;
    const gated = (slug: string, title: string) => ({ ...first, public_slug: slug, title, url: '', apply_url: `https://freehire.me/api/v1/go/${slug}` });
    const followed: string[] = [];
    server.use(
      http.get(SEARCH, () => HttpResponse.json({ data: [gated('real', 'Senior QA'), gated('tg', 'QA Lead'), gated('broken', 'QA'), gated('other', 'Designer')] })),
      http.get('https://freehire.me/api/v1/go/:slug', ({ params }) => {
        followed.push(params.slug as string);
        if (params.slug === 'broken') return new HttpResponse(null, { status: 404 });
        const location = params.slug === 'tg' ? 'https://t.me/channel/1' : 'https://jobs.lever.co/acme/1';
        return new HttpResponse(null, { status: 302, headers: { location } });
      }),
    );
    const { ctx, warnings } = context([], { worthDetails: ({ title }) => title.includes('QA') });
    const raws = await freehire.fetch(ctx);

    expect(followed).toEqual(['real', 'tg', 'broken']);
    expect(raws.map((raw) => [raw.public_slug, raw.url])).toEqual([
      ['real', 'https://jobs.lever.co/acme/1'],
      ['other', 'https://freehire.me/api/v1/go/other'],
    ]);
    expect(warnings).toEqual(['freehire: 1 postings skipped (no apply link)']);
  });

  it('splits more than five include terms into several queries and pages until the total', async () => {
    const queries: string[] = [];
    const offsets: string[] = [];
    server.use(
      http.get(SEARCH, ({ request }) => {
        const params = new URL(request.url).searchParams;
        queries.push(params.get('q')!);
        offsets.push(params.get('offset')!);
        return HttpResponse.json({ data: fixture('freehire.json').data.slice(0, 1), meta: { total: 150 } });
      }),
    );
    const { ctx } = context([], {
      config: parseConfig('search: { include: ["a", "b", "c", "d", "e", "f"] }\neligibility: { accept_regions: [latam] }'),
    });
    await freehire.fetch(ctx);

    expect(queries.map((q) => q.split(' OR ').length)).toEqual([5, 5, 1, 1]);
    expect(offsets).toEqual(['0', '100', '0', '100']);
  });

  it('fails the source when the response format changes', async () => {
    server.use(http.get(SEARCH, () => HttpResponse.json({ jobs: [] })));
    await expect(freehire.fetch(context().ctx)).rejects.toBeInstanceOf(SchemaError);
  });

  it('normalizes a posting open to Brazil, dropping the tracking parameters', () => {
    const job = freehire.normalize(fixture('freehire.json').data[0]);
    expect(job.id).toMatch(/^freehire:media-hero:[0-9a-f]{8}$/);
    expect(job.atsApply).toBe(false);
    expect(job.workModel).toBe('remote');
    expect(job.restrictions).toEqual(['BR']);
    expect(job.applyUrl).not.toContain('utm_');
    expect(checkEligibility(job, ['worldwide', 'latam', 'brazil'], []).ok).toBe(true);
  });

  it('rejects a posting open to a single other country even when the region is LATAM', () => {
    const job = freehire.normalize(fixture('freehire.json').data[2]);
    expect(job.restrictions).toEqual(['CR']);
    expect(checkEligibility(job, ['worldwide', 'latam', 'brazil'], []).ok).toBe(false);
  });

  it('uses the location text, not the region facet, when there are no countries', () => {
    const latam = freehire.normalize(fixture('freehire.json').data[3]);
    expect(latam.restrictions).toEqual([]);
    expect(checkEligibility(latam, ['latam'], []).ok).toBe(true);

    const abroad = freehire.normalize({ ...fixture('freehire.json').data[3], location: 'India', regions: ['global'] });
    expect(checkEligibility(abroad, ['worldwide', 'latam', 'brazil'], []).ok).toBe(false);

    const unlocated = freehire.normalize({ ...fixture('freehire.json').data[3], location: null, regions: ['global'] });
    expect(unlocated.restrictions).toEqual(['Worldwide']);
  });

  it('keeps the stated compensation and level', () => {
    const job = freehire.normalize(fixture('freehire.json').data[5]);
    expect(job.compensation).toBe('USD 5,000 – 6,000 / month');
    expect(job.currency).toBe('USD');
  });
});

describe('getonbrd', () => {
  const CATEGORY = 'https://www.getonbrd.com/api/v0/categories/sysadmin-devops-qa/jobs';

  it('reads the category and drops postings that are remote only for residents of an unnamed country', async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get(CATEGORY, ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json(fixture('getonbrd.json'));
      }),
    );
    const raws = await getonbrd.fetch(context().ctx);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.get('expand[]')).toBe('company');
    expect(raws.map((raw) => raw.attributes.remote_modality)).toEqual(['hybrid', 'fully_remote']);
  });

  it('fails the source when the format changes', async () => {
    server.use(http.get(CATEGORY, () => HttpResponse.json({ jobs: [] })));
    await expect(getonbrd.fetch(context().ctx)).rejects.toBeInstanceOf(SchemaError);
  });

  it('normalizes a fully remote senior posting', () => {
    const job = getonbrd.normalize(fixture('getonbrd.json').data[2]);
    expect(job.id).toMatch(/^getonbrd:[a-z0-9-]+:[0-9a-f]{8}$/);
    expect(job.workModel).toBe('remote');
    expect(job.seniority).toEqual(['senior']);
    expect(job.restrictions).toEqual([]);
    expect(job.applyUrl).toContain('https://www.getonbrd.com/jobs/');
    expect(job.postedAt).toMatch(/^2026-/);
    expect(checkEligibility(job, ['worldwide', 'latam', 'brazil'], []).ok).toBe(true);
  });

  it('keeps the country of a hybrid posting, which only passes when its region is accepted', () => {
    const job = getonbrd.normalize(fixture('getonbrd.json').data[0]);
    expect(job.workModel).toBe('hybrid');
    expect(job.restrictions).toEqual(['Chile']);
    expect(checkEligibility(job, ['worldwide', 'brazil'], []).ok).toBe(false);
  });
});

describe('linkedin', () => {
  const SEARCH = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
  const DETAIL = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/:id';
  const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
  const linkedinConfig = parseConfig(`
search:
  include: ["QA", "Quality"]
  seniority: [senior]
  exclude_companies: ["BairesDev"]
eligibility:
  accept_regions: [worldwide, brazil]
sources:
  linkedin: { enabled: true, delay_ms: 0, locations: ["Brazil"], queries: ["QA"] }
`);

  function mock(detail: (id: string) => Response | undefined = () => undefined) {
    const searches: URLSearchParams[] = [];
    const details: string[] = [];
    server.use(
      http.get(SEARCH, ({ request }) => {
        searches.push(new URL(request.url).searchParams);
        return new HttpResponse(text('linkedin-search.html'));
      }),
      http.get(DETAIL, ({ params }) => {
        details.push(params.id as string);
        return detail(params.id as string) ?? new HttpResponse(text('linkedin-detail.html'));
      }),
    );
    return { searches, details };
  }

  function linkedinContext(overrides: Partial<FetchContext> = {}) {
    const filter = createFilter(linkedinConfig);
    return context([], { config: linkedinConfig, worthDetails: (candidate) => filter.worthDetails(candidate), ...overrides });
  }

  it('asks for remote Mid-Senior jobs of the last few days and reads the detail only of cards that pass the cheap filters', async () => {
    const { searches, details } = mock();
    const raws = await linkedin.fetch(linkedinContext().ctx);

    expect(searches).toHaveLength(1);
    expect(Object.fromEntries(searches[0]!)).toMatchObject({ keywords: 'QA', location: 'Brazil', f_WT: '2', f_E: '4', f_TPR: 'r172800' });
    // BairesDev is an excluded company and "Product Manager" matches no search term
    expect(details).toEqual(['4400000001', '4400000004']);
    expect(raws[0]).toMatchObject({
      id: '4400000001',
      title: 'QA Engineer & Automation',
      company: 'Acme Software',
      location: 'São Paulo, São Paulo, Brazil',
      date: '2026-10-14',
      level: 'Mid-Senior level',
    });
    expect(raws[0]!.description).toContain('fully remote, open to people living in Brazil');
    expect(raws[0]!.description).toContain('• Build and maintain Playwright suites');
  });

  it('skips the detail of a job whose link already has an issue', async () => {
    const { details } = mock();
    await linkedin.fetch(linkedinContext({ isKnownUrl: (url) => url === 'https://www.linkedin.com/jobs/view/4400000004' }).ctx);
    expect(details).toEqual(['4400000001']);
  });

  it('keeps what it read when LinkedIn answers 429', async () => {
    mock((id) => (id === '4400000004' ? new HttpResponse(null, { status: 429 }) : undefined));
    const { ctx, warnings } = linkedinContext();
    const raws = await linkedin.fetch(ctx);

    expect(raws.map((raw) => raw.id)).toEqual(['4400000001']);
    expect(warnings.some((warning) => warning.includes('rate limited'))).toBe(true);
  });

  it('retries once after a 429 and keeps the details read before a later search is refused', async () => {
    let searches = 0;
    server.use(
      http.get(SEARCH, () => (++searches === 1 ? new HttpResponse(text('linkedin-search.html')) : new HttpResponse(null, { status: 429 }))),
      http.get(DETAIL, () => new HttpResponse(text('linkedin-detail.html'))),
    );
    const config = { ...linkedinConfig, sources: { linkedin: { enabled: true, delay_ms: 0, locations: ['Brazil', 'Worldwide'], queries: ['QA'] } } };
    const { ctx } = linkedinContext({ config, http: createHttpClient({ retries: 0 }) });
    const raws = await linkedin.fetch(ctx);

    expect(searches).toBe(3);
    expect(raws.map((raw) => raw.id)).toEqual(['4400000001', '4400000004']);
  });

  it('fails the source when the cards change shape', async () => {
    server.use(http.get(SEARCH, () => new HttpResponse('<li data-entity-urn="urn:li:jobPosting:4400000009"></li>')));
    await expect(linkedin.fetch(linkedinContext().ctx)).rejects.toBeInstanceOf(SchemaError);
  });

  it('normalizes a remote Mid-Senior posting in Brazil', async () => {
    mock();
    const [raw] = await linkedin.fetch(linkedinContext().ctx);
    const job = linkedin.normalize(raw!);

    expect(job.id).toMatch(/^linkedin:acme-software:[0-9a-f]{8}$/);
    expect(job.workModel).toBe('remote');
    expect(job.seniority).toEqual(['senior']);
    expect(job.applyUrl).toBe('https://www.linkedin.com/jobs/view/4400000001');
    expect(job.postedAt).toBe('2026-10-14T00:00:00.000Z');
    expect(createFilter(linkedinConfig).check(job, new Date('2026-10-16T12:00:00Z'))).toEqual({ ok: true });
  });

  it('reads the level of the detail page and counts an unknown level as senior', () => {
    const base = { id: '1', title: 'QA Engineer', company: 'Acme', location: 'Brazil', date: '2026-10-14', description: 'Remote role.' };
    expect(linkedin.normalize({ ...base, level: 'Entry level' }).seniority).toEqual(['junior']);
    expect(linkedin.normalize({ ...base, level: 'Director' }).seniority).toEqual(['lead']);
    expect(linkedin.normalize({ ...base, level: 'Not Applicable' }).seniority).toEqual(['senior']);
    expect(linkedin.normalize(base).seniority).toEqual(['senior']);
  });

  it('opens a posting located abroad only when a sentence about remote work names an accepted region', () => {
    const base = { id: '2', title: 'Senior QA Analyst', company: 'Globex', location: 'Toronto, Ontario, Canada', date: '2026-10-14', level: 'Mid-Senior level' };
    const check = (description: string) =>
      createFilter(linkedinConfig).check(linkedin.normalize({ ...base, description }), new Date('2026-10-16T12:00:00Z')).ok;

    expect(check('This role is fully remote and open to candidates in Latin America.')).toBe(true);
    expect(check('Our customers worldwide rely on us. Join the Toronto office, three days a week.')).toBe(false);
    expect(check('Remote role. You must reside in Canada and be authorized to work in Canada. Brazil is not an option.')).toBe(false);
  });
});

describe('http client', () => {
  it('retries on 429 honouring Retry-After and gives up after the retries', async () => {
    let calls = 0;
    server.use(
      http.get('https://example.test/data', () => {
        calls++;
        return calls < 3 ? new HttpResponse(null, { status: 429, headers: { 'Retry-After': '0' } }) : HttpResponse.json({ ok: true });
      }),
    );
    expect(await createHttpClient({ backoffMs: 1 }).getJson('https://example.test/data')).toEqual({ ok: true });
    expect(calls).toBe(3);

    server.use(http.get('https://example.test/down', () => new HttpResponse(null, { status: 503 })));
    await expect(createHttpClient({ backoffMs: 1, retries: 1 }).getJson('https://example.test/down')).rejects.toThrow('HTTP 503');
  });

  it('identifies the project in the User-Agent', async () => {
    server.use(
      http.get('https://example.test/ua', ({ request }) => HttpResponse.json({ ua: request.headers.get('user-agent') })),
    );
    const body = (await createHttpClient().getJson('https://example.test/ua')) as { ua: string };
    expect(body.ua).toContain('job-radar');
  });
});

describe('lever EU region', () => {
  it('reads boards written as an EU url from api.eu.lever.co', async () => {
    server.use(http.get('https://api.eu.lever.co/v0/postings/lever', () => HttpResponse.json(fixture('lever-eu.json'))));
    const { ctx } = context([], { companies: [{ slug: 'https://jobs.eu.lever.co/lever', url: 'https://jobs.eu.lever.co/lever' }] });
    const raws = await lever.fetch(ctx);
    const job = lever.normalize(raws[0]!);
    expect(raws).toHaveLength(2);
    expect(job.applyUrl).toMatch(/^https:\/\/jobs\.eu\.lever\.co\/lever\//);
    expect(job.id).toMatch(/^lever:lever:/);
    expect(job.company).toBe('Lever');
  });
});

describe('greenhouse light mode', () => {
  const list = fixture('greenhouse-list.json');
  const detail = fixture('greenhouse-detail.json');

  it('lists titles first and fetches the detail, with pay ranges, only for postings that could pass', async () => {
    const details: string[] = [];
    const [first, second, third] = list.jobs;
    server.use(
      http.get('https://boards-api.greenhouse.io/v1/boards/gitlab/jobs', ({ request }) => {
        expect(new URL(request.url).searchParams.has('content')).toBe(false);
        return HttpResponse.json({ jobs: [{ ...first, title: 'Senior QA Engineer' }, { ...second, title: 'Baker' }, { ...third, title: 'QA Lead' }] });
      }),
      http.get('https://boards-api.greenhouse.io/v1/boards/gitlab/jobs/:id', ({ params, request }) => {
        expect(new URL(request.url).searchParams.get('pay_transparency')).toBe('true');
        details.push(String(params.id));
        return HttpResponse.json({ ...detail, id: Number(params.id), title: 'Senior QA Engineer' });
      }),
    );
    const { ctx } = context([], { companies: [{ slug: 'gitlab', light: true }], isKnownUrl: (url) => url === third.absolute_url });
    const raws = await greenhouse.fetch(ctx);
    expect(raws).toHaveLength(3);
    expect(details).toEqual([String(first.id)]);
    expect(greenhouse.normalize(raws[0]!).compensation).toBe('USD 90,000 – 130,000');
  });

  it('keeps content=true for companies from companies.yml', async () => {
    server.use(
      http.get('https://boards-api.greenhouse.io/v1/boards/gitlab/jobs', ({ request }) => {
        expect(new URL(request.url).searchParams.get('content')).toBe('true');
        return HttpResponse.json(list);
      }),
    );
    expect(await greenhouse.fetch(context(['gitlab']).ctx)).toHaveLength(list.jobs.length);
  });
});
