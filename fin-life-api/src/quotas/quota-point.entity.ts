import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'typeorm';

import { transformer } from '../common/helpers/database.helper';
import { QuotaSeries } from './quota-series.entity';
import { QuotaPointHolding } from './quota-point-holding.entity';

@Index('quota_points_series_id_date_idx', ['seriesId', 'date'], { unique: true })
@Entity('quota_points')
export class QuotaPoint {
  @PrimaryGeneratedColumn()
  id?: number;

  @Column({ name: 'series_id' })
  seriesId: number;

  @Column({ type: 'date' })
  date: string;

  @Column({ name: 'quota_price', type: 'decimal', transformer })
  quotaPrice: number;

  @Column({ name: 'quota_quantity', type: 'decimal', transformer })
  quotaQuantity: number;

  @Column({ name: 'total_value', type: 'decimal', transformer })
  totalValue: number;

  @Column({ name: 'cash_brl', type: 'decimal', default: 0, transformer })
  cashBrl: number;

  @Column({ name: 'cash_usd', type: 'decimal', default: 0, transformer })
  cashUsd: number;

  @ManyToOne(() => QuotaSeries, (quotaSeries) => quotaSeries.points, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'series_id', foreignKeyConstraintName: 'quota_points_series_id_fkey' })
  series?: QuotaSeries;

  @OneToMany(() => QuotaPointHolding, (holding) => holding.point)
  holdings?: QuotaPointHolding[];

  constructor(
    seriesId: number,
    date: string,
    quotaPrice: number,
    quotaQuantity: number,
    totalValue: number,
    cashBrl = 0,
    cashUsd = 0
  ) {
    this.seriesId = seriesId;
    this.date = date;
    this.quotaPrice = quotaPrice;
    this.quotaQuantity = quotaQuantity;
    this.totalValue = totalValue;
    this.cashBrl = cashBrl;
    this.cashUsd = cashUsd;
  }
}
