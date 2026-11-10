import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'typeorm';

import { Portfolio } from '../portfolios/portfolio.entity';
import { PortfolioAsset } from '../portfoliosAssets/portfolioAsset.entity';
import { Currencies } from '../common/enums/number';
import { QuotaPoint } from './quota-point.entity';

@Index('quota_series_portfolio_id_idx', ['portfolioId'])
@Index('quota_series_portfolio_asset_id_idx', ['portfolioAssetId'])
@Entity('quota_series')
export class QuotaSeries {
  @PrimaryGeneratedColumn()
  id?: number;

  @Column({ name: 'portfolio_id' })
  portfolioId: number;

  @Column({ name: 'portfolio_asset_id', nullable: true })
  portfolioAssetId?: number;

  @Column({ type: 'varchar', length: 3, default: Currencies.BRL })
  currency: Currencies;

  @Column({ name: 'started_at', type: 'date' })
  startedAt: string;

  @Column({ name: 'closed_at', type: 'date', nullable: true })
  closedAt?: string;

  @ManyToOne(() => Portfolio, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'portfolio_id', foreignKeyConstraintName: 'quota_series_portfolio_id_fkey' })
  portfolio?: Portfolio;

  @ManyToOne(() => PortfolioAsset, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'portfolio_asset_id', foreignKeyConstraintName: 'quota_series_portfolio_asset_id_fkey' })
  portfolioAsset?: PortfolioAsset;

  @OneToMany(() => QuotaPoint, (quotaPoint) => quotaPoint.series)
  points?: QuotaPoint[];

  constructor(portfolioId: number, startedAt: string, portfolioAssetId?: number) {
    this.portfolioId = portfolioId;
    this.startedAt = startedAt;
    this.portfolioAssetId = portfolioAssetId;
    this.currency = Currencies.BRL;
  }
}
