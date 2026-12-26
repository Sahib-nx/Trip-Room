import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import ts from 'typescript';

const tempDir = mkdtempSync(join(tmpdir(), 'triproom-phase5-tests-'));
const require = createRequire(import.meta.url);

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function transpileToTemp(relativePath) {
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
  return outPath;
}

// Transpile money.ts first and patch relative import in balances.ts so Node can load it cleanly.
const moneyPath = transpileToTemp('src/features/expenses/money.ts');
const balancesSrc = readFileSync(
  resolve(process.cwd(), 'src/features/balances/balances.ts'),
  'utf8'
).replace("'../expenses/money'", JSON.stringify(moneyPath));
const balancesOut = join(tempDir, 'balances.cjs');
writeFileSync(
  balancesOut,
  ts.transpileModule(balancesSrc, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
  }).outputText,
  'utf8'
);

const balances = require(balancesOut);

function sumBalances(map) {
  return Object.values(map).reduce((acc, v) => acc + v, 0);
}

describe('Phase 5 net balance calculation (integer paise)', () => {
  it('calculates member-paid equal & custom splits with zero-sum invariant', () => {
    const map = balances.computeNetBalances({
      memberIds: ['a', 'b', 'c'],
      expenses: [
        {
          amount_paise: 10000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'a', amount_paise: 3334 },
            { user_id: 'b', amount_paise: 3333 },
            { user_id: 'c', amount_paise: 3333 },
          ],
        },
        {
          amount_paise: 5000,
          payment_source: 'member',
          paid_by: 'b',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'a', amount_paise: 2000 },
            { user_id: 'c', amount_paise: 3000 },
          ],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });

    assert.equal(map.a, 10000 - 3334 - 2000); // +4666
    assert.equal(map.b, 5000 - 3333); // +1667
    assert.equal(map.c, -3333 - 3000); // -6333
    assert.equal(sumBalances(map), 0);
  });

  it('handles kitty contributions (same & different holder), kitty expenses, and overspent kitty', () => {
    const map = balances.computeNetBalances({
      memberIds: ['a', 'b', 'c'],
      expenses: [
        {
          // Holder 'a' spent ₹900 from kitty (overspending ₹500 kitty by ₹400!)
          amount_paise: 90000,
          payment_source: 'kitty',
          paid_by: null,
          kitty_holder_id: 'a',
          deleted_at: null,
          splits: [
            { user_id: 'a', amount_paise: 30000 },
            { user_id: 'b', amount_paise: 30000 },
            { user_id: 'c', amount_paise: 30000 },
          ],
        },
      ],
      kittyContributions: [
        // Self-held deposit has 0 net balance effect
        { contributor_id: 'a', holder_id: 'a', amount_paise: 20000, deleted_at: null },
        // b hands ₹300 cash to holder a
        { contributor_id: 'b', holder_id: 'a', amount_paise: 30000, deleted_at: null },
      ],
      settlements: [],
    });

    // a: +20000 - 20000 (self) - 30000 (holding b's) + 90000 (spent) - 30000 (own share) = +30000
    assert.equal(map.a, 30000);
    // b: +30000 (contributed) - 30000 (own share) = 0
    assert.equal(map.b, 0);
    // c: -30000 (own share) = -30000
    assert.equal(map.c, -30000);
    assert.equal(sumBalances(map), 0);
  });

  it('counts ONLY confirmed settlements and ignores deleted expenses/kitty', () => {
    const map = balances.computeNetBalances({
      memberIds: ['a', 'b'],
      expenses: [
        {
          amount_paise: 10000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'a', amount_paise: 5000 },
            { user_id: 'b', amount_paise: 5000 },
          ],
        },
        {
          amount_paise: 99999,
          payment_source: 'member',
          paid_by: 'b',
          kitty_holder_id: null,
          deleted_at: '2026-12-25T10:00:00Z',
          splits: [{ user_id: 'a', amount_paise: 99999 }],
        },
      ],
      kittyContributions: [
        { contributor_id: 'b', holder_id: 'a', amount_paise: 50000, deleted_at: '2026-12-25T10:00:00Z' },
      ],
      settlements: [
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 2000, status: 'confirmed' },
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 3000, status: 'pending' },
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 3000, status: 'rejected' },
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 3000, status: 'cancelled' },
      ],
    });

    assert.equal(map.a, 3000);
    assert.equal(map.b, -3000);
    assert.equal(sumBalances(map), 0);
  });

  it('Lidwas scenario: solo splits settle to 0, while shared splits yield other -> devcraft ₹1,350.00', () => {
    // Matches actual saved rows in Lidwas (each expense had only its payer in expense_splits)
    const soloMap = balances.computeNetBalances({
      memberIds: ['devcraft', 'sahib_06'],
      expenses: [
        {
          amount_paise: 300000,
          payment_source: 'member',
          paid_by: 'devcraft',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [{ user_id: 'devcraft', amount_paise: 300000 }],
        },
        {
          amount_paise: 50000,
          payment_source: 'member',
          paid_by: 'sahib_06',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [{ user_id: 'sahib_06', amount_paise: 50000 }],
        },
        {
          amount_paise: 20000,
          payment_source: 'member',
          paid_by: 'devcraft',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [{ user_id: 'devcraft', amount_paise: 20000 }],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });
    assert.deepEqual(soloMap, { devcraft: 0, sahib_06: 0 });
    assert.deepEqual(balances.simplifyBalances(soloMap), []);

    // Same amounts (devcraft ₹3,200, sahib_06 ₹500) split equally between both members
    const sharedMap = balances.computeNetBalances({
      memberIds: ['devcraft', 'sahib_06'],
      expenses: [
        {
          amount_paise: 300000,
          payment_source: 'member',
          paid_by: 'devcraft',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'devcraft', amount_paise: 150000 },
            { user_id: 'sahib_06', amount_paise: 150000 },
          ],
        },
        {
          amount_paise: 50000,
          payment_source: 'member',
          paid_by: 'sahib_06',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'devcraft', amount_paise: 25000 },
            { user_id: 'sahib_06', amount_paise: 25000 },
          ],
        },
        {
          amount_paise: 20000,
          payment_source: 'member',
          paid_by: 'devcraft',
          kitty_holder_id: null,
          deleted_at: null,
          splits: [
            { user_id: 'devcraft', amount_paise: 10000 },
            { user_id: 'sahib_06', amount_paise: 10000 },
          ],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });

    assert.equal(sharedMap.devcraft, 135000);
    assert.equal(sharedMap.sahib_06, -135000);
    assert.equal(sumBalances(sharedMap), 0);
    assert.deepEqual(balances.simplifyBalances(sharedMap), [
      { fromUserId: 'sahib_06', toUserId: 'devcraft', amountPaise: 135000 },
    ]);
  });
});

describe('Phase 5 simplifyBalances & ordering', () => {
  it('returns empty list when everyone is settled', () => {
    assert.deepEqual(balances.simplifyBalances({ a: 0, b: 0, c: 0 }), []);
  });

  it('produces at most N-1 deterministic transfers that clear all balances', () => {
    const input1 = { d: -4000, c: -2000, b: 3500, a: 2500 };
    const input2 = { a: 2500, b: 3500, c: -2000, d: -4000 };

    const t1 = balances.simplifyBalances(input1);
    const t2 = balances.simplifyBalances(input2);

    assert.deepEqual(t1, t2);
    assert.ok(t1.length <= 3);

    // Apply transfers back to balances and confirm every member reaches 0.
    const check = { ...input1 };
    for (const t of t1) {
      check[t.fromUserId] += t.amountPaise;
      check[t.toUserId] -= t.amountPaise;
    }
    assert.deepEqual(check, { a: 0, b: 0, c: 0, d: 0 });
  });

  it('orders You pay X first, X pays you second, others below', () => {
    const transfers = [
      { fromUserId: 'c', toUserId: 'd', amountPaise: 1000 },
      { fromUserId: 'b', toUserId: 'me', amountPaise: 2000 },
      { fromUserId: 'me', toUserId: 'a', amountPaise: 3000 },
    ];
    const ordered = balances.orderTransfersForUser(transfers, 'me');
    assert.deepEqual(
      ordered.map((t) => `${t.fromUserId}->${t.toUserId}`),
      ['me->a', 'b->me', 'c->d']
    );
  });
});

describe('Phase 5 pending settlement coverage', () => {
  it('marks transfer fully covered when pending matches amount (no double pay)', () => {
    const covered = balances.applyPendingSettlementCoverage(
      [{ fromUserId: 'me', toUserId: 'alice', amountPaise: 50000 }],
      [
        { from_user_id: 'me', to_user_id: 'alice', amount_paise: 50000, status: 'pending' },
      ]
    );
    assert.equal(covered[0].pendingAmountPaise, 50000);
    assert.equal(covered[0].remainingToPayPaise, 0);
  });

  it('recalculates remaining amount when balances grow after a pending payment', () => {
    const covered = balances.applyPendingSettlementCoverage(
      [{ fromUserId: 'me', toUserId: 'alice', amountPaise: 80000 }],
      [
        { from_user_id: 'me', to_user_id: 'alice', amount_paise: 50000, status: 'pending' },
        { from_user_id: 'me', to_user_id: 'alice', amount_paise: 30000, status: 'rejected' },
        { from_user_id: 'me', to_user_id: 'alice', amount_paise: 30000, status: 'cancelled' },
      ]
    );
    assert.equal(covered[0].pendingAmountPaise, 50000);
    assert.equal(covered[0].remainingToPayPaise, 30000);
  });
});

describe('Phase 5 WhatsApp share summary', () => {
  it('formats plain-text summary with ended status, balances, payments, and pending note', () => {
    const names = { a: 'Aarav', b: 'Bhavna' };
    const text = balances.buildTripSummaryText({
      tripName: 'Hampta Pass',
      tripTypeLabel: 'Trek',
      dateRangeLabel: '12 Aug – 16 Aug',
      isEnded: true,
      tripTotalPaise: 200000,
      kittyRemainingPaise: 0,
      hasKittyActivity: false,
      balances: [
        { userId: 'a', netBalancePaise: 100000 },
        { userId: 'b', netBalancePaise: -100000 },
      ],
      transfers: [
        {
          fromUserId: 'b',
          toUserId: 'a',
          amountPaise: 100000,
          pendingAmountPaise: 40000,
          remainingToPayPaise: 60000,
        },
      ],
      pendingSettlements: [
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 40000 },
      ],
      getName: (id) => names[id] ?? id,
    });

    assert.match(text, /Hampta Pass \(Trek\)/);
    assert.match(text, /Ended/);
    assert.match(text, /Total spent: ₹2,000\.00/);
    assert.match(text, /Aarav: gets ₹1,000\.00/);
    assert.match(text, /Bhavna: owes ₹1,000\.00/);
    assert.match(text, /₹400\.00 pending confirmation/);
    assert.match(text, /Awaiting receiver confirmation:/);
    assert.match(text, /Shared via Trip Room/);
  });
});

describe('Phase 5B split styles, breakdown & switch preview', () => {
  it('₹3,000 and ₹300 between two people gives one payment of ₹1,350.00', () => {
    const preview = balances.previewSplitStyleChange({
      targetStyle: 'equal_all',
      memberIds: ['a', 'b'],
      expenses: [
        {
          amount_paise: 300000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: false,
          splits: [{ user_id: 'a', amount_paise: 300000 }],
        },
        {
          amount_paise: 30000,
          payment_source: 'member',
          paid_by: 'b',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: false,
          splits: [{ user_id: 'b', amount_paise: 30000 }],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });

    assert.equal(preview.recomputedCount, 2);
    assert.deepEqual(preview.afterBalances, { a: 135000, b: -135000 });
    assert.deepEqual(preview.afterTransfers, [
      { fromUserId: 'b', toUserId: 'a', amountPaise: 135000 },
    ]);
  });

  it('equal-split breakdown: ₹500 between 2 people -> ₹500 total, ₹250 share, ₹250 owed', () => {
    const expenses = [
      {
        amount_paise: 50000,
        payment_source: 'member',
        paid_by: 'a',
        kitty_holder_id: null,
        deleted_at: null,
        split_mode: 'equal',
        is_personal: false,
        splits: [
          { user_id: 'a', amount_paise: 25000 },
          { user_id: 'b', amount_paise: 25000 },
        ],
      },
      {
        amount_paise: 10000,
        payment_source: 'member',
        paid_by: 'a',
        kitty_holder_id: null,
        deleted_at: null,
        split_mode: 'equal',
        is_personal: true,
        splits: [{ user_id: 'a', amount_paise: 10000 }],
      },
    ];
    const balMap = balances.computeNetBalances({
      memberIds: ['a', 'b'],
      expenses,
      kittyContributions: [],
      settlements: [],
    });
    const bd = balances.computeBalancesBreakdown({
      memberIds: ['a', 'b'],
      expenses,
      kittyContributions: [],
      settlements: [],
      balancesByUserId: balMap,
      currentUserId: 'a',
    });

    assert.equal(bd.tripTotalPaise, 60000);
    assert.equal(bd.sharedTotalPaise, 50000);
    assert.equal(bd.personalTotalPaise, 10000);
    assert.equal(bd.memberCount, 2);
    assert.equal(bd.equalSharePerMemberPaise, 25000);
    assert.deepEqual(bd.memberRows, [
      {
        userId: 'a',
        paidPaise: 60000,
        sharePaise: 35000,
        personalSharePaise: 10000,
        netBalancePaise: 25000,
      },
      {
        userId: 'b',
        paidPaise: 0,
        sharePaise: 25000,
        personalSharePaise: 0,
        netBalancePaise: -25000,
      },
    ]);
  });

  it('switch preview keeps custom splits, personal expenses, departed members, and confirmed settlements', () => {
    const preview = balances.previewSplitStyleChange({
      targetStyle: 'equal_all',
      memberIds: ['a', 'b'],
      expenses: [
        {
          // Should be recomputed equally across a & b (5000 each -> a +5000, b -5000)
          amount_paise: 10000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: false,
          splits: [{ user_id: 'a', amount_paise: 10000 }],
        },
        {
          // Personal: skipped
          amount_paise: 2000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: true,
          splits: [{ user_id: 'a', amount_paise: 2000 }],
        },
        {
          // Custom: NOT rewritten (a +2000, b -2000)
          amount_paise: 10000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'custom',
          is_personal: false,
          splits: [
            { user_id: 'a', amount_paise: 8000 },
            { user_id: 'b', amount_paise: 2000 },
          ],
        },
        {
          // Involves departed member 'former': frozen (a +3000, former -3000)
          amount_paise: 6000,
          payment_source: 'member',
          paid_by: 'a',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: false,
          splits: [
            { user_id: 'a', amount_paise: 3000 },
            { user_id: 'former', amount_paise: 3000 },
          ],
        },
      ],
      kittyContributions: [],
      settlements: [
        // Confirmed settlement kept (b paid a 1000)
        { from_user_id: 'b', to_user_id: 'a', amount_paise: 1000, status: 'confirmed' },
      ],
    });

    assert.equal(preview.recomputedCount, 1);
    assert.equal(preview.skippedPersonalCount, 1);
    assert.equal(preview.skippedCustomCount, 1);
    assert.equal(preview.skippedDepartedCount, 1);
    assert.equal(preview.confirmedSettlementCount, 1);
    // Former member balance stayed -3000 (frozen!)
    assert.equal(preview.afterBalances.former, -3000);
    // a: +5000 (recomputed) + 2000 (custom) + 3000 (frozen) - 1000 (confirmed) = +9000
    assert.equal(preview.afterBalances.a, 9000);
    // b: -5000 (recomputed) - 2000 (custom) + 1000 (confirmed) = -6000
    assert.equal(preview.afterBalances.b, -6000);
  });
});

describe('Simplified expense flow: linked cash part payment', () => {
  const expenses = [
    {
      amount_paise: 300000,
      payment_source: 'member',
      paid_by: 'me',
      kitty_holder_id: null,
      deleted_at: null,
      split_mode: 'equal',
      is_personal: false,
      splits: [
        { user_id: 'me', amount_paise: 150000 },
        { user_id: 'friend', amount_paise: 150000 },
      ],
    },
  ];

  it('I pay ₹3,000, 2 members -> friend owes ₹1,500, total ₹3,000', () => {
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements: [],
    });
    const bd = balances.computeBalancesBreakdown({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements: [],
      balancesByUserId: net,
      currentUserId: 'me',
    });
    assert.equal(bd.tripTotalPaise, 300000);
    assert.deepEqual(balances.simplifyBalances(net), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 150000 },
    ]);
  });

  it('after friend gives ₹1,500 cash -> settled (₹0.00), total still ₹3,000', () => {
    const settlements = [
      { from_user_id: 'friend', to_user_id: 'me', amount_paise: 150000, status: 'confirmed' },
    ];
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements,
    });
    const bd = balances.computeBalancesBreakdown({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements,
      balancesByUserId: net,
      currentUserId: 'me',
    });
    assert.equal(bd.tripTotalPaise, 300000);
    assert.deepEqual(net, { me: 0, friend: 0 });
    assert.deepEqual(balances.simplifyBalances(net), []);
  });

  it('partial ₹500 cash -> friend owes ₹1,000, cancelling restores ₹1,500, total still ₹3,000', () => {
    const partial = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements: [
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 50000, status: 'confirmed' },
      ],
    });
    assert.deepEqual(balances.simplifyBalances(partial), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 100000 },
    ]);

    const cancelled = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements: [
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 50000, status: 'cancelled' },
      ],
    });
    const bd = balances.computeBalancesBreakdown({
      memberIds: ['me', 'friend'],
      expenses,
      kittyContributions: [],
      settlements: [
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 50000, status: 'cancelled' },
      ],
      balancesByUserId: cancelled,
      currentUserId: 'me',
    });
    assert.equal(bd.tripTotalPaise, 300000);
    assert.deepEqual(balances.simplifyBalances(cancelled), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 150000 },
    ]);
  });
});

describe('Always-equal rules: 2-member ₹2,000 scenarios', () => {
  const sharedTwoThousandByMe = {
    amount_paise: 200000,
    payment_source: 'member',
    paid_by: 'me',
    kitty_holder_id: null,
    deleted_at: null,
    split_mode: 'equal',
    is_personal: false,
    splits: [
      { user_id: 'me', amount_paise: 100000 },
      { user_id: 'friend', amount_paise: 100000 },
    ],
  };

  it('I pay ₹2,000 -> friend owes me ₹1,000', () => {
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses: [sharedTwoThousandByMe],
      kittyContributions: [],
      settlements: [],
    });
    assert.deepEqual(balances.simplifyBalances(net), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 100000 },
    ]);
  });

  it('I pay ₹2,000 and friend gave me ₹500 -> friend owes me ₹500', () => {
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses: [sharedTwoThousandByMe],
      kittyContributions: [],
      settlements: [
        { from_user_id: 'friend', to_user_id: 'me', amount_paise: 50000, status: 'confirmed' },
      ],
    });
    assert.deepEqual(balances.simplifyBalances(net), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 50000 },
    ]);
  });

  it('I pay ₹2,000 and friend pays ₹1,000 -> friend owes me ₹500', () => {
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses: [
        sharedTwoThousandByMe,
        {
          amount_paise: 100000,
          payment_source: 'member',
          paid_by: 'friend',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: false,
          splits: [
            { user_id: 'me', amount_paise: 50000 },
            { user_id: 'friend', amount_paise: 50000 },
          ],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });
    assert.deepEqual(balances.simplifyBalances(net), [
      { fromUserId: 'friend', toUserId: 'me', amountPaise: 50000 },
    ]);
  });

  it('I pay ₹2,000 marked personal -> nobody owes anything', () => {
    const net = balances.computeNetBalances({
      memberIds: ['me', 'friend'],
      expenses: [
        {
          amount_paise: 200000,
          payment_source: 'member',
          paid_by: 'me',
          kitty_holder_id: null,
          deleted_at: null,
          split_mode: 'equal',
          is_personal: true,
          splits: [{ user_id: 'me', amount_paise: 200000 }],
        },
      ],
      kittyContributions: [],
      settlements: [],
    });
    assert.deepEqual(net, { me: 0, friend: 0 });
    assert.deepEqual(balances.simplifyBalances(net), []);
  });
});
