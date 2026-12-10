import { expect, test } from 'bun:test';
import { isTemperatureRejection } from '../../src/services/worker/reasoning-budget.js';

test('recognizes quoted unsupported temperature without retrying unrelated parameters', () => {
  expect(isTemperatureRejection("Unsupported parameter: 'temperature' is not supported with this model.")).toBe(true);
  expect(isTemperatureRejection('Unsupported parameter: "temperature" is not supported with this model.')).toBe(true);
  expect(isTemperatureRejection("Unsupported parameter: 'top_p' is not supported; temperature was provided.")).toBe(false);
});
