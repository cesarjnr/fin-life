import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { QuotaSeries } from './quota-series.entity';
import { QuotaPoint } from './quota-point.entity';
import { QuotaPointHolding } from './quota-point-holding.entity';
import { Asset } from '../assets/asset.entity';
import { QuotasService } from './quotas.service';
import { PortfolioAsset } from '../portfoliosAssets/portfolioAsset.entity';
import { Operation } from '../operations/operation.entity';
import { PortfolioAssetEvent } from '../portfoliosAssetsEvents/portfolioAssetEvent.entity';
import { SplitHistoricalEvent } from '../splitHistoricalEvents/splitHistoricalEvent.entity';
import { AssetHistoricalPrice } from '../assetHistoricalPrices/assetHistoricalPrice.entity';
import { MarketIndex } from '../marketIndexes/marketIndex.entity';
import { MarketIndexHistoricalData } from '../marketIndexHistoricalData/marketIndexHistoricalData.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      QuotaSeries,
      QuotaPoint,
      QuotaPointHolding,
      Asset,
      PortfolioAsset,
      Operation,
      PortfolioAssetEvent,
      SplitHistoricalEvent,
      AssetHistoricalPrice,
      MarketIndex,
      MarketIndexHistoricalData
    ])
  ],
  providers: [QuotasService],
  exports: [QuotasService]
})
export class QuotasModule {}
