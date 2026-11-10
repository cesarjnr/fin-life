module.exports = {
  preset: 'ts-jest',
  modulePaths: ['<rootDir>'],
  collectCoverage: false,
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts', '!src/**/*.module.ts'],
  clearMocks: true
};
