import { describe, expect, it } from 'vitest';
import { renderIssueBody } from '../src/github/issue-body.js';
import { describedIssues, findNearDuplicate } from '../src/pipeline/near-duplicate.js';

const POSTING =
  'The Quality Assurance Engineer is responsible for validating the quality, functionality and performance of platform applications. ' +
  'You will design, implement and execute test cases, automate tests and report defects to ensure the delivery of high quality software. ' +
  'Requirements: five years of hands-on experience in software testing, REST and SOAP API testing, and familiarity with Agile and Scrum.';

const OTHER_POSTING =
  'We are a fintech building payment products for small businesses in Latin America. As a QA engineer you will own the test strategy ' +
  'of the checkout squad, write Playwright suites, review pull requests and pair with developers on contract tests for our public API. ' +
  'We value curiosity, clear writing and ownership of production quality.';

function issue(number: number, title: string, description: string) {
  const body = renderIssueBody({ applyUrl: 'https://example.com/apply', location: 'Remote', source: 'alpha', excerpt: '', fullDescription: description, markerId: `x:${number}` });
  return { number, title, body };
}

describe('near duplicates', () => {
  it('points to the issue with the same role and nearly the same description under another company name', () => {
    const known = describedIssues([issue(457, '[evorait-us] ServiceNow QA Engineer', POSTING)]);
    const match = findNearDuplicate({ title: 'ServiceNow QA Engineer', description: `Who We Are\n\n${POSTING}\n\nWhat We Offer: remote work.` }, known);
    expect(match?.issue).toBe(457);
    expect(match!.similarity).toBeGreaterThan(0.75);
  });

  it('ignores the same role with a different description', () => {
    const known = describedIssues([issue(10, '[Acme] Senior QA Engineer', POSTING)]);
    expect(findNearDuplicate({ title: 'Senior QA Engineer', description: OTHER_POSTING }, known)).toBeUndefined();
  });

  it('ignores the same description under a different role', () => {
    const known = describedIssues([issue(10, '[Acme] Senior QA Engineer', POSTING)]);
    expect(findNearDuplicate({ title: 'QA Lead', description: POSTING }, known)).toBeUndefined();
  });

  it('never compares descriptions too short to tell jobs apart', () => {
    const known = describedIssues([issue(10, '[Acme] Senior QA Engineer', 'Remote QA role. Apply now.')]);
    expect(findNearDuplicate({ title: 'Senior QA Engineer', description: 'Remote QA role. Apply now.' }, known)).toBeUndefined();
  });

  it('skips issues without a stored description or a [Company] title', () => {
    expect(describedIssues([{ number: 1, title: '[Acme] QA', body: 'no details' }, issue(2, 'QA without company', POSTING)])).toEqual([]);
  });
});
