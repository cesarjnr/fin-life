import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { OnEvent } from '@nestjs/event-emitter';
import { EntityManager, In, Repository } from 'typeorm';

import { PortfolioAsset } from '../portfoliosAssets/portfolioAsset.entity';
import { Operation } from '../operations/operation.entity';
import { PortfolioAssetEvent } from '../portfoliosAssetsEvents/portfolioAssetEvent.entity';
import { SplitHistoricalEvent } from '../splitHistoricalEvents/splitHistoricalEvent.entity';
import { AssetHistoricalPrice } from '../assetHistoricalPrices/assetHistoricalPrice.entity';
import { MarketIndex } from '../marketIndexes/marketIndex.entity';
import { MarketIndexHistoricalData } from '../marketIndexHistoricalData/marketIndexHistoricalData.entity';
import { Asset, AssetClasses } from '../assets/asset.entity';
import { Currencies } from '../common/enums/number';
import { QuotaSeries } from './quota-series.entity';
import { QuotaPoint } from './quota-point.entity';
import { QuotaPointHolding } from './quota-point-holding.entity';
import { QUOTAS_OUTDATED_EVENT, QuotasOutdatedPayload } from './quotas.events';
import {
  buildPortfolioQuotaSeries,
  buildPositionQuotaSeries,
  DatedValue,
  PortfolioQuotaResult,
  PositionQuotaResult,
  QuotaAssetInput,
  QuotaMarketData,
  QuotaPointValues,
  valueSnapshotOn
} from './quotas.engine';

export type QuotaCurrencyMode = 'BRL' | 'native';

export interface QuotaValue {
  date: string;
  quotaPrice: number;
  totalValue: number;
}

const INSERT_CHUNK_SIZE = 1000;

@Injectable()
export class QuotasService {
  private readonly logger = new Logger(QuotasService.name);
  private readonly rebuildQueue = new Map<number, Promise<void>>();

  constructor(
    @InjectRepository(PortfolioAsset) private readonly portfoliosAssetsRepository: Repository<PortfolioAsset>,
    @InjectRepository(Operation) private readonly operationsRepository: Repository<Operation>,
    @InjectRepository(PortfolioAssetEvent) private readonly eventsRepository: Repository<PortfolioAssetEvent>,
    @InjectRepository(SplitHistoricalEvent) private readonly splitsRepository: Repository<SplitHistoricalEvent>,
    @InjectRepository(AssetHistoricalPrice) private readonly pricesRepository: Repository<AssetHistoricalPrice>,
    @InjectRepository(MarketIndex) private readonly marketIndexesRepository: Repository<MarketIndex>,
    @InjectRepository(MarketIndexHistoricalData)
    private readonly marketIndexHistoricalDataRepository: Repository<MarketIndexHistoricalData>,
    @InjectRepository(QuotaSeries) private readonly quotaSeriesRepository: Repository<QuotaSeries>
  ) {}

  @OnEvent(QUOTAS_OUTDATED_EVENT, { async: true })
  public async handleQuotasOutdated({ portfolioId }: QuotasOutdatedPayload): Promise<void> {
    await this.scheduleRebuild(portfolioId);
  }

  /** Rebuilds are queued per portfolio so overlapping triggers never interleave their writes. */
  public scheduleRebuild(portfolioId: number): Promise<void> {
    const previous = this.rebuildQueue.get(portfolioId) || Promise.resolve();
    const next = previous
      .then(() => this.rebuildPortfolio(portfolioId))
      .catch((error) => this.logger.error(`[scheduleRebuild] Portfolio ${portfolioId}: ${error.message}`, error.stack));

    this.rebuildQueue.set(portfolioId, next);

    return next.finally(() => {
      if (this.rebuildQueue.get(portfolioId) === next) this.rebuildQueue.delete(portfolioId);
    });
  }

  /** Recomputes and replaces every quota series of a portfolio (the portfolio's and each position's). */
  public async rebuildPortfolio(portfolioId: number): Promise<void> {
    this.logger.log(`[rebuildPortfolio] Rebuilding quotas for portfolio ${portfolioId}...`);

    const portfoliosAssets = await this.findPortfolioAssets(portfolioId);
    const assetInputs = await this.loadAssetInputs(portfoliosAssets);
    const usdBrlRates = await this.getUsdBrlRates(this.currenciesOf(portfoliosAssets));
    const portfolioResult = buildPortfolioQuotaSeries({ assets: assetInputs, usdBrlRates, until: today() });
    const positionResults = assetInputs.map((assetInput) =>
      buildPositionQuotaSeries({ ...assetInput, usdBrlRates, until: today() })
    );

    [portfolioResult, ...positionResults]
      .flatMap((result) => result.warnings)
      .forEach((warning) => this.logger.warn(`[rebuildPortfolio] Portfolio ${portfolioId}: ${warning}`));

    await this.quotaSeriesRepository.manager.transaction(async (manager) => {
      await manager.delete(QuotaSeries, { portfolioId });

      if (portfolioResult.startedAt) {
        await this.saveSeries(manager, new QuotaSeries(portfolioId, portfolioResult.startedAt), portfolioResult.points);
      }

      for (const [index, positionResult] of positionResults.entries()) {
        for (const episode of positionResult.episodes) {
          const series = new QuotaSeries(portfolioId, episode.startedAt, portfoliosAssets[index].id);

          series.closedAt = episode.closedAt;
          await this.saveSeries(manager, series, episode.points);
        }
      }
    });

    this.logger.log(`[rebuildPortfolio] Quotas for portfolio ${portfolioId} rebuilt`);
  }

  /**
   * Values a stored series on the given dates (e.g. month-ends or today) using the holdings snapshot
   * of the last point on or before each date. Dates outside the series' lifetime are skipped.
   */
  public async getSeriesValues(seriesId: number, dates: string[]): Promise<QuotaValue[]> {
    const series = await this.quotaSeriesRepository.findOne({
      where: { id: seriesId },
      relations: ['points', 'points.holdings'],
      order: { points: { date: 'ASC' } }
    });

    if (!series) {
      throw new NotFoundException('Quota series not found');
    }

    const assetIds = [...new Set(series.points.flatMap((point) => point.holdings.map((holding) => holding.assetId)))];
    const market = await this.loadMarketData(assetIds);
    const values: QuotaValue[] = [];

    for (const date of [...dates].sort()) {
      const point = [...series.points].reverse().find((candidate) => candidate.date <= date);

      if (!point || (series.closedAt && date > series.closedAt)) continue;

      const snapshot = {
        quotaQuantity: point.quotaQuantity,
        cash: { [Currencies.BRL]: point.cashBrl, [Currencies.USD]: point.cashUsd },
        holdings: point.holdings.map(({ assetId, shares, price }) => ({ assetId, shares, price }))
      };
      const value = point.quotaQuantity > 0 ? valueSnapshotOn(snapshot, date, market) : point;

      values.push({ date, quotaPrice: value.quotaPrice, totalValue: value.totalValue });
    }

    return values;
  }

  public async calculatePortfolioAssetSeries(
    portfolioAssetId: number,
    currencyMode: QuotaCurrencyMode = 'BRL',
    until: string = today()
  ): Promise<PositionQuotaResult> {
    const portfolioAsset = await this.portfoliosAssetsRepository.findOne({
      where: { id: portfolioAssetId },
      relations: ['asset']
    });

    if (!portfolioAsset) {
      throw new NotFoundException('Portfolio asset not found');
    }

    const [assetInput] = await this.loadAssetInputs([portfolioAsset]);
    const usdBrlRates =
      currencyMode === 'BRL' ? await this.getUsdBrlRates(this.currenciesOf([portfolioAsset])) : undefined;

    return buildPositionQuotaSeries({ ...assetInput, usdBrlRates, until });
  }

  public async calculatePortfolioSeries(portfolioId: number, until: string = today()): Promise<PortfolioQuotaResult> {
    const portfoliosAssets = await this.findPortfolioAssets(portfolioId);
    const assetInputs = await this.loadAssetInputs(portfoliosAssets);

    return buildPortfolioQuotaSeries({
      assets: assetInputs,
      usdBrlRates: await this.getUsdBrlRates(this.currenciesOf(portfoliosAssets)),
      until
    });
  }

  private async saveSeries(manager: EntityManager, series: QuotaSeries, points: QuotaPointValues[]): Promise<void> {
    const savedSeries = await manager.save(series);
    const pointEntities = points.map(
      (point) =>
        new QuotaPoint(
          savedSeries.id,
          point.date,
          point.quotaPrice,
          point.quotaQuantity,
          point.totalValue,
          point.cash[Currencies.BRL],
          point.cash[Currencies.USD]
        )
    );

    for (let start = 0; start < pointEntities.length; start += INSERT_CHUNK_SIZE) {
      const chunk = pointEntities.slice(start, start + INSERT_CHUNK_SIZE);
      const holdings = (await manager.save(chunk)).flatMap((savedPoint, index) =>
        points[start + index].holdings.map(
          (holding) => new QuotaPointHolding(savedPoint.id, holding.assetId, holding.shares, holding.price)
        )
      );

      for (let holdingStart = 0; holdingStart < holdings.length; holdingStart += INSERT_CHUNK_SIZE) {
        await manager.insert(QuotaPointHolding, holdings.slice(holdingStart, holdingStart + INSERT_CHUNK_SIZE));
      }
    }
  }

  private async findPortfolioAssets(portfolioId: number): Promise<PortfolioAsset[]> {
    return await this.portfoliosAssetsRepository.find({
      where: { portfolioId },
      relations: ['asset'],
      order: { id: 'ASC' }
    });
  }

  private async loadAssetInputs(portfoliosAssets: PortfolioAsset[]): Promise<QuotaAssetInput[]> {
    if (!portfoliosAssets.length) return [];

    const portfolioAssetIds = portfoliosAssets.map((portfolioAsset) => portfolioAsset.id);
    const assetIds = [...new Set(portfoliosAssets.map((portfolioAsset) => portfolioAsset.assetId))];
    const [operations, events, splits, prices] = await Promise.all([
      this.operationsRepository.find({
        where: { portfolioAssetId: In(portfolioAssetIds) },
        order: { date: 'ASC', id: 'ASC' }
      }),
      this.eventsRepository.find({
        where: { portfolioAssetId: In(portfolioAssetIds) },
        order: { date: 'ASC', id: 'ASC' }
      }),
      this.splitsRepository.find({ where: { assetId: In(assetIds) } }),
      this.loadPrices(assetIds)
    ]);

    return portfoliosAssets.map((portfolioAsset) => ({
      assetId: portfolioAsset.assetId,
      currency: portfolioAsset.asset.currency,
      operations: operations
        .filter((operation) => operation.portfolioAssetId === portfolioAsset.id)
        .map(({ date, type, quantity, total, fees }) => ({
          date,
          type,
          quantity,
          total,
          feeShares: this.feesPaidInShares(portfolioAsset.asset) ? fees : 0
        })),
      events: events
        .filter((event) => event.portfolioAssetId === portfolioAsset.id)
        .map(({ date, type, quantity, total }) => ({ date, type, quantity, total })),
      splits: splits
        .filter((split) => split.assetId === portfolioAsset.assetId)
        .map(({ date, numerator, denominator }) => ({ date, ratio: numerator / denominator })),
      prices: prices.get(portfolioAsset.assetId) || []
    }));
  }

  private async loadMarketData(assetIds: number[]): Promise<QuotaMarketData> {
    const assets = assetIds.length
      ? await this.portfoliosAssetsRepository.manager.find(Asset, { where: { id: In(assetIds) } })
      : [];

    return {
      currencies: new Map(assets.map((asset) => [asset.id, asset.currency])),
      prices: await this.loadPrices(assetIds),
      usdBrlRates: await this.getUsdBrlRates(assets.map((asset) => asset.currency))
    };
  }

  private async loadPrices(assetIds: number[]): Promise<Map<number, DatedValue[]>> {
    const prices = new Map<number, DatedValue[]>(assetIds.map((assetId) => [assetId, []]));

    if (!assetIds.length) return prices;

    const rows = await this.pricesRepository.find({
      select: ['assetId', 'date', 'closingPrice'],
      where: { assetId: In(assetIds) },
      order: { date: 'ASC' }
    });

    rows.forEach(({ assetId, date, closingPrice }) => prices.get(assetId).push({ date, value: closingPrice }));

    return prices;
  }

  /** Crypto transfer fees are paid in the coin itself, so they reduce the quantity held. */
  private feesPaidInShares(asset: Asset): boolean {
    return asset.class === AssetClasses.Cryptocurrency;
  }

  private currenciesOf(portfoliosAssets: PortfolioAsset[]): Currencies[] {
    return portfoliosAssets.map((portfolioAsset) => portfolioAsset.asset.currency);
  }

  private async getUsdBrlRates(currencies: Currencies[]): Promise<DatedValue[] | undefined> {
    if (!currencies.includes(Currencies.USD)) return undefined;

    const marketIndex = await this.marketIndexesRepository.findOne({ where: { code: 'USD/BRL' } });

    if (!marketIndex) {
      throw new NotFoundException('USD/BRL market index not found');
    }

    const rates = await this.marketIndexHistoricalDataRepository.find({
      where: { marketIndexId: marketIndex.id },
      order: { date: 'ASC' }
    });

    return rates.map(({ date, value }) => ({ date, value }));
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}
