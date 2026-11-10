import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class CreateQuotaSeriesAndPointsTables1791028947406 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'quota_series',
        columns: [
          {
            name: 'id',
            type: 'int',
            isPrimary: true,
            isGenerated: true,
            generationStrategy: 'increment'
          },
          {
            name: 'portfolio_id',
            type: 'int'
          },
          {
            name: 'portfolio_asset_id',
            type: 'int',
            isNullable: true
          },
          {
            name: 'currency',
            type: 'varchar',
            length: '3',
            default: "'BRL'"
          },
          {
            name: 'started_at',
            type: 'date'
          },
          {
            name: 'closed_at',
            type: 'date',
            isNullable: true
          }
        ],
        foreignKeys: [
          {
            name: 'quota_series_portfolio_id_fkey',
            columnNames: ['portfolio_id'],
            referencedTableName: 'portfolios',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE'
          },
          {
            name: 'quota_series_portfolio_asset_id_fkey',
            columnNames: ['portfolio_asset_id'],
            referencedTableName: 'portfolios_assets',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE'
          }
        ],
        indices: [
          {
            name: 'quota_series_portfolio_id_idx',
            columnNames: ['portfolio_id']
          },
          {
            name: 'quota_series_portfolio_asset_id_idx',
            columnNames: ['portfolio_asset_id']
          }
        ]
      })
    );

    // Partial unique index: Postgres treats NULLs as distinct, so a plain unique index would
    // allow duplicate portfolio-level series starting on the same day.
    await queryRunner.query(
      `CREATE UNIQUE INDEX quota_series_portfolio_level_unique_idx ON quota_series (portfolio_id, started_at) WHERE portfolio_asset_id IS NULL`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX quota_series_asset_level_unique_idx ON quota_series (portfolio_asset_id, started_at) WHERE portfolio_asset_id IS NOT NULL`
    );

    await queryRunner.createTable(
      new Table({
        name: 'quota_points',
        columns: [
          {
            name: 'id',
            type: 'int',
            isPrimary: true,
            isGenerated: true,
            generationStrategy: 'increment'
          },
          {
            name: 'series_id',
            type: 'int'
          },
          {
            name: 'date',
            type: 'date'
          },
          {
            name: 'quota_price',
            type: 'decimal'
          },
          {
            name: 'quota_quantity',
            type: 'decimal'
          },
          {
            name: 'total_value',
            type: 'decimal'
          },
          {
            name: 'cash_brl',
            type: 'decimal',
            default: 0
          },
          {
            name: 'cash_usd',
            type: 'decimal',
            default: 0
          }
        ],
        foreignKeys: [
          {
            name: 'quota_points_series_id_fkey',
            columnNames: ['series_id'],
            referencedTableName: 'quota_series',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE'
          }
        ],
        indices: [
          {
            name: 'quota_points_series_id_date_idx',
            columnNames: ['series_id', 'date'],
            isUnique: true
          }
        ]
      })
    );

    await queryRunner.createTable(
      new Table({
        name: 'quota_point_holdings',
        columns: [
          {
            name: 'id',
            type: 'int',
            isPrimary: true,
            isGenerated: true,
            generationStrategy: 'increment'
          },
          {
            name: 'point_id',
            type: 'int'
          },
          {
            name: 'asset_id',
            type: 'int'
          },
          {
            name: 'shares',
            type: 'decimal'
          },
          {
            name: 'price',
            type: 'decimal',
            comment: 'Price per share in the asset currency used to value this holding at the point date'
          }
        ],
        foreignKeys: [
          {
            name: 'quota_point_holdings_point_id_fkey',
            columnNames: ['point_id'],
            referencedTableName: 'quota_points',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE'
          },
          {
            name: 'quota_point_holdings_asset_id_fkey',
            columnNames: ['asset_id'],
            referencedTableName: 'assets',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE'
          }
        ],
        indices: [
          {
            name: 'quota_point_holdings_point_id_asset_id_idx',
            columnNames: ['point_id', 'asset_id'],
            isUnique: true
          }
        ]
      })
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('quota_point_holdings');
    await queryRunner.dropTable('quota_points');
    await queryRunner.query(`DROP INDEX IF EXISTS quota_series_asset_level_unique_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS quota_series_portfolio_level_unique_idx`);
    await queryRunner.dropTable('quota_series');
  }
}
