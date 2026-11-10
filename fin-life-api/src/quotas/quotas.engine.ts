import { OperationTypes } from '../operations/operation.entity';
import { PortfolioAssetEventTypes } from '../portfoliosAssetsEvents/portfolioAssetEvent.entity';
import { Currencies } from '../common/enums/number';

export interface QuotaOperationInput {
  date: string;
  type: OperationTypes;
  quantity: number;
  total: number;
  /** Shares lost to fees, e.g. crypto transfer fees paid in the asset itself. */
  feeShares?: number;
}

export interface QuotaEventInput {
  date: string;
  type: PortfolioAssetEventTypes;
  quantity: number;
  total: number;
}

export interface QuotaSplitInput {
  date: string;
  ratio: number;
}

export interface DatedValue {
  date: string;
  value: number;
}

export interface QuotaAssetInput {
  assetId: number;
  currency: Currencies;
  operations: QuotaOperationInput[];
  events: QuotaEventInput[];
  splits: QuotaSplitInput[];
  prices: DatedValue[];
}

export interface PositionQuotaInput extends QuotaAssetInput {
  /** When given, flows and values are converted to BRL with the rate of each date. */
  usdBrlRates?: DatedValue[];
  until: string;
}

export interface PortfolioQuotaInput {
  assets: QuotaAssetInput[];
  usdBrlRates?: DatedValue[];
  until: string;
}

export interface QuotaHoldingSnapshot {
  assetId: number;
  shares: number;
  /** Price per share in the asset's currency used at the snapshot date. */
  price: number;
}

export interface QuotaSnapshot {
  quotaQuantity: number;
  cash: Record<Currencies, number>;
  holdings: QuotaHoldingSnapshot[];
}

export interface QuotaPointValues extends QuotaSnapshot {
  date: string;
  quotaPrice: number;
  totalValue: number;
}

export interface QuotaMarketData {
  currencies: Map<number, Currencies>;
  prices: Map<number, DatedValue[]>;
  usdBrlRates?: DatedValue[];
}

export interface QuotaTraceRow {
  date: string;
  label: string;
  flow: number;
  quotaQuantity: number;
  totalValue: number;
  quotaPrice: number;
}

export interface QuotaEpisode {
  startedAt: string;
  closedAt?: string;
  contributions: number;
  withdrawals: number;
  income: number;
  points: QuotaPointValues[];
}

export interface PositionQuotaResult {
  episodes: QuotaEpisode[];
  trace: QuotaTraceRow[];
  finalShares: number;
  warnings: string[];
}

export interface PortfolioQuotaResult {
  startedAt?: string;
  points: QuotaPointValues[];
  trace: QuotaTraceRow[];
  deposits: number;
  cash: Record<Currencies, number>;
  finalShares: Record<number, number>;
  warnings: string[];
}

const EPSILON = 1e-6;
const INCOME_TYPES = [PortfolioAssetEventTypes.Dividend, PortfolioAssetEventTypes.JCP, PortfolioAssetEventTypes.Income];

type TimelineKind = 'income' | 'bonus' | 'fractionalAuction' | 'sell' | 'buy';
const TIMELINE_ORDER: Record<TimelineKind, number> = { income: 0, bonus: 1, fractionalAuction: 1, sell: 2, buy: 3 };

interface TimelineItem {
  date: string;
  kind: TimelineKind;
  holding: Holding;
  operation?: QuotaOperationInput;
  event?: QuotaEventInput;
}

/**
 * Values a snapshot (units, cash and shares held) on any date using that date's closing prices,
 * falling back to the price stored in the snapshot when an asset has no close yet. Values are in
 * BRL when USD/BRL rates are given, otherwise in the assets' own currency.
 */
export function valueSnapshotOn(
  snapshot: QuotaSnapshot,
  date: string,
  market: QuotaMarketData
): { totalValue: number; quotaPrice: number } {
  const fxOn = (currency: Currencies): number =>
    currency === Currencies.USD && market.usdBrlRates ? requireValue(market.usdBrlRates, date, 'USD/BRL rate') : 1;
  const holdingsValue = snapshot.holdings.reduce((total, holding) => {
    const price = valueOnOrBefore(market.prices.get(holding.assetId) || [], date) ?? holding.price;

    return total + holding.shares * price * fxOn(market.currencies.get(holding.assetId));
  }, 0);
  const totalValue =
    holdingsValue +
    snapshot.cash[Currencies.BRL] +
    (snapshot.cash[Currencies.USD] ? snapshot.cash[Currencies.USD] * fxOn(Currencies.USD) : 0);

  return { totalValue, quotaPrice: snapshot.quotaQuantity > EPSILON ? totalValue / snapshot.quotaQuantity : 1 };
}

/** Share count and price lookups for one asset, with quantities in today's split basis. */
class Holding {
  public shares = 0;
  private lastTradePrice: number | undefined;
  private warnedAboutMissingPrices = false;
  private readonly prices: DatedValue[];

  constructor(
    public readonly asset: QuotaAssetInput,
    private readonly warnings: string[]
  ) {
    this.prices = [...asset.prices].sort(byDate);
  }

  public toCurrentBasis(quantity: number, date: string): number {
    return (
      quantity * this.asset.splits.reduce((factor, split) => (split.date > date ? factor * split.ratio : factor), 1)
    );
  }

  public trade(operation: QuotaOperationInput): number {
    const quantity = this.toCurrentBasis(operation.quantity, operation.date);
    const feeShares = this.toCurrentBasis(operation.feeShares || 0, operation.date);

    this.lastTradePrice = operation.total / quantity;

    return operation.type === OperationTypes.Buy ? quantity - feeShares : quantity + feeShares;
  }

  public priceOn(date: string): number {
    const price = valueOnOrBefore(this.prices, date);

    if (price !== undefined) return price;
    if (this.lastTradePrice === undefined) throw new Error(`No price for asset ${this.asset.assetId} on ${date}`);

    if (!this.warnedAboutMissingPrices) {
      this.warnings.push(
        `asset ${this.asset.assetId}: no closing price on or before ${date}; used the last trade price until prices exist`
      );
      this.warnedAboutMissingPrices = true;
    }

    return this.lastTradePrice;
  }

  public snapshot(date: string): QuotaHoldingSnapshot | undefined {
    return this.shares > EPSILON
      ? { assetId: this.asset.assetId, shares: this.shares, price: this.priceOn(date) }
      : undefined;
  }
}

class QuotaBook {
  public quotaQuantity = 0;
  public readonly cash: Record<Currencies, number> = { [Currencies.BRL]: 0, [Currencies.USD]: 0 };

  constructor(
    private readonly holdings: Holding[],
    private readonly market: QuotaMarketData
  ) {}

  public snapshot(date: string): QuotaSnapshot {
    return {
      quotaQuantity: this.quotaQuantity,
      cash: { ...this.cash },
      holdings: this.holdings.map((holding) => holding.snapshot(date)).filter(Boolean)
    };
  }

  public valueOn(date: string): { totalValue: number; quotaPrice: number } {
    return valueSnapshotOn(this.snapshot(date), date, this.market);
  }

  public point(date: string): QuotaPointValues {
    const snapshot = this.snapshot(date);

    return { date, ...snapshot, ...valueSnapshotOn(snapshot, date, this.market) };
  }

  public reset(): void {
    this.quotaQuantity = 0;
    this.cash[Currencies.BRL] = 0;
    this.cash[Currencies.USD] = 0;
    this.holdings.forEach((holding) => (holding.shares = 0));
  }
}

/**
 * Builds the quota series of a single position, one episode per period the position was open.
 * Buys issue units and sells redeem them at the current quota price, so only market moves and
 * income change the price. Income stays in the episode as cash in the asset's currency (it is not
 * reinvested), and leaves with the last sale when the position closes.
 */
export function buildPositionQuotaSeries(input: PositionQuotaInput): PositionQuotaResult {
  const warnings: string[] = [];
  const trace: QuotaTraceRow[] = [];
  const episodes: QuotaEpisode[] = [];
  const holding = new Holding(input, warnings);
  const market = marketDataFor([input], input.usdBrlRates);
  const book = new QuotaBook([holding], market);
  const fxOn = (date: string): number =>
    input.currency === Currencies.USD && market.usdBrlRates
      ? requireValue(market.usdBrlRates, date, 'USD/BRL rate')
      : 1;

  let episode: QuotaEpisode | undefined;

  const record = (date: string, label: string, flow: number): void => {
    const point = book.point(date);

    trace.push({
      date,
      label,
      flow,
      quotaQuantity: point.quotaQuantity,
      totalValue: point.totalValue,
      quotaPrice: point.quotaPrice
    });
    upsertPoint(episode.points, point);
  };
  const redeem = (date: string, label: string, proceeds: number, sharesOut: number): void => {
    const priceBefore = book.valueOn(date).quotaPrice;

    holding.shares -= sharesOut;

    if (holding.shares > EPSILON) {
      const amount = proceeds * fxOn(date);

      book.quotaQuantity -= amount / priceBefore;
      episode.withdrawals += amount;
      record(date, label, -amount);

      return;
    }

    // Full close: the income still held as cash leaves together with the sale proceeds.
    const exitAmount = (proceeds + book.cash[input.currency]) * fxOn(date);
    const finalPrice = exitAmount / book.quotaQuantity;

    episode.withdrawals += exitAmount;
    episode.closedAt = date;
    book.reset();
    trace.push({ date, label, flow: -exitAmount, quotaQuantity: 0, totalValue: 0, quotaPrice: finalPrice });
    upsertPoint(episode.points, { ...book.point(date), quotaPrice: finalPrice, totalValue: 0 });
    episodes.push(episode);
    episode = undefined;
  };

  for (const item of buildTimeline([holding], input.until)) {
    if (item.kind === 'buy') {
      const amount = item.operation.total * fxOn(item.date);

      if (!episode) {
        episode = { startedAt: item.date, contributions: 0, withdrawals: 0, income: 0, points: [] };
      }

      const priceBefore = book.quotaQuantity > EPSILON ? book.valueOn(item.date).quotaPrice : 1;

      holding.shares += holding.trade(item.operation);
      book.quotaQuantity += amount / priceBefore;
      episode.contributions += amount;
      record(item.date, `Buy ${item.operation.quantity}`, amount);

      continue;
    }

    if (!episode) {
      warnings.push(`${item.operation ? 'Sell' : item.event.type} on ${item.date} with no open position; ignored`);

      continue;
    }

    if (item.kind === 'sell') {
      redeem(item.date, `Sell ${item.operation.quantity}`, item.operation.total, holding.trade(item.operation));
    } else if (item.kind === 'income') {
      book.cash[input.currency] += item.event.total;
      episode.income += item.event.total * fxOn(item.date);
      record(item.date, item.event.type, 0);
    } else if (item.kind === 'bonus') {
      holding.shares += holding.toCurrentBasis(item.event.quantity, item.date);
      record(item.date, item.event.type, 0);
    } else {
      redeem(item.date, item.event.type, item.event.total, holding.toCurrentBasis(item.event.quantity, item.date));
    }
  }

  const finalShares = holding.shares;

  if (episode) episodes.push(episode);

  return { episodes, trace, finalShares, warnings: unique(warnings) };
}

/**
 * Builds the portfolio's quota series. External deposits are unknown, so they are inferred:
 * income and sale proceeds go into a cash pool per currency, buys spend that cash first, and only
 * the shortfall counts as a deposit that issues units. Withdrawals are assumed not to happen.
 * Everything is valued in BRL, converting USD positions and cash with the USD/BRL rate of each date.
 */
export function buildPortfolioQuotaSeries(input: PortfolioQuotaInput): PortfolioQuotaResult {
  const warnings: string[] = [];
  const trace: QuotaTraceRow[] = [];
  const points: QuotaPointValues[] = [];
  const holdings = input.assets.map((asset) => new Holding(asset, warnings));
  const market = marketDataFor(input.assets, input.usdBrlRates);
  const book = new QuotaBook(holdings, market);
  const fxOn = (currency: Currencies, date: string): number =>
    currency === Currencies.USD ? requireValue(market.usdBrlRates, date, 'USD/BRL rate') : 1;

  let deposits = 0;
  let startedAt: string | undefined;

  const record = (date: string, label: string, deposit: number): void => {
    const point = book.point(date);

    trace.push({
      date,
      label,
      flow: deposit,
      quotaQuantity: point.quotaQuantity,
      totalValue: point.totalValue,
      quotaPrice: point.quotaPrice
    });
    upsertPoint(points, point);
  };

  for (const item of buildTimeline(holdings, input.until)) {
    const { currency, assetId } = item.holding.asset;
    const label = `asset ${assetId} ${item.operation ? item.operation.type : item.event.type}`;

    if (item.kind === 'buy') {
      const priceBefore = book.quotaQuantity > EPSILON ? book.valueOn(item.date).quotaPrice : 1;
      const cashUsed = Math.min(book.cash[currency], item.operation.total);
      const deposit = (item.operation.total - cashUsed) * fxOn(currency, item.date);

      book.cash[currency] -= cashUsed;
      item.holding.shares += item.holding.trade(item.operation);
      book.quotaQuantity += deposit / priceBefore;
      deposits += deposit;
      startedAt = startedAt || item.date;
      record(item.date, label, deposit);

      continue;
    }

    if (item.kind === 'sell') {
      item.holding.shares -= item.holding.trade(item.operation);
      book.cash[currency] += item.operation.total;
    } else if (item.kind === 'income') {
      book.cash[currency] += item.event.total;
    } else if (item.kind === 'bonus') {
      item.holding.shares += item.holding.toCurrentBasis(item.event.quantity, item.date);
    } else {
      item.holding.shares -= item.holding.toCurrentBasis(item.event.quantity, item.date);
      book.cash[currency] += item.event.total;
    }

    if (item.holding.shares < -EPSILON) {
      warnings.push(`asset ${assetId}: share count went negative on ${item.date}`);
    }

    if (book.quotaQuantity > EPSILON) record(item.date, label, 0);
  }

  const finalShares: Record<number, number> = {};

  holdings.forEach((holding) => (finalShares[holding.asset.assetId] = holding.shares));

  return { startedAt, points, trace, deposits, cash: { ...book.cash }, finalShares, warnings: unique(warnings) };
}

function marketDataFor(assets: QuotaAssetInput[], usdBrlRates?: DatedValue[]): QuotaMarketData {
  return {
    currencies: new Map(assets.map((asset) => [asset.assetId, asset.currency])),
    prices: new Map(assets.map((asset) => [asset.assetId, [...asset.prices].sort(byDate)])),
    usdBrlRates: usdBrlRates ? [...usdBrlRates].sort(byDate) : undefined
  };
}

function buildTimeline(holdings: Holding[], until: string): TimelineItem[] {
  const items: TimelineItem[] = [];

  holdings.forEach((holding) => {
    holding.asset.events.forEach((event) => {
      if (INCOME_TYPES.includes(event.type)) {
        items.push({ date: event.date, kind: 'income', holding, event });
      } else if (event.type === PortfolioAssetEventTypes.Bonus) {
        items.push({ date: event.date, kind: 'bonus', holding, event });
      } else if (event.type === PortfolioAssetEventTypes.FractionalAuction) {
        items.push({ date: event.date, kind: 'fractionalAuction', holding, event });
      }
    });
    holding.asset.operations.forEach((operation) =>
      items.push({
        date: operation.date,
        kind: operation.type === OperationTypes.Buy ? 'buy' : 'sell',
        holding,
        operation
      })
    );
  });

  // Sells come before buys on the same date so their proceeds can fund the buys; the stable sort
  // keeps the caller's order otherwise.
  return items
    .filter((item) => item.date <= until)
    .sort((a, b) => a.date.localeCompare(b.date) || TIMELINE_ORDER[a.kind] - TIMELINE_ORDER[b.kind]);
}

function upsertPoint(points: QuotaPointValues[], point: QuotaPointValues): void {
  const last = points[points.length - 1];

  if (last?.date === point.date) {
    points[points.length - 1] = point;
  } else {
    points.push(point);
  }
}

function requireValue(series: DatedValue[], date: string, description: string): number {
  const value = valueOnOrBefore(series, date);

  if (value === undefined) throw new Error(`No ${description} on or before ${date}`);

  return value;
}

function valueOnOrBefore(series: DatedValue[], date: string): number | undefined {
  let low = 0;
  let high = series.length - 1;
  let found: number | undefined;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);

    if (series[middle].date <= date) {
      found = series[middle].value;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function byDate(a: DatedValue, b: DatedValue): number {
  return a.date.localeCompare(b.date);
}
