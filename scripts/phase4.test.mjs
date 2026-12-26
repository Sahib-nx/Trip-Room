import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase4-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function loadTsModule(relativePath) {
  const fullPath = resolve(process.cwd(), relativePath);
  const source = readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
    fileName: fullPath,
  });
  const baseName = relativePath.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs');
  const outPath = join(tempDir, baseName);
  writeFileSync(outPath, transpiled.outputText, 'utf8');
  return require(outPath);
}

const money = loadTsModule('src/features/expenses/money.ts');

describe('Phase 4 integer paise parsing & formatting', () => {
  it('parses valid rupee strings into exact integer paise without floats', () => {
    assert.equal(money.parseRupeesToPaise('100'), 10000);
    assert.equal(money.parseRupeesToPaise('10.5'), 1050);
    assert.equal(money.parseRupeesToPaise('10.05'), 1005);
    assert.equal(money.parseRupeesToPaise('19.99'), 1999);
    assert.equal(money.parseRupeesToPaise('₹1,250.75'), 125075);
    assert.equal(money.parseRupeesToPaise('0', { allowZero: true }), 0);
  });

  it('rejects invalid, negative, zero (when disallowed), and >2 decimal inputs', () => {
    assert.equal(money.parseRupeesToPaise(''), null);
    assert.equal(money.parseRupeesToPaise('0'), null);
    assert.equal(money.parseRupeesToPaise('-10'), null);
    assert.equal(money.parseRupeesToPaise('10.005'), null);
    assert.equal(money.parseRupeesToPaise('abc'), null);
  });

  it('formats paise with Indian digit grouping and signs', () => {
    assert.equal(money.formatPaise(0), '₹0.00');
    assert.equal(money.formatPaise(1005), '₹10.05');
    assert.equal(money.formatPaise(12345678), '₹1,23,456.78');
    assert.equal(money.formatPaise(-45050), '-₹450.50');
    assert.equal(money.formatPaise(5000, { signed: true }), '+₹50.00');
    assert.equal(money.formatPaise(10000000, { trimZeroPaise: true }), '₹1,00,000');
    assert.equal(money.formatPaise(0, { trimZeroPaise: true }), '₹0');
    assert.equal(money.formatPaise(10050, { trimZeroPaise: true }), '₹100.50');
    assert.equal(money.formatPaise(-50000, { trimZeroPaise: true }), '-₹500');
  });
});

describe('Phase 4 equal split calculations', () => {
  it('splits evenly when divisible', () => {
    const res = money.computeEqualSplits(9000, ['u3', 'u1', 'u2']);
    assert.deepEqual(res, [
      { user_id: 'u1', amount_paise: 3000 },
      { user_id: 'u2', amount_paise: 3000 },
      { user_id: 'u3', amount_paise: 3000 },
    ]);
  });

  it('distributes 1 leftover paisa deterministically in ascending user_id order', () => {
    const a = money.computeEqualSplits(10000, ['u3', 'u1', 'u2']);
    const b = money.computeEqualSplits(10000, ['u2', 'u3', 'u1']);
    assert.deepEqual(a, b);
    assert.deepEqual(a, [
      { user_id: 'u1', amount_paise: 3334 },
      { user_id: 'u2', amount_paise: 3333 },
      { user_id: 'u3', amount_paise: 3333 },
    ]);
    assert.equal(a.reduce((sum, x) => sum + x.amount_paise, 0), 10000);
  });

  it('distributes 2 leftover paise to the first two sorted user_ids', () => {
    const res = money.computeEqualSplits(101, ['c', 'a', 'b']);
    assert.deepEqual(res, [
      { user_id: 'a', amount_paise: 34 },
      { user_id: 'b', amount_paise: 34 },
      { user_id: 'c', amount_paise: 33 },
    ]);
  });

  it('handles duplicate member ids and 1-paisa split across 3 people', () => {
    const res = money.computeEqualSplits(1, ['b', 'a', 'a', 'c']);
    assert.deepEqual(res, [
      { user_id: 'a', amount_paise: 1 },
      { user_id: 'b', amount_paise: 0 },
      { user_id: 'c', amount_paise: 0 },
    ]);
  });
});

describe('Phase 4 custom split validation', () => {
  it('accepts exact sums including zero shares', () => {
    const res = money.validateCustomSplits(10000, [
      { user_id: 'a', amount_paise: 7000 },
      { user_id: 'b', amount_paise: 3000 },
      { user_id: 'c', amount_paise: 0 },
    ]);
    assert.equal(res.valid, true);
    assert.equal(res.differencePaise, 0);
    assert.equal(res.error, null);
  });

  it('rejects splits off by even 1 paisa (under or over)', () => {
    const under = money.validateCustomSplits(10000, [
      { user_id: 'a', amount_paise: 5000 },
      { user_id: 'b', amount_paise: 4999 },
    ]);
    assert.equal(under.valid, false);
    assert.equal(under.differencePaise, 1);
    assert.match(under.error, /short by ₹0.01/);

    const over = money.validateCustomSplits(10000, [
      { user_id: 'a', amount_paise: 5000 },
      { user_id: 'b', amount_paise: 5001 },
    ]);
    assert.equal(over.valid, false);
    assert.equal(over.differencePaise, -1);
    assert.match(over.error, /exceed total by ₹0.01/);
  });

  it('rejects empty member list or negative share', () => {
    assert.equal(money.validateCustomSplits(100, []).valid, false);
    assert.equal(
      money.validateCustomSplits(100, [{ user_id: 'a', amount_paise: -5 }]).valid,
      false
    );
  });
});

describe('Phase 4 summary & negative kitty calculations', () => {
  it('computes trip total, my share, kitty balance, and excludes soft-deleted rows', () => {
    const summary = money.computeTripFinanceSummary(
      [
        {
          amount_paise: 10000,
          payment_source: 'member',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'me', amount_paise: 5000 },
            { user_id: 'bob', amount_paise: 5000 },
          ],
        },
        {
          amount_paise: 8000,
          payment_source: 'kitty',
          kitty_holder_id: 'alice',
          deleted_at: null,
          splits: [
            { user_id: 'me', amount_paise: 4000 },
            { user_id: 'alice', amount_paise: 4000 },
          ],
        },
        {
          // Soft-deleted row must be ignored in summary
          amount_paise: 99999,
          payment_source: 'kitty',
          kitty_holder_id: 'alice',
          deleted_at: '2026-12-25T10:00:00Z',
          splits: [{ user_id: 'me', amount_paise: 99999 }],
        },
      ],
      [
        { holder_id: 'alice', amount_paise: 5000, deleted_at: null },
        { holder_id: 'alice', amount_paise: 9999, deleted_at: '2026-12-25T10:00:00Z' },
      ],
      'me'
    );

    assert.equal(summary.tripTotalPaise, 18000);
    assert.equal(summary.mySharePaise, 9000);
    assert.equal(summary.kittyContributedPaise, 5000);
    assert.equal(summary.kittySpentPaise, 8000);
    assert.equal(summary.kittyRemainingPaise, -3000);
    assert.equal(summary.holderRemainingPaise.alice, -3000);
  });
});

describe('Phase 4 split default & payer warning helpers', () => {
  it('defaults member-paid expenses to only the person adding, and kitty to all members', () => {
    assert.deepEqual(
      money.getDefaultSplitMemberIds({
        paymentSource: 'member',
        adderUserId: 'devcraft',
        memberIds: ['devcraft', 'sahib_06', 'asha'],
      }),
      ['devcraft']
    );

    assert.deepEqual(
      money.getDefaultSplitMemberIds({
        paymentSource: 'kitty',
        adderUserId: 'devcraft',
        memberIds: ['devcraft', 'sahib_06', 'asha'],
      }),
      ['devcraft', 'sahib_06', 'asha']
    );

    // Fallback if adderUserId is null
    assert.deepEqual(
      money.getDefaultSplitMemberIds({
        paymentSource: 'member',
        adderUserId: null,
        memberIds: ['devcraft', 'sahib_06'],
      }),
      ['devcraft']
    );
  });

  it('flags solo selection ("only you" vs "only other") and different-payer debt warning', () => {
    assert.deepEqual(
      money.getSplitNoticeState({
        selectedIds: ['devcraft'],
        adderUserId: 'devcraft',
        paymentSource: 'member',
        paidBy: 'devcraft',
      }),
      {
        soloKind: 'only_you',
        soloMemberId: 'devcraft',
        differentPayer: false,
        createsDebt: false,
      }
    );

    // Different payer with adder selected -> warns that this creates a debt
    assert.deepEqual(
      money.getSplitNoticeState({
        selectedIds: ['devcraft'],
        adderUserId: 'devcraft',
        paymentSource: 'member',
        paidBy: 'sahib_06',
      }),
      {
        soloKind: 'only_you',
        soloMemberId: 'devcraft',
        differentPayer: true,
        createsDebt: true,
      }
    );

    // Different payer with only payer selected -> differentPayer true, createsDebt false
    assert.deepEqual(
      money.getSplitNoticeState({
        selectedIds: ['sahib_06'],
        adderUserId: 'devcraft',
        paymentSource: 'member',
        paidBy: 'sahib_06',
      }),
      {
        soloKind: 'only_other',
        soloMemberId: 'sahib_06',
        differentPayer: true,
        createsDebt: false,
      }
    );

    // Shared across 2 members, no solo notice
    assert.deepEqual(
      money.getSplitNoticeState({
        selectedIds: ['devcraft', 'sahib_06'],
        adderUserId: 'devcraft',
        paymentSource: 'member',
        paidBy: 'devcraft',
      }),
      {
        soloKind: null,
        soloMemberId: null,
        differentPayer: false,
        createsDebt: false,
      }
    );

    // Kitty expense never triggers differentPayer debt warning
    assert.deepEqual(
      money.getSplitNoticeState({
        selectedIds: ['devcraft', 'sahib_06'],
        adderUserId: 'devcraft',
        paymentSource: 'kitty',
        paidBy: null,
      }),
      {
        soloKind: null,
        soloMemberId: null,
        differentPayer: false,
        createsDebt: false,
      }
    );
  });
});

describe('Simplified expense flow: validatePartPayment', () => {
  const base = {
    enabled: true,
    memberId: 'friend',
    partAmountPaise: 50000,
    expenseAmountPaise: 300000,
    payerUserId: 'me',
    currentUserId: 'me',
    isPersonal: false,
    paymentSource: 'member',
    isOffline: false,
  };

  it('allows disabled, partial cash, and full expense amount', () => {
    assert.equal(money.validatePartPayment({ ...base, enabled: false, partAmountPaise: null }).valid, true);
    assert.equal(money.validatePartPayment(base).valid, true);
    assert.equal(money.validatePartPayment({ ...base, partAmountPaise: 300000 }).valid, true);
  });

  it('rejects <= 0, > expense amount, offline, kitty, personal, non-payer, and self/missing member', () => {
    assert.equal(money.validatePartPayment({ ...base, partAmountPaise: null }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, partAmountPaise: 0 }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, partAmountPaise: -100 }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, partAmountPaise: 300001 }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, isOffline: true }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, paymentSource: 'kitty' }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, isPersonal: true }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, payerUserId: 'friend' }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, memberId: null }).valid, false);
    assert.equal(money.validatePartPayment({ ...base, memberId: 'me' }).valid, false);
  });
});

describe('Expenses summary: "I spent" own-pocket calculation', () => {
  it('I add ₹2,000 with 2 members: total ₹2,000, I spent ₹2,000, my share ₹1,000', () => {
    const res = money.computeTripFinanceSummary(
      [
        {
          amount_paise: 200000,
          payment_source: 'member',
          paid_by: 'me',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'me', amount_paise: 100000 },
            { user_id: 'friend', amount_paise: 100000 },
          ],
        },
      ],
      [],
      'me',
      []
    );
    assert.equal(res.tripTotalPaise, 200000);
    assert.equal(res.mySpentPaise, 200000);
    assert.equal(res.mySharePaise, 100000);
  });

  it('Friend gives me ₹500 confirmed: total ₹2,000, I spent ₹1,500, my share ₹1,000', () => {
    const res = money.computeTripFinanceSummary(
      [
        {
          amount_paise: 200000,
          payment_source: 'member',
          paid_by: 'me',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'me', amount_paise: 100000 },
            { user_id: 'friend', amount_paise: 100000 },
          ],
        },
      ],
      [],
      'me',
      [
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 50000, status: 'confirmed' },
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 30000, status: 'pending' },
      ]
    );
    assert.equal(res.tripTotalPaise, 200000);
    assert.equal(res.mySpentPaise, 150000);
    assert.equal(res.mySharePaise, 100000);
  });

  it('counts personal expenses, my kitty contributions, and cash given; excludes held kitty money', () => {
    const res = money.computeTripFinanceSummary(
      [
        {
          // Personal expense paid by me: counts in total, I spent, and my share
          amount_paise: 40000,
          payment_source: 'member',
          paid_by: 'me',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [{ user_id: 'me', amount_paise: 40000 }],
        },
        {
          // Paid from kitty that I HOLD (contributed by friend): must NOT count in I spent
          amount_paise: 200000,
          payment_source: 'kitty',
          paid_by: null,
          kitty_holder_id: 'me',
          deleted_at: null,
          splits: [
            { user_id: 'me', amount_paise: 100000 },
            { user_id: 'friend', amount_paise: 100000 },
          ],
        },
      ],
      [
        // Friend contributed ₹3,000 held by me -> NOT my pocket
        { contributor_id: 'friend', holder_id: 'me', amount_paise: 300000, deleted_at: null },
        // I contributed ₹1,000 held by friend -> IS my pocket
        { contributor_id: 'me', holder_id: 'friend', amount_paise: 100000, deleted_at: null },
      ],
      'me',
      [
        // I gave ₹250 cash to friend -> IS my pocket
        { from_user_id: 'me', to_user_id: 'friend', amount_paise: 25000, status: 'confirmed' },
        // Rejected/cancelled ignored
        { from_user_id: 'me', to_user_id: 'friend', amount_paise: 99900, status: 'rejected' },
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 99900, status: 'cancelled' },
      ]
    );
    assert.equal(res.tripTotalPaise, 240000);
    // 40000 (personal) + 100000 (my kitty contribution) + 25000 (cash given) = 165000
    assert.equal(res.mySpentPaise, 165000);
    // 40000 (personal) + 100000 (kitty expense share) = 140000
    assert.equal(res.mySharePaise, 140000);
  });
});
