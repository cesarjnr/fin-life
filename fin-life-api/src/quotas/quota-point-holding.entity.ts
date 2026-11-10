import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';

import { transformer } from '../common/helpers/database.helper';
import { QuotaPoint } from './quota-point.entity';
import { Asset } from '../assets/asset.entity';

@Index('quota_point_holdings_point_id_asset_id_idx', ['pointId', 'assetId'], { unique: true })
@Entity('quota_point_holdings')
export class QuotaPointHolding {
  @PrimaryGeneratedColumn()
  id?: number;

  @Column({ name: 'point_id' })
  pointId: number;

  @Column({ name: 'asset_id' })
  assetId: number;

  @Column({ type: 'decimal', transformer })
  shares: number;

  @Column({ type: 'decimal', transformer })
  price: number;

  @ManyToOne(() => QuotaPoint, (point) => point.holdings, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'point_id', foreignKeyConstraintName: 'quota_point_holdings_point_id_fkey' })
  point?: QuotaPoint;

  @ManyToOne(() => Asset, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'asset_id', foreignKeyConstraintName: 'quota_point_holdings_asset_id_fkey' })
  asset?: Asset;

  constructor(pointId: number, assetId: number, shares: number, price: number) {
    this.pointId = pointId;
    this.assetId = assetId;
    this.shares = shares;
    this.price = price;
  }
}
