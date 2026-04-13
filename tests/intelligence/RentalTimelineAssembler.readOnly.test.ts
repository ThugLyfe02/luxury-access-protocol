/**
 * Phase O.1 — read-only structural scan.
 *
 * The strongest guarantee the intelligence layer gives operators is that
 * reading the timeline cannot change state. Narrowed reader ports make
 * mutation a compile error for missing methods — this test backstops
 * that by scanning the source for any forbidden mutation tokens, so even
 * a future edit that imports a concrete repository directly would fail
 * the suite before reaching review.
 *
 * Scope:
 *   - src/application/intelligence/**
 *   - src/http/routes/operatorIntelligenceRoutes.ts
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectFiles(full, acc);
    else if (st.isFile() && (full.endsWith('.ts') || full.endsWith('.tsx'))) acc.push(full);
  }
  return acc;
}

const REPO_ROOT = join(__dirname, '..', '..');
const INTELLIGENCE_DIR = join(REPO_ROOT, 'src', 'application', 'intelligence');
const ROUTE_FILE = join(REPO_ROOT, 'src', 'http', 'routes', 'operatorIntelligenceRoutes.ts');

/**
 * Forbidden substrings. These cover every mutation entrypoint that
 * currently exists across Rental, OutboxEvent, and ReconciliationFinding,
 * plus repository/save methods that would imply persistence.
 */
const FORBIDDEN_TOKENS: ReadonlyArray<string> = [
  // Persistence
  '.save(',
  '.saveWithVersionCheck(',
  '.delete(',
  '.deleteById(',
  // Rental mutations
  'Rental.create(',
  'releaseFunds(',
  'markRefunded(',
  'markPaymentCaptured(',
  'markPaymentAuthorized(',
  'markDisputed(',
  'resolveDispute(',
  'restoreToCaptured(',
  'startExternalPayment(',
  'confirmReturn(',
  // OutboxEvent mutations
  'OutboxEvent.create(',
  'acquireLease(',
  'markSucceeded(',
  'markFailed(',
  'retryFromDeadLetter(',
  'releaseStaleLease(',
  // ReconciliationFinding mutations
  'ReconciliationFinding.create(',
  'acknowledge(',
  'markRepaired(',
  'suppress(',
  'escalate(',
  // Audit sink mutations (we only read via AuditLog.entries())
  '.record(',
  'AuditLog(',
  // Provider writes
  'paymentProvider.',
  'PaymentProvider',
];

function scanFile(path: string): string[] {
  const src = readFileSync(path, 'utf8');
  // Strip block comments, line comments, and string literals so tokens
  // inside doc-blocks or descriptive strings do not trigger false positives.
  const stripped = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
  const hits: string[] = [];
  for (const token of FORBIDDEN_TOKENS) {
    if (stripped.includes(token)) hits.push(token);
  }
  return hits;
}

describe('Operator intelligence layer — read-only structural scan', () => {
  it('src/application/intelligence/** contains no mutation tokens', () => {
    const files = collectFiles(INTELLIGENCE_DIR);
    expect(files.length).toBeGreaterThan(0);
    const offenders: { file: string; tokens: string[] }[] = [];
    for (const f of files) {
      const tokens = scanFile(f);
      if (tokens.length > 0) offenders.push({ file: f, tokens });
    }
    expect(offenders).toEqual([]);
  });

  it('operatorIntelligenceRoutes.ts contains no mutation tokens', () => {
    const tokens = scanFile(ROUTE_FILE);
    expect(tokens).toEqual([]);
  });

  it('intelligence layer imports no concrete repository, provider, or audit sink', () => {
    const files = collectFiles(INTELLIGENCE_DIR);
    const forbiddenImportMatchers: RegExp[] = [
      /infrastructure\/repositories\//,
      /infrastructure\/providers\//,
      /application\/audit\/AuditLog(?!Entry)/,
      /infrastructure\/audit\//,
      /domain\/interfaces\/PaymentProvider/,
    ];
    const offenders: { file: string; matches: string[] }[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const matches: string[] = [];
      for (const m of forbiddenImportMatchers) {
        if (m.test(src)) matches.push(m.source);
      }
      if (matches.length > 0) offenders.push({ file: f, matches });
    }
    expect(offenders).toEqual([]);
  });
});
