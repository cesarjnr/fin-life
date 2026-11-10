import {
  buildPortfolioQuotaSeries,
  buildPositionQuotaSeries,
  DatedValue,
  PositionQuotaInput,
  QuotaAssetInput,
  QuotaPointValues,
  valueSnapshotOn
} from './quotas.engine';
import { OperationTypes } from '../operations/operation.entity';
import { PortfolioAssetEventTypes } from '../portfoliosAssetsEvents/portfolioAssetEvent.entity';
import { Currencies } from '../common/enums/number';

const series = (entries: [string, number][]): DatedValue[] => entries.map(([date, value]) => ({ date, value }));
const asset = (overrides: Partial<QuotaAssetInput>): QuotaAssetInput => ({
  assetId: 1,
  currency: Currencies.BRL,
  operations: [],
  events: [],
  splits: [],
  prices: [],
  ...overrides
});
const lastOf = (points: QuotaPointValues[]): QuotaPointValues => points[points.length - 1];
const marketFor = (assets: QuotaAssetInput[], usdBrlRates?: DatedValue[]) => ({
  currencies: new Map(assets.map((item) => [item.assetId, item.currency])),
  prices: new Map(assets.map((item) => [item.assetId, item.prices])),
  usdBrlRates
});

describe('buildPositionQuotaSeries', () => {
  const baseInput: PositionQuotaInput = {
    ...asset({
      operations: [
        { date: '2024-01-02', type: OperationTypes.Buy, quantity: 1000, total: 1000 },
        { date: '2024-06-03', type: OperationTypes.Sell, quantity: 1000, total: 1500 }
      ],
      events: [{ date: '2024-03-01', type: PortfolioAssetEventTypes.Dividend, quantity: 1000, total: 100 }],
      prices: series([
        ['2024-01-02', 1],
        ['2024-03-01', 1],
        ['2024-06-03', 1.5]
      ])
    }),
    until: '2024-12-31'
  };

  it('counts income as profit without compounding it, and closes the episode on a full sale', () => {
    const { episodes } = buildPositionQuotaSeries(baseInput);
    const [episode] = episodes;

    expect(episodes).toHaveLength(1);
    expect(episode.closedAt).toBe('2024-06-03');
    expect(episode.withdrawals - episode.contributions).toBeCloseTo(600);
    expect(lastOf(episode.points).quotaPrice).toBeCloseTo(1.6);
    expect(lastOf(episode.points).quotaQuantity).toBe(0);
    expect(lastOf(episode.points).holdings).toHaveLength(0);
  });

  it('raises the quota price on income without issuing units', () => {
    const { episodes } = buildPositionQuotaSeries(baseInput);
    const dividendPoint = episodes[0].points.find((point) => point.date === '2024-03-01');

    expect(dividendPoint.quotaQuantity).toBeCloseTo(1000);
    expect(dividendPoint.quotaPrice).toBeCloseTo(1.1);
    expect(dividendPoint.cash[Currencies.BRL]).toBeCloseTo(100);
  });

  it('only records points on operation and event dates', () => {
    const { episodes } = buildPositionQuotaSeries(baseInput);

    expect(episodes[0].points.map((point) => point.date)).toEqual(['2024-01-02', '2024-03-01', '2024-06-03']);
  });

  it('starts a new episode at 1.00 when the position is reopened', () => {
    const input: PositionQuotaInput = {
      ...baseInput,
      operations: [
        ...baseInput.operations,
        { date: '2024-08-01', type: OperationTypes.Buy, quantity: 400, total: 600 }
      ],
      prices: series([
        ['2024-01-02', 1],
        ['2024-03-01', 1],
        ['2024-06-03', 1.5],
        ['2024-08-01', 1.5],
        ['2024-12-31', 1.8]
      ])
    };
    const { episodes } = buildPositionQuotaSeries(input);
    const reopened = episodes[1];

    expect(episodes).toHaveLength(2);
    expect(reopened.startedAt).toBe('2024-08-01');
    expect(reopened.closedAt).toBeUndefined();
    expect(reopened.points[0].quotaPrice).toBeCloseTo(1);
    expect(reopened.points[0].quotaQuantity).toBeCloseTo(600);
    expect(valueSnapshotOn(lastOf(reopened.points), '2024-12-31', marketFor([input])).quotaPrice).toBeCloseTo(1.2);
  });

  it('keeps the quota price unchanged on a partial sale at the closing price', () => {
    const { episodes } = buildPositionQuotaSeries({
      ...asset({
        operations: [
          { date: '2024-01-02', type: OperationTypes.Buy, quantity: 100, total: 1000 },
          { date: '2024-02-01', type: OperationTypes.Sell, quantity: 40, total: 480 }
        ],
        prices: series([
          ['2024-01-02', 10],
          ['2024-02-01', 12]
        ])
      }),
      until: '2024-02-01'
    });
    const salePoint = episodes[0].points.find((point) => point.date === '2024-02-01');

    expect(salePoint.quotaPrice).toBeCloseTo(1.2);
    expect(salePoint.quotaQuantity).toBeCloseTo(600);
    expect(salePoint.totalValue).toBeCloseTo(720);
  });

  it('expresses shares in the current split basis', () => {
    const result = buildPositionQuotaSeries({
      ...asset({
        operations: [{ date: '2020-01-02', type: OperationTypes.Buy, quantity: 10, total: 200 }],
        splits: [{ date: '2021-01-04', ratio: 2 }],
        prices: series([['2020-01-02', 10]])
      }),
      until: '2020-01-02'
    });

    expect(result.finalShares).toBeCloseTo(20);
    expect(result.episodes[0].points[0].totalValue).toBeCloseTo(200);
  });

  it('converts to BRL and keeps USD income cash in USD', () => {
    const input: PositionQuotaInput = {
      ...asset({
        currency: Currencies.USD,
        operations: [{ date: '2024-01-02', type: OperationTypes.Buy, quantity: 1, total: 100 }],
        events: [{ date: '2024-01-15', type: PortfolioAssetEventTypes.Dividend, quantity: 1, total: 10 }],
        prices: series([['2024-01-02', 100]])
      }),
      usdBrlRates: series([
        ['2024-01-02', 5],
        ['2024-02-01', 6]
      ]),
      until: '2024-02-01'
    };
    const { episodes } = buildPositionQuotaSeries(input);
    const dividendPoint = lastOf(episodes[0].points);

    expect(episodes[0].points[0].totalValue).toBeCloseTo(500);
    expect(dividendPoint.cash[Currencies.USD]).toBeCloseTo(10);
    expect(dividendPoint.totalValue).toBeCloseTo(550);
    expect(valueSnapshotOn(dividendPoint, '2024-02-01', marketFor([input], input.usdBrlRates)).totalValue).toBeCloseTo(
      660
    );
  });

  it('removes fractional-auction shares and pays the proceeds out', () => {
    const { episodes, finalShares } = buildPositionQuotaSeries({
      ...asset({
        operations: [{ date: '2024-01-02', type: OperationTypes.Buy, quantity: 10, total: 100 }],
        events: [
          { date: '2024-02-01', type: PortfolioAssetEventTypes.Bonus, quantity: 1.5, total: 0 },
          { date: '2024-03-01', type: PortfolioAssetEventTypes.FractionalAuction, quantity: 0.5, total: 5 }
        ],
        prices: series([['2024-01-02', 10]])
      }),
      until: '2024-03-01'
    });

    expect(finalShares).toBeCloseTo(11);
    expect(episodes[0].withdrawals).toBeCloseTo(5);
  });
});

describe('buildPortfolioQuotaSeries', () => {
  it('spends income before counting a buy as a deposit', () => {
    const result = buildPortfolioQuotaSeries({
      assets: [
        asset({
          assetId: 1,
          operations: [{ date: '2024-01-02', type: OperationTypes.Buy, quantity: 100, total: 1000 }],
          events: [{ date: '2024-02-01', type: PortfolioAssetEventTypes.Dividend, quantity: 100, total: 40 }],
          prices: series([['2024-01-02', 10]])
        }),
        asset({
          assetId: 2,
          operations: [{ date: '2024-03-01', type: OperationTypes.Buy, quantity: 50, total: 500 }],
          prices: series([['2024-03-01', 10]])
        })
      ],
      usdBrlRates: [],
      until: '2024-03-01'
    });
    const dividendPoint = result.points.find((point) => point.date === '2024-02-01');
    const lastPoint = lastOf(result.points);

    expect(result.deposits).toBeCloseTo(1460);
    expect(dividendPoint.quotaPrice).toBeCloseTo(1.04);
    expect(lastPoint.cash[Currencies.BRL]).toBeCloseTo(0);
    expect(lastPoint.totalValue).toBeCloseTo(1500);
    expect(lastPoint.quotaPrice).toBeCloseTo(1.04);
    expect(lastPoint.quotaQuantity).toBeCloseTo(1000 + 460 / 1.04);
  });

  it('keeps sale proceeds as cash without changing units', () => {
    const result = buildPortfolioQuotaSeries({
      assets: [
        asset({
          operations: [
            { date: '2024-01-02', type: OperationTypes.Buy, quantity: 100, total: 1000 },
            { date: '2024-02-01', type: OperationTypes.Sell, quantity: 100, total: 1200 }
          ],
          prices: series([
            ['2024-01-02', 10],
            ['2024-02-01', 12]
          ])
        })
      ],
      usdBrlRates: [],
      until: '2024-02-01'
    });
    const lastPoint = lastOf(result.points);

    expect(result.deposits).toBeCloseTo(1000);
    expect(lastPoint.quotaQuantity).toBeCloseTo(1000);
    expect(lastPoint.cash[Currencies.BRL]).toBeCloseTo(1200);
    expect(lastPoint.quotaPrice).toBeCloseTo(1.2);
  });

  it('only lets cash fund buys in the same currency and values USD in BRL', () => {
    const result = buildPortfolioQuotaSeries({
      assets: [
        asset({
          assetId: 1,
          currency: Currencies.USD,
          operations: [
            { date: '2024-01-02', type: OperationTypes.Buy, quantity: 10, total: 100 },
            { date: '2024-02-01', type: OperationTypes.Sell, quantity: 10, total: 100 }
          ],
          prices: series([['2024-01-02', 10]])
        }),
        asset({
          assetId: 2,
          operations: [{ date: '2024-03-01', type: OperationTypes.Buy, quantity: 10, total: 100 }],
          prices: series([['2024-03-01', 10]])
        })
      ],
      usdBrlRates: series([['2024-01-02', 5]]),
      until: '2024-03-01'
    });

    expect(result.deposits).toBeCloseTo(600);
    expect(result.cash[Currencies.USD]).toBeCloseTo(100);
    expect(lastOf(result.points).totalValue).toBeCloseTo(600);
  });

  it('stores a holdings snapshot that values any later date between events', () => {
    const assets = [
      asset({
        assetId: 1,
        operations: [{ date: '2024-01-10', type: OperationTypes.Buy, quantity: 100, total: 1000 }],
        prices: series([
          ['2024-01-10', 10],
          ['2024-01-31', 12]
        ])
      }),
      asset({
        assetId: 2,
        operations: [{ date: '2024-01-10', type: OperationTypes.Buy, quantity: 50, total: 1000 }],
        prices: series([
          ['2024-01-10', 20],
          ['2024-01-31', 18]
        ])
      })
    ];
    const { points } = buildPortfolioQuotaSeries({ assets, usdBrlRates: [], until: '2024-01-31' });
    const [point] = points;

    expect(points).toHaveLength(1);
    expect(point.holdings).toEqual([
      { assetId: 1, shares: 100, price: 10 },
      { assetId: 2, shares: 50, price: 20 }
    ]);
    expect(valueSnapshotOn(point, '2024-01-31', marketFor(assets)).totalValue).toBeCloseTo(2100);
    expect(valueSnapshotOn(point, '2024-01-31', marketFor(assets)).quotaPrice).toBeCloseTo(1.05);
  });
});
